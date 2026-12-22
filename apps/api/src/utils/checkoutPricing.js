import Cart from "../models/Cart.js";
import Product from "../models/Product.js";
import Coupon from "../models/Coupon.js";
import crypto from "crypto";
import razorpay from "../config/razorpay.js";

const money = (value) =>
  Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const getSamplePackCode = (product = {}) => {
  const explicit = String(product.samplePackCode || "").toLowerCase();
  if (["sample-combo-1", "sample-combo-2", "sample-combo-3"].includes(explicit)) return explicit;
  const slug = String(product.slug || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const legacy = { combo4: "sample-combo-1", combo5: "sample-combo-2", combo6: "sample-combo-3" };
  if (legacy[slug]) return legacy[slug];
  const match = \`\${product.title || product.name || ""} \${product.slug || ""}\`.match(/(?:sample\s*)?combo\s*([123])\b/i);
  return match ? \`sample-combo-\${match[1]}\` : null;
};

const SAMPLE_PACK_DELIVERY_FEES = {
  "sample-combo-1": 100,
  "sample-combo-2": 100,
  "sample-combo-3": 150,
};
const getSampleDeliveryFee = (product) => {
  const key = getSamplePackCode(product);
  return key ? SAMPLE_PACK_DELIVERY_FEES[key] : undefined;
};

const getSampleComboKey = (product) => {
  const slug = String(product?.slug || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (SAMPLE_DELIVERY_FEES[slug] !== undefined) return slug;
  const title = String(product?.title || product?.name || "");
  const match = title.match(/\bcombo\s*([456])\b/i);
  return match ? `combo${match[1]}` : null;
};

const getSampleDeliveryFee = (product) => {
  const key = getSampleComboKey(product);
  return key ? SAMPLE_DELIVERY_FEES[key] : undefined;
};

export const buildCheckoutQuote = async ({
  userId,
  productId,
  variantId,
  quantity,
  guestItems = [],
  couponCode,
  paymentMethod,
}) => {
  let sourceItems = [];

  // BUY NOW
  if (productId) {
    sourceItems = [{
      product: await Product.findById(productId),
      variantId,
      quantity,
    }];
  }
  // Use the exact item/variant selections submitted by checkout for BOTH
  // logged-in and guest customers. Prices are never trusted from the client:
  // each product and variant is reloaded from MongoDB below.
  //
  // This matters for multi-item carts: the logged-in database cart can be
  // stale while checkout already has the latest selected small-package
  // variants. Previously, logged-in checkout ignored guestItems and rebuilt
  // prices from the database cart, potentially using the base product price.
  else if (Array.isArray(guestItems) && guestItems.length > 0) {
    sourceItems = await Promise.all(
      guestItems.map(async (item) => ({
        product: await Product.findById(item.productId),
        variantId: item.variantId,
        quantity: item.quantity,
      }))
    );
  }
  // Fallback for older callers that do not submit checkout items.
  else if (userId) {
    const cart = await Cart.findOne({ user: userId })
      .populate("items.product");

    if (!cart?.items?.length) {
      throw new Error("Cart is empty");
    }

    sourceItems = cart.items.map((item) => ({
      product: item.product,
      variantId: item.variantId,
      quantity: item.quantity,
    }));
  } else {
    throw new Error("Checkout items are required");
  }
  let subtotal = 0;
  let deliveryCharge = 0;
  const items = [];
  const sampleItems = sourceItems.filter(({ product }) => getSampleDeliveryFee(product) !== undefined);
  const regularItems = sourceItems.filter(({ product }) => getSampleDeliveryFee(product) === undefined);
  if (sampleItems.length && regularItems.length) throw new Error("Sample combos cannot be ordered with regular products. Please place a separate order.");
  if (sampleItems.length > 2) throw new Error("You can select a maximum of two different sample combos.");
  if (new Set(sampleItems.map(({ product }) => getSampleComboKey(product))).size !== sampleItems.length) throw new Error("Please contact for more sample packs");

  for (const item of sourceItems) {
    const product = item.product;
    const itemQuantity = Number(item.quantity);

    if (!product || !product.isActive) {
      throw new Error("A product is unavailable");
    }

    if (!Number.isSafeInteger(itemQuantity) || itemQuantity <= 0) throw new Error("Invalid product quantity");
    const sampleFee = getSampleDeliveryFee(product);
    if (sampleFee !== undefined && itemQuantity > 1) throw new Error("Please contact for more sample packs");
    if (sampleFee !== undefined) deliveryCharge += sampleFee;

    const selectedVariantId =
      item.variantId &&
      item.variantId.toString() !== product._id.toString()
        ? item.variantId
        : null;

    const variant = selectedVariantId
      ? product.variants.id(selectedVariantId)
      : null;

    if (selectedVariantId && !variant) {
      throw new Error(`Selected variant for ${product.title} was not found`);
    }

    const availableStock = Number(
      variant ? variant.stock : product.stock
    );

    if (itemQuantity > availableStock) {
      throw new Error(`${product.title} does not have enough stock`);
    }

    const unitPrice = money(
      variant?.price ?? product.price
    );

    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error(`Invalid price for ${product.title}`);
    }

    subtotal += unitPrice * itemQuantity;

    items.push({
      product,
      productId: product._id,
      variantId: variant?._id || null,
      variantSize: variant?.size || "",
      quantity: itemQuantity,
      price: unitPrice,
    });
  }

  subtotal = money(subtotal);

  let appliedDiscount = 0;
  let normalizedCouponCode = "";

  if (couponCode) {
    if (paymentMethod === "COD") {
      throw new Error("Coupons are applicable only for prepaid orders");
    }

    normalizedCouponCode = String(couponCode).trim().toUpperCase();

    const coupon = await Coupon.findOne({
      code: normalizedCouponCode,
      isActive: true,
    });

    if (!coupon) {
      throw new Error("Invalid coupon");
    }

    if (coupon.expiryDate && new Date(coupon.expiryDate) < new Date()) {
      throw new Error("This coupon has expired");
    }

    // SATTVIVA15 requires a product subtotal strictly greater than ₹250.
    // Shipping/delivery charges are deliberately excluded from subtotal.
    const isSattviva15 = normalizedCouponCode === "SATTVIVA15";
    const minimumAmount = isSattviva15
      ? 250
      : Number(coupon.minimumAmount || 0);
    const belowMinimum = isSattviva15
      ? subtotal <= minimumAmount
      : subtotal < minimumAmount;

    if (belowMinimum) {
      throw new Error(
        isSattviva15
          ? "SATTVIVA15 is valid only on product orders above ₹250"
          : `Minimum order amount is ₹${minimumAmount}`
      );
    }

    const value = Number(coupon.discountValue);

    appliedDiscount =
      coupon.discountType === "percentage"
        ? (subtotal * value) / 100
        : value;

    appliedDiscount = money(
      Math.max(0, Math.min(appliedDiscount, subtotal))
    );
  }

  const totalAmount = money(subtotal - appliedDiscount + deliveryCharge);

  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    const hasFreeSample = items.some((item) => item.price === 0);
    throw new Error(
      hasFreeSample
        ? "Sample pack delivery charge could not be calculated. Please refresh your cart and try again."
        : "Invalid order total"
    );
  }

  return {
    items,
    subtotal,
    deliveryCharge: money(deliveryCharge),
    discount: appliedDiscount,
    totalAmount,
    couponCode: normalizedCouponCode,
  };
};

export const verifyRazorpayPayment = async ({
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature,
  expectedAmount,
}) => {
  if (
    !razorpayOrderId ||
    !razorpayPaymentId ||
    !razorpaySignature
  ) {
    throw new Error("Razorpay payment details are incomplete");
  }

  const secret = process.env.RAZORPAY_KEY_SECRET;

  if (!secret) {
    throw new Error("Razorpay server configuration is missing");
  }

  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest("hex");

  const received = Buffer.from(String(razorpaySignature), "hex");
  const expected = Buffer.from(expectedSignature, "hex");

  if (
    received.length !== expected.length ||
    !crypto.timingSafeEqual(received, expected)
  ) {
    throw new Error("Razorpay signature verification failed");
  }

  const [payment, razorpayOrder] = await Promise.all([
    razorpay.payments.fetch(razorpayPaymentId),
    razorpay.orders.fetch(razorpayOrderId),
  ]);

  const expectedPaise = Math.round(money(expectedAmount) * 100);

  if (
    payment.order_id !== razorpayOrderId ||
    payment.status !== "captured" ||
    payment.currency !== "INR" ||
    payment.amount !== expectedPaise ||
    razorpayOrder.amount !== expectedPaise ||
    razorpayOrder.currency !== "INR"
  ) {
    throw new Error("Payment amount or status could not be verified");
  }

  return true;
};
