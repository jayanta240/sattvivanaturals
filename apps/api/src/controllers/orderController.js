import Cart from "../models/Cart.js";
import AbandonedCart from "../models/AbandonedCart.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import User from "../models/User.js";
import sendEmail from "../utils/sendEmail.js";
import razorpay from "../config/razorpay.js";
import Address from "../models/Address.js";
import PDFDocument from "pdfkit";
import Counter from "../models/Counter.js";
import crypto from "crypto";
import {
  buildCheckoutQuote,
  verifyRazorpayPayment,
} from "../utils/checkoutPricing.js";

// Validate Indian mobile numbers: exactly 10 digits, starting with 6, 7, 8 or 9.
const isValidIndianMobile = (phone) => {
  return /^[6-9]\d{9}$/.test(String(phone || "").trim());
};

const validateOrderPhoneNumbers = (shippingAddress, billingAddress) => {
  if (!isValidIndianMobile(shippingAddress?.phone)) {
    return "Shipping phone number must be exactly 10 digits.";
  }

  if (
    billingAddress?.phone &&
    !isValidIndianMobile(billingAddress.phone)
  ) {
    return "Billing phone number must be exactly 10 digits.";
  }

  return null;
};

// Atomically reserve stock so concurrent checkouts cannot both buy the last unit.
// For variant products, product.stock is maintained as the sum of variant stock.
const reserveInventory = async (item) => {
  const quantity = Number(item.quantity);
  const productId = item.productId;

  const result = item.variantId
    ? await Product.updateOne(
        {
          _id: productId,
          variants: {
            $elemMatch: {
              _id: item.variantId,
              stock: { $gte: quantity },
            },
          },
          stock: { $gte: quantity },
        },
        {
          $inc: {
            "variants.$.stock": -quantity,
            stock: -quantity,
          },
        }
      )
    : await Product.updateOne(
        {
          _id: productId,
          stock: { $gte: quantity },
        },
        {
          $inc: { stock: -quantity },
        }
      );

  if (result.modifiedCount !== 1) {
    throw new Error(
      item.variantId
        ? `${item.product?.title || "Product"} variant is out of stock`
        : `${item.product?.title || "Product"} is out of stock`
    );
  }

  return {
    productId,
    variantId: item.variantId?.toString() || null,
    quantity,
  };
};

const restoreInventoryReservation = async (reservation) => {
  if (reservation.variantId) {
    await Product.updateOne(
      {
        _id: reservation.productId,
        "variants._id": reservation.variantId,
      },
      {
        $inc: {
          "variants.$.stock": reservation.quantity,
          stock: reservation.quantity,
        },
      }
    );
  } else {
    await Product.updateOne(
      { _id: reservation.productId },
      { $inc: { stock: reservation.quantity } }
    );
  }
};

const restoreInventoryReservations = async (reservations) => {
  for (const reservation of [...reservations].reverse()) {
    try {
      await restoreInventoryReservation(reservation);
    } catch (error) {
      console.error("INVENTORY ROLLBACK FAILED:", {
        reservation,
        message: error.message,
      });
    }
  }
};

import {
  createShiprocketOrder,
  cancelShiprocketOrder,
  createShiprocketReturnOrder,
} from "../utils/shiprocket.js";

// Builds an order ID like "SV04082026123": "SV" + today's date as
// DDMMYYYY + the ever-increasing sequence number from the Counter
// collection. The counter is NOT reset daily, so IDs stay unique even
// if two orders land on the same date.
const generateOrderId = (seq) => {
  const now = new Date();

  const day = String(now.getDate()).padStart(2, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const year = now.getFullYear();

  return `SV${day}${month}${year}${seq}`;
};

// =====================================================
// REVIEW EMAIL
// =====================================================

const sendReviewEmail = async (order) => {
  try {
    // Generate review token
    const token = crypto.randomBytes(32).toString("hex");

    console.log("GENERATED REVIEW TOKEN:", token);

    // Save token
    order.reviewTokens = order.items.map((item) => ({
      product: item.product,
      token,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      used: false,
    }));

    await order.save();

    console.log("SAVED REVIEW TOKENS:", order.reviewTokens);

    // Check database
    const savedOrder = await Order.findById(order._id);

    console.log("DB CHECK REVIEW TOKENS:", savedOrder.reviewTokens);

    const frontendUrl =
      process.env.FRONTEND_URL || "https://sattvivanaturals.com";

    // Different link for guest / logged-in
    let reviewLink;

    if (order.isGuestOrder) {
      reviewLink = `${frontendUrl}/guest-review/${token}`;
      console.log("GUEST REVIEW LINK:", reviewLink);
    } else {
      reviewLink = `${frontendUrl}/review/${token}`;
      console.log("LOGGED-IN REVIEW LINK:", reviewLink);
    }

    const customerName = order.shippingAddress.fullName;
    const customerEmail = order.shippingAddress.email;

    const productList = order.items
      .map(
        (item) =>
          `${item.product?.title || item.product?.name || "Product"} x ${item.quantity}`
      )
      .join("\n");

    const emailSent = await sendEmail(
      customerEmail,

      "How was your SattViva purchase? ⭐",

      `
Hello ${customerName},

We hope you are enjoying your SattViva Naturals products! 🌿

Your order ${order.orderId} has been delivered.

Products:
${productList}

We would love to hear about your experience.

Please take a moment to share your feedback:

${reviewLink}

Your feedback helps us improve and also helps other customers make better choices.

Thank you for choosing SattViva Naturals ❤️

Regards,
SattViva Naturals Team
`
    );

    if (emailSent) {
      order.reviewEmailSentAt = new Date();

      await order.save();

      console.log("✅ REVIEW EMAIL SENT:", customerEmail);
    } else {
      console.log("❌ REVIEW EMAIL FAILED:", customerEmail);
    }
  } catch (error) {
    console.error("REVIEW EMAIL ERROR:", error);
  }
};

export const sendReviewEmailManually = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).populate(
      "items.product"
    );

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found.",
      });
    }

    // Only delivered orders
    if (order.orderStatus !== "Delivered") {
      return res.status(400).json({
        success: false,
        message: "Review link can only be sent for delivered orders.",
      });
    }

    // Prevent duplicate email
    if (order.reviewEmailSentAt) {
      return res.status(400).json({
        success: false,
        message: "Review link has already been sent for this order.",
      });
    }

    await sendReviewEmail(order);

    // Check whether email was actually recorded
    const updatedOrder = await Order.findById(order._id);

    if (!updatedOrder.reviewEmailSentAt) {
      return res.status(500).json({
        success: false,
        message: "Review email could not be sent.",
      });
    }

    res.status(200).json({
      success: true,
      message: "Review link sent successfully.",
      order: updatedOrder,
    });
  } catch (error) {
    console.error("MANUAL REVIEW EMAIL ERROR:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// =====================================================
// CREATE ORDER (CART / GUEST CHECKOUT)
// =====================================================

export const createOrder = async (req, res) => {
  const inventoryReservations = [];
  let orderPersisted = false;

  try {
    const {
      shippingAddress,
      billingAddress,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      paymentMethod,
      guestItems = [],
      couponCode,
    } = req.body;

    const phoneError = validateOrderPhoneNumbers(
      shippingAddress,
      billingAddress
    );

    if (phoneError) {
      return res.status(400).json({ success: false, message: phoneError });
    }

    if (!["COD", "ONLINE"].includes(paymentMethod)) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment method",
      });
    }

    // Idempotency: do not create a second order for an already-used payment.
    if (paymentMethod === "ONLINE" && razorpayPaymentId) {
      const existingOrder = await Order.findOne({ razorpayPaymentId });
      if (existingOrder) {
        return res.status(200).json({
          success: true,
          message: "Order already created.",
          order: existingOrder,
        });
      }
    }

    const userId = req.user?.userId || null;
    const isGuestOrder = !userId;

    // Recalculate every price and coupon from database records.
    const quote = await buildCheckoutQuote({
      userId,
      guestItems,
      couponCode,
      paymentMethod,
    });

    if (paymentMethod === "ONLINE") {
      await verifyRazorpayPayment({
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
        expectedAmount: quote.totalAmount,
      });
    }

    // Load the cart separately so its abandonment snapshot can be updated
    // and the live cart can be cleared after successful order creation.
    const cart = userId ? await Cart.findOne({ user: userId }) : null;

    // Reserve stock atomically. If order persistence fails, the catch block
    // restores every reservation made by this request.
    for (const item of quote.items) {
      const reservation = await reserveInventory(item);
      inventoryReservations.push(reservation);
    }

    const orderItems = quote.items.map((item) => ({
      product: item.productId,
      quantity: item.quantity,
      price: item.price,
      variantId: item.variantId?.toString() || null,
      variantSize: item.variantSize || "",
    }));

    const counter = await Counter.findByIdAndUpdate(
      "order",
      { $inc: { seq: 1 } },
      { new: true, upsert: true }
    );

    const orderId = generateOrderId(counter.seq);

    const order = await Order.create({
      orderId,
      user: userId,
      isGuestOrder,
      items: orderItems,
      subtotal: quote.subtotal,
      deliveryCharge: quote.deliveryCharge,
      totalAmount: quote.totalAmount,
      couponCode: quote.couponCode,
      discount: quote.discount,
      paymentMethod,
      paymentStatus: paymentMethod === "COD" ? "Pending" : "Paid",
      refundStatus: "Not Required",
      razorpayOrderId: razorpayOrderId || undefined,
      razorpayPaymentId: razorpayPaymentId || undefined,
      shippingAddress,
      billingAddress,
    });
    orderPersisted = true;

    // Save addresses for registered users.
    if (userId) {
      const saveAddressIfNew = async (address) => {
        if (!address) return;

        const normalized = {
          fullName: address.fullName.trim(),
          email: address.email.trim().toLowerCase(),
          phone: address.phone.trim(),
          address: address.address.trim(),
          city: address.city.trim(),
          state: address.state.trim(),
          pincode: address.pincode.trim(),
        };

        const existing = await Address.findOne({
          user: userId,
          ...normalized,
        });

        if (!existing) {
          await Address.create({
            user: userId,
            nickname: "Other",
            ...normalized,
            isDefault: false,
          });
        }
      };

      await saveAddressIfNew(shippingAddress);

      const isSameAddress =
        shippingAddress?.fullName?.trim() === billingAddress?.fullName?.trim() &&
        shippingAddress?.email?.trim()?.toLowerCase() ===
          billingAddress?.email?.trim()?.toLowerCase() &&
        shippingAddress?.phone?.trim() === billingAddress?.phone?.trim() &&
        shippingAddress?.address?.trim() === billingAddress?.address?.trim() &&
        shippingAddress?.city?.trim() === billingAddress?.city?.trim() &&
        shippingAddress?.state?.trim() === billingAddress?.state?.trim() &&
        shippingAddress?.pincode?.trim() === billingAddress?.pincode?.trim();

      if (!isSameAddress) {
        await saveAddressIfNew(billingAddress);
      }
    }

    const user = userId ? await User.findById(userId) : null;
    const customerName = user?.name || shippingAddress.fullName;
    const registeredEmail = user?.email?.trim().toLowerCase();
    const checkoutEmail = shippingAddress?.email?.trim().toLowerCase();
    const recipients = [];

    if (registeredEmail) recipients.push(registeredEmail);
    if (checkoutEmail && checkoutEmail !== registeredEmail) {
      recipients.push(checkoutEmail);
    }

    // Shiprocket creation remains asynchronous, as in the existing flow.
    (async () => {
      try {
        const populatedOrder = await Order.findById(order._id).populate(
          "items.product"
        );

        const shiprocketData = await createShiprocketOrder(populatedOrder, {
          name: customerName,
          email: checkoutEmail || registeredEmail,
        });

        order.shiprocketOrderId = shiprocketData.order_id?.toString() || "";
        order.shiprocketShipmentId =
          shiprocketData.shipment_id?.toString() || "";

        await order.save();
      } catch (shiprocketError) {
        console.error(
          "SHIPROCKET ORDER FAILED:",
          shiprocketError.response?.data || shiprocketError.message
        );
      }
    })();

    const productList = quote.items
      .map(
        (item) =>
          `${item.product.title}${item.variantSize ? ` (${item.variantSize})` : ""} x ${item.quantity}`
      )
      .join("\n");

    const orderSummary = `
Order ID: ${order.orderId}

Products:
${productList}

Subtotal: ₹${quote.subtotal}
Coupon: ${quote.couponCode || "N/A"}
Discount: ₹${quote.discount}
Total: ₹${quote.totalAmount}
`;

    sendEmail(
      recipients.join(","),
      "Order Confirmation - SattViva",
      `Hello ${customerName},

Thank you for your order!

${orderSummary}

Your order has been received and is being processed.

Regards,
SattViva Team`
    );

    sendEmail(
      "info@sattvivanaturals.in",
      "New Order Received",
      `Customer: ${customerName}

Email: ${checkoutEmail || registeredEmail}

${orderSummary}`
    );

    if (userId && cart) {
      await AbandonedCart.updateMany(
        {
          user: userId,
          status: { $in: ["active", "abandoned"] },
          "items.0": { $exists: true },
        },
        {
          $set: {
            status: "recovered",
            recoveredOrder: order._id,
            recoveredAt: new Date(),
            lastActivityAt: new Date(),
          },
        }
      );

      cart.items = [];
      await cart.save();
    }

    return res.status(201).json({ success: true, order });
  } catch (error) {
    if (!orderPersisted && inventoryReservations.length) {
      await restoreInventoryReservations(inventoryReservations);
    }

    console.error("CREATE ORDER ERROR:", error);
    return res.status(400).json({
      success: false,
      message: error.message || "Unable to create order",
    });
  }
};

// =====================================================
// CREATE RAZORPAY ORDER
// =====================================================

export const createRazorpayOrder = async (req, res) => {
  try {
    const {
      productId,
      variantId,
      quantity,
      guestItems = [],
      couponCode,
    } = req.body;

    const userId = req.user?.userId || null;

    const quote = await buildCheckoutQuote({
      userId,
      productId,
      variantId,
      quantity,
      guestItems,
      couponCode,
      paymentMethod: "ONLINE",
    });

    const amountInPaise = Math.round(quote.totalAmount * 100);

    if (!Number.isSafeInteger(amountInPaise) || amountInPaise <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment amount",
      });
    }

    const razorpayOrder = await razorpay.orders.create({
      amount: amountInPaise,
      currency: "INR",
      receipt: `receipt_${Date.now()}`,
    });

    return res.status(200).json({
      success: true,
      order: razorpayOrder,
      amount: quote.totalAmount,
      subtotal: quote.subtotal,
      discount: quote.discount,
    });
  } catch (error) {
    console.error("Razorpay order creation failed:", {
      statusCode: error?.statusCode,
      code: error?.error?.code,
      description: error?.error?.description || error?.message,
    });

    return res.status(error?.statusCode || 400).json({
      success: false,
      message:
        error?.error?.description ||
        error?.message ||
        "Unable to initiate payment",
    });
  }
};

// =====================================================
// CREATE BUY NOW ORDER
// =====================================================

export const createBuyNowOrder = async (req, res) => {
  const inventoryReservations = [];
  let orderPersisted = false;

  try {
    const {
      productId,
      variantId,
      quantity,
      shippingAddress,
      billingAddress,
      paymentMethod,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      couponCode,
    } = req.body;

    const phoneError = validateOrderPhoneNumbers(
      shippingAddress,
      billingAddress
    );

    if (phoneError) {
      return res.status(400).json({ success: false, message: phoneError });
    }

    if (!["COD", "ONLINE"].includes(paymentMethod)) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment method",
      });
    }

    if (paymentMethod === "ONLINE" && razorpayPaymentId) {
      const existingOrder = await Order.findOne({ razorpayPaymentId });
      if (existingOrder) {
        return res.status(200).json({
          success: true,
          message: "Order already created.",
          order: existingOrder,
        });
      }
    }

    const userId = req.user?.userId || null;
    const isGuestOrder = !userId;

    const quote = await buildCheckoutQuote({
      userId,
      productId,
      variantId,
      quantity,
      couponCode,
      paymentMethod,
    });

    if (paymentMethod === "ONLINE") {
      await verifyRazorpayPayment({
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
        expectedAmount: quote.totalAmount,
      });
    }

    const item = quote.items[0];
    const product = item.product;

    const reservation = await reserveInventory(item);
    inventoryReservations.push(reservation);

    const counter = await Counter.findByIdAndUpdate(
      "order",
      { $inc: { seq: 1 } },
      { new: true, upsert: true }
    );

    const orderId = generateOrderId(counter.seq);

    const order = await Order.create({
      orderId,
      user: userId,
      isGuestOrder,
      items: [
        {
          product: product._id,
          quantity: item.quantity,
          price: item.price,
          variantId: item.variantId?.toString() || null,
          variantSize: item.variantSize || "",
        },
      ],
      subtotal: quote.subtotal,
      deliveryCharge: quote.deliveryCharge,
      totalAmount: quote.totalAmount,
      couponCode: quote.couponCode,
      discount: quote.discount,
      paymentMethod,
      paymentStatus: paymentMethod === "ONLINE" ? "Paid" : "Pending",
      refundStatus: "Not Required",
      razorpayOrderId: razorpayOrderId || undefined,
      razorpayPaymentId: razorpayPaymentId || undefined,
      shippingAddress,
      billingAddress,
    });
    orderPersisted = true;

    const user = userId ? await User.findById(userId) : null;
    const customerName = user?.name || shippingAddress.fullName;
    const customerEmail = user?.email || shippingAddress.email;
    const productList =
      `${product.title}${item.variantSize ? ` (${item.variantSize})` : ""} x ${item.quantity}`;

    // Respond immediately; Shiprocket and email work continue in background.
    res.status(201).json({ success: true, order });

    (async () => {
      try {
        const populatedOrder = await Order.findById(order._id).populate(
          "items.product"
        );

        const shiprocketData = await createShiprocketOrder(populatedOrder, {
          name: customerName,
          email: customerEmail,
        });

        order.shiprocketOrderId = shiprocketData.order_id?.toString() || "";
        order.shiprocketShipmentId =
          shiprocketData.shipment_id?.toString() || "";

        await order.save();

        console.log("BUY NOW SHIPROCKET IDS SAVED:", {
          orderId: order.shiprocketOrderId,
          shipmentId: order.shiprocketShipmentId,
        });
      } catch (shiprocketError) {
        console.error(
          "BUY NOW SHIPROCKET FAILED:",
          shiprocketError.response?.data || shiprocketError.message
        );
      }
    })();

    const orderSummary = `
Order ID: ${order.orderId}

Products:
${productList}

Subtotal: ₹${quote.subtotal}
Coupon: ${quote.couponCode || "N/A"}
Discount: ₹${quote.discount}
Total: ₹${quote.totalAmount}
`;

    sendEmail(
      customerEmail,
      "Order Confirmation - SattViva",
      `Hello ${customerName},

Thank you for your order!

${orderSummary}

Regards,
SattViva Team`
    );

    sendEmail(
      "info@sattvivanaturals.in",
      "New Order Received",
      `Customer: ${customerName}

Email: ${customerEmail}

Customer Type: ${isGuestOrder ? "Guest Checkout" : "Registered Customer"}

Order Type: Buy Now

${orderSummary}`
    );
  } catch (error) {
    if (!orderPersisted && inventoryReservations.length) {
      await restoreInventoryReservations(inventoryReservations);
    }

    console.error("BUY NOW ORDER ERROR:", error);

    if (!res.headersSent) {
      return res.status(400).json({
        success: false,
        message: error.message || "Unable to create Buy Now order",
      });
    }
  }
};

// =====================================================
// ORDER LISTS
// =====================================================

export const getMyOrders = async (req, res) => {
  try {
    const orders = await Order.find({
      user: req.user.userId,
    })
      .populate("items.product")
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      orders,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

export const getAllOrders = async (req, res) => {
  try {
    const orders = await Order.find()
      .populate("user", "name email")
      .populate("items.product")
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: orders.length,
      orders,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// Used by the success page to poll for the Shiprocket order/shipment
// IDs, which are created in the background right after the order
// response is sent (see createOrder / createBuyNowOrder).
export const getOrderById = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).select(
      "orderId user paymentMethod paymentStatus orderStatus shiprocketOrderId shiprocketShipmentId awbCode totalAmount"
    );

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    // Orders placed by a registered user can only be viewed by that
    // same user (or an admin). Guest orders have order.user === null.
    if (order.user) {
      const requesterId = req.user?.userId;

      const isOwner = requesterId && requesterId === order.user.toString();

      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: "Unauthorized",
        });
      }
    }

    res.status(200).json({
      success: true,
      order,
    });
  } catch (error) {
    console.error("GET ORDER BY ID ERROR:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// =====================================================
// ADMIN UPDATES
// =====================================================

export const updateOrderStatus = async (req, res) => {
  try {
    const { status } = req.body;

    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    // Save previous status
    const previousStatus = order.orderStatus;

    // New status
    order.orderStatus = status;

    await order.save();

    // =================================
    // GUEST REVIEW EMAIL
    // =================================

    // if (
    //   status === "Delivered" &&
    //   previousStatus !== "Delivered" &&
    //   !order.reviewEmailSentAt
    // ) {
    //   await sendReviewEmail(order);
    // }

    res.status(200).json({
      success: true,
      order,
    });
  } catch (error) {
    console.error("UPDATE ORDER STATUS ERROR:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

export const updateTrackingNumber = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    order.trackingNumber = req.body.trackingNumber;

    await order.save();

    res.status(200).json({
      success: true,
      order,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// =====================================================
// CANCEL ORDER
// =====================================================

export const cancelOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    // Only the owner can cancel
    if (order.user.toString() !== req.user.userId) {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
      });
    }

    // Cannot cancel after shipping
    if (
      order.orderStatus === "Shipped" ||
      order.orderStatus === "Delivered" ||
      order.orderStatus === "Cancelled"
    ) {
      return res.status(400).json({
        success: false,
        message:
          "This order has already been shipped. Please contact customer support or refuse delivery from the courier partner.",
      });
    }

    // ------------- Debug Block ---------------------

    console.log("CANCEL ORDER ID:", order._id);

    console.log("CANCEL SHIPROCKET ORDER ID:", order.shiprocketOrderId);

    // ================= SHIPROCKET CANCEL =================

    if (order.shiprocketOrderId) {
      try {
        await cancelShiprocketOrder(order.shiprocketOrderId);

        console.log("SHIPROCKET ORDER CANCELLED:", order.shiprocketOrderId);
      } catch (shiprocketError) {
        console.error(
          "SHIPROCKET CANCELLATION FAILED:",
          shiprocketError.response?.data || shiprocketError.message
        );

        return res.status(500).json({
          success: false,
          message: "Unable to cancel shipment. Please try again.",
        });
      }
    }

    // Restore the exact purchased stock: selected variant or base product.
    for (const item of order.items) {
      const productId = item.product?._id || item.product;
      const quantity = Number(item.quantity);

      if (item.variantId) {
        const result = await Product.updateOne(
          {
            _id: productId,
            "variants._id": item.variantId,
          },
          {
            $inc: {
              "variants.$.stock": quantity,
              stock: quantity,
            },
          }
        );

        if (result.modifiedCount !== 1) {
          throw new Error(
            `Could not restore stock for variant ${item.variantId}`
          );
        }
      } else {
        await Product.updateOne(
          { _id: productId },
          { $inc: { stock: quantity } }
        );
      }
    }

    // Cancel order
    order.orderStatus = "Cancelled";

    // For prepaid orders
    if (order.paymentMethod === "ONLINE") {
      order.refundStatus = "Pending";
    }

    await order.save();

    const user = await User.findById(order.user);

    const productList = await Promise.all(
      order.items.map(async (item) => {
        const product = await Product.findById(item.product);
        return `${product.title}${item.variantSize ? ` (${item.variantSize})` : ""} x ${item.quantity}`;
      })
    );

    sendEmail(
      user.email,
      "Order Cancellation Confirmation - SattViva",
      `
Hello ${user.name},

Your order has been cancelled successfully.

Order ID:
${order.orderId}

Cancelled Products:
${productList.join("\n")}

Refund Status:
${
  order.paymentMethod === "ONLINE"
    ? "Your refund has been initiated and will be processed within 5-7 business days."
    : "Since this was a Cash on Delivery order, no refund is required."
}

If you have any questions, please contact our support team.

Regards,
SattViva Team
`
    );

    sendEmail(
      "info@sattvivanaturals.in",
      "Order Cancelled - SattViva",
      `
Customer Name:
${user.name}

Customer Email:
${user.email}

Order ID:
${order.orderId}

Cancelled Products:
${productList.join("\n")}

Payment Method:
${order.paymentMethod}

Order Total:
₹${order.totalAmount}

Refund Status:
${order.paymentMethod === "ONLINE" ? "Pending" : "Not Required"}
`
    );

    res.status(200).json({
      success: true,
      message: "Order cancelled successfully.",
      order,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// =====================================================
// RETURN ORDER
// =====================================================

export const returnOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).populate(
      "items.product"
    );

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    if (!order.user || order.user.toString() !== req.user.userId) {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
      });
    }

    if (order.orderStatus !== "Delivered") {
      return res.status(400).json({
        success: false,
        message: "Return is only available after delivery.",
      });
    }

    if (order.returnStatus !== "Not Requested") {
      return res.status(400).json({
        success: false,
        message: "Return request already submitted.",
      });
    }

    const user = await User.findById(order.user);

    const shiprocketData = await createShiprocketReturnOrder(
      order,
      user,
      "RETURN"
    );

    order.returnStatus = "Requested";

    order.returnType = "RETURN";

    order.shiprocketReturnOrderId = shiprocketData.order_id?.toString() || "";

    order.shiprocketReturnShipmentId =
      shiprocketData.shipment_id?.toString() || "";

    order.returnAwbCode = shiprocketData.awb_code || "";

    await order.save();

    console.log("RETURN ORDER SAVED:", {
      returnStatus: order.returnStatus,
      shiprocketReturnOrderId: order.shiprocketReturnOrderId,
      shiprocketReturnShipmentId: order.shiprocketReturnShipmentId,
    });

    return res.status(200).json({
      success: true,
      message:
        "Return request submitted successfully. Refund will be processed after successful pickup and verification.",
      order,
    });
  } catch (error) {
    console.error("RETURN ORDER ERROR:", error.response?.data || error.message);

    return res.status(500).json({
      success: false,
      message: error.response?.data?.message || error.message,
    });
  }
};

// =====================================================
// REPLACE ORDER
// =====================================================

export const replaceOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).populate(
      "items.product"
    );

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    if (!order.user || order.user.toString() !== req.user.userId) {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
      });
    }

    if (order.orderStatus !== "Delivered") {
      return res.status(400).json({
        success: false,
        message: "Replacement is only available after delivery.",
      });
    }

    if (order.replaceStatus !== "Not Requested") {
      return res.status(400).json({
        success: false,
        message: "Replacement request already submitted.",
      });
    }

    const user = await User.findById(order.user);

    const shiprocketData = await createShiprocketReturnOrder(
      order,
      user,
      "REPLACEMENT"
    );

    order.replaceStatus = "Requested";

    order.returnType = "REPLACEMENT";

    order.shiprocketReturnOrderId = shiprocketData.order_id?.toString() || "";

    order.shiprocketReturnShipmentId =
      shiprocketData.shipment_id?.toString() || "";

    order.returnAwbCode = shiprocketData.awb_code || "";

    await order.save();

    console.log("REPLACEMENT RETURN SAVED:", {
      replaceStatus: order.replaceStatus,
      shiprocketReturnOrderId: order.shiprocketReturnOrderId,
      shiprocketReturnShipmentId: order.shiprocketReturnShipmentId,
    });

    return res.status(200).json({
      success: true,
      message:
        "Replacement request submitted successfully. Pickup will be processed first.",
      order,
    });
  } catch (error) {
    console.error(
      "REPLACE ORDER ERROR:",
      error.response?.data || error.message
    );

    return res.status(500).json({
      success: false,
      message: error.response?.data?.message || error.message,
    });
  }
};

// =====================================================
// DOWNLOAD INVOICE
// =====================================================

export const downloadInvoice = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id)
      .populate("user")
      .populate("items.product");

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    if (order.user && order.user._id.toString() !== req.user.userId) {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
      });
    }

    const doc = new PDFDocument({
      margin: 40,
    });

    res.setHeader("Content-Type", "application/pdf");

    res.setHeader(
      "Content-Disposition",
      `attachment; filename=Invoice-${order.orderId}.pdf`
    );

    doc.pipe(res);

    // ================= HEADER =================

    doc.lineWidth(1).rect(20, 20, 555, 800).stroke("#cfcfcf");

    doc.rect(0, 0, 595, 85).fill("#0b3d1f");

    doc
      .fillColor("white")
      .fontSize(24)
      .font("Helvetica-Bold")
      .text("SATTVIVA NATURALS", 40, 20);

    doc
      .fontSize(10)
      .font("Helvetica")
      .text("WHEN PURITY MEETS LIFE", 42, 50);

    doc.fontSize(18).font("Helvetica-Bold").text("TAX INVOICE", 380, 20);

    doc
      .fontSize(10)
      .font("Helvetica")
      .text(`Invoice No : INV-${order._id.toString().slice(-6)}`, 380, 45);

    doc.text(
      `Invoice Date : ${new Date(order.createdAt).toLocaleDateString()}`,
      380,
      60
    );

    doc.moveDown(4);

    // ================= SOLD BY =================

    doc.fillColor("black").font("Helvetica-Bold").fontSize(12).text("SOLD BY", 40, 120);

    doc
      .font("Helvetica")
      .fontSize(10)
      .text("SattViva Naturals Pvt. Ltd.", 40, 140);

    doc.text("Kanpur, Uttar Pradesh", 40, 155);
    doc.text("GSTIN: XXABCDE1234F1Z5", 40, 170);
    doc.text("Email: info@sattvivanaturals.in", 40, 185);
    doc.text("Phone: +91 8448349300", 40, 200);

    // ================= BILL TO =================

    doc.font("Helvetica-Bold").fontSize(12).text("BILL TO", 250, 120);

    doc
      .font("Helvetica")
      .fontSize(10)
      .text(order.shippingAddress.fullName, 250, 140);

    doc.text(order.shippingAddress.address, 250, 155, {
      width: 180,
    });

    doc.text(
      `${order.shippingAddress.city}, ${order.shippingAddress.state}`,
      250,
      185
    );

    doc.text(order.shippingAddress.email, 250, 200);
    doc.text(order.shippingAddress.phone, 250, 215);

    // ================= SHIP TO =================

    doc.font("Helvetica-Bold").fontSize(12).text("SHIP TO", 430, 120);

    doc
      .font("Helvetica")
      .fontSize(10)
      .text("Same as Billing Address", 430, 140);

    // ================= PRODUCT TABLE =================

    let tableTop = 270;

    doc.fillColor("#0b3d1f").rect(40, tableTop, 515, 25).fill();

    doc.fillColor("white").font("Helvetica-Bold").fontSize(10);

    doc.text("S.No", 50, tableTop + 8);
    doc.text("Product", 95, tableTop + 8);
    doc.text("Qty", 330, tableTop + 8);
    doc.text("Price", 390, tableTop + 8);
    doc.text("Amount", 470, tableTop + 8);

    let y = tableTop + 25;

    doc.font("Helvetica").fillColor("black");

    let subtotal = 0;

    order.items.forEach((item, index) => {
      const amount = item.price * item.quantity;

      subtotal += amount;

      doc.rect(40, y, 515, 25).stroke();

      doc.text(index + 1, 50, y + 8);

      doc.text(
        `${item.product?.title || "Product"}${item.variantSize ? ` (${item.variantSize})` : ""}`,
        95,
        y + 8,
        {
          width: 220,
        }
      );

      doc.text(item.quantity.toString(), 330, y + 8);

      doc.text(`Rs. ${item.price}`, 390, y + 8);

      doc.text(`Rs. ${amount}`, 470, y + 8);

      y += 25;
    });

    y += 20;

    // ================= ORDER SUMMARY =================

    doc.font("Helvetica-Bold").fontSize(11).text("Order Summary", 340, y);

    y += 25;

    doc.font("Helvetica").fontSize(10);

    // Subtotal
    doc.text("Subtotal", 340, y);
    doc.text(`Rs. ${subtotal}`, 470, y);

    y += 18;

    // Coupon
    doc.text("Coupon", 340, y);
    doc.text(order.couponCode || "N/A", 470, y);

    y += 18;

    // Discount
    doc.text("Discount", 340, y);
    doc.text(`- Rs. ${order.discount || 0}`, 470, y);

    y += 18;

    // Shipping
    doc.text("Shipping", 340, y);
    doc.text("Rs. 0", 470, y);

    y += 18;

    // Divider
    doc.moveTo(340, y).lineTo(540, y).stroke();

    y += 10;

    // Grand Total
    doc.font("Helvetica-Bold").fontSize(12);

    doc.text("Grand Total", 340, y);
    doc.text(`Rs. ${order.totalAmount}`, 470, y);

    y += 45;

    // ================= PAYMENT DETAILS =================

    doc.font("Helvetica-Bold").fontSize(11).text("Payment Details", 40, y);

    y += 20;

    doc.font("Helvetica").fontSize(10);

    doc.text(`Payment Method : ${order.paymentMethod}`, 40, y);

    y += 18;

    doc.text(`Payment Status : ${order.paymentStatus}`, 40, y);

    y += 18;

    doc.text(`Order Status : ${order.orderStatus}`, 40, y);

    y += 45;

    // ================= DECLARATION =================

    doc.font("Helvetica-Bold").fontSize(11).text("Declaration", 40, y);

    y += 18;

    doc
      .font("Helvetica")
      .fontSize(9)
      .text(
        "We declare that this invoice shows the actual price of the goods described and all particulars are true and correct.",
        40,
        y,
        {
          width: 500,
        }
      );

    y += 50;

    doc
      .fontSize(9)
      .fillColor("gray")
      .text(
        "This is a computer generated invoice. No signature is required.",
        40,
        y,
        {
          align: "center",
        }
      );

    doc.end();
  } catch (error) {
    console.error("INVOICE ERROR:");
    console.error(error);

    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        message: error.message,
      });
    }
  }
};