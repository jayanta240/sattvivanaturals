
import Cart from "../models/Cart.js";
import Product from "../models/Product.js";
import AbandonedCart from "../models/AbandonedCart.js";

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

const getSampleComboKey = (product) => {
  const slug = String(product?.slug || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (SAMPLE_DELIVERY_FEES[slug] !== undefined) return slug;
  const match = String(product?.title || product?.name || "").match(/\bcombo\s*([456])\b/i);
  return match ? `combo${match[1]}` : null;
};

// =====================================================
// ABANDONED CART TRACKING
// =====================================================

export const syncAbandonedCart = async (userId) => {
  if (!userId) return;

  const cart = await Cart.findOne({ user: userId }).populate(
    "items.product"
  );

  const validItems = (cart?.items || []).filter(
    (item) => item.product
  );

  const existing = await AbandonedCart.findOne({
    user: userId,
    status: { $in: ["active", "abandoned"] },
  });

  if (!validItems.length) {
    if (existing) {
      existing.items = [];
      existing.totalAmount = 0;
      existing.status = "cleared";
      existing.lastActivityAt = new Date();
      await existing.save();
    }
    return;
  }

  const items = validItems.map((item) => {
    const variant = item.variantId
      ? item.product.variants.id(item.variantId)
      : null;

    const price = Number(
      variant?.price ?? item.product.price
    ) || 0;

    return {
      product: item.product._id,
      quantity: item.quantity,
      price,
    };
  });

  const totalAmount = items.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0
  );

  if (existing) {
    existing.items = items;
    existing.totalAmount = totalAmount;
    existing.lastActivityAt = new Date();
    existing.status = "active";
    existing.recoveredOrder = null;
    existing.recoveredAt = null;
    await existing.save();
    return existing;
  }

  return AbandonedCart.create({
    user: userId,
    items,
    totalAmount,
    firstAddedAt: new Date(),
    lastActivityAt: new Date(),
    status: "active",
  });
};

// =====================================================
// ADD TO CART
// =====================================================

export const addToCart = async (req, res) => {
  try {
    const { productId, variantId, quantity = 1 } = req.body;

    const itemQuantity = Number(quantity);

    if (
      !productId ||
      !Number.isSafeInteger(itemQuantity) ||
      itemQuantity <= 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid product or quantity",
      });
    }

    const product = await Product.findById(productId);

    if (!product || !product.isActive) {
      return res.status(404).json({
        success: false,
        message: "Product not found or unavailable",
      });
    }

    // The frontend uses productId as the ID for products without variants.
    const selectedVariantId =
      variantId && variantId.toString() !== productId.toString()
        ? variantId
        : null;

    let selectedVariant = null;

    if (selectedVariantId) {
      selectedVariant = product.variants.id(selectedVariantId);

      if (!selectedVariant) {
        return res.status(400).json({
          success: false,
          message: "Selected product variant not found",
        });
      }
    }

    const availableStock = selectedVariant
      ? Number(selectedVariant.stock)
      : Number(product.stock);

    const cart = await Cart.findOne({ user: req.user.userId }).populate("items.product");
    const sampleKey = getSamplePackCode(product);
    const isSample = Boolean(sampleKey);
    const existingSampleSlugs = new Set((cart?.items || []).map((item) => getSamplePackCode(item.product)).filter(Boolean));
    const hasSample = existingSampleSlugs.size > 0;
    const hasRegular = (cart?.items || []).some((item) => item.product && !getSampleComboKey(item.product));
    if ((isSample && hasRegular) || (!isSample && hasSample)) return res.status(400).json({ success: false, message: "Sample combos cannot be ordered with regular products. Please place a separate order." });
    if (isSample && itemQuantity > 1) return res.status(400).json({ success: false, message: "For more sample packs contact Sattviva Naturals" });
    if (isSample && !existingSampleSlugs.has(sampleKey) && existingSampleSlugs.size >= 2) return res.status(400).json({ success: false, message: "You can select only two different sample combos per order." });

    const existingItem = cart?.items.find((item) => {
      const sameProduct =
        item.product.toString() === productId.toString();

      const existingVariantId = item.variantId?.toString() || null;
      const newVariantId = selectedVariantId?.toString() || null;

      return sameProduct && existingVariantId === newVariantId;
    });

    const requestedQuantity =
      (existingItem?.quantity || 0) + itemQuantity;

    if (isSample && requestedQuantity > 1) {
      return res.status(400).json({
        success: false,
        message: "For more sample packs contact Sattviva Naturals",
      });
    }

    if (requestedQuantity > availableStock) {
      return res.status(400).json({
        success: false,
        message: "Not enough stock available",
      });
    }

    let updatedCart = cart;

    if (!updatedCart) {
      updatedCart = await Cart.create({
        user: req.user.userId,
        items: [
          {
            product: productId,
            variantId: selectedVariantId,
            quantity: itemQuantity,
          },
        ],
      });
    } else if (existingItem) {
      existingItem.quantity = requestedQuantity;
      await updatedCart.save();
    } else {
      updatedCart.items.push({
        product: productId,
        variantId: selectedVariantId,
        quantity: itemQuantity,
      });

      await updatedCart.save();
    }

    res.status(200).json({
      success: true,
      cart: updatedCart,
    });

    void syncAbandonedCart(req.user.userId).catch((error) => {
      console.error("ABANDONED CART SYNC ERROR:", error);
    });
  } catch (error) {
    console.error("CART ADD ERROR:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// =====================================================
// GET CART
// =====================================================

export const getCart = async (req, res) => {
  try {
    const cart = await Cart.findOne({
      user: req.user.userId,
    }).populate("items.product");

    if (cart) {
      cart.items = cart.items.filter((item) => item.product);
      await cart.save();
    }

    res.status(200).json({
      success: true,
      cart,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// =====================================================
// UPDATE CART QUANTITY
// =====================================================

export const updateCartItem = async (req, res) => {
  try {
    const { productId, quantity } = req.body;
    const itemQuantity = Number(quantity);

    if (!Number.isSafeInteger(itemQuantity) || itemQuantity <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid quantity",
      });
    }

    const cart = await Cart.findOne({
      user: req.user.userId,
    });

    if (!cart) {
      return res.status(404).json({
        success: false,
        message: "Cart not found",
      });
    }

    const item = cart.items.find((cartItem) => {
      const id = cartItem.variantId?.toString() ||
        cartItem.product.toString();

      return id === productId.toString();
    });

    if (!item) {
      return res.status(404).json({
        success: false,
        message: "Product not found in cart",
      });
    }

    const product = await Product.findById(item.product);

    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found",
      });
    }

    const isSample = Boolean(getSamplePackCode(product));
    if (isSample && itemQuantity > 1) return res.status(400).json({ success: false, message: "For more sample packs contact Sattviva Naturals" });

    const variant = item.variantId
      ? product.variants.id(item.variantId)
      : null;

    if (item.variantId && !variant) {
      return res.status(400).json({
        success: false,
        message: "Selected variant is no longer available",
      });
    }

    const availableStock = variant
      ? Number(variant.stock)
      : Number(product.stock);

    if (itemQuantity > availableStock) {
      return res.status(400).json({
        success: false,
        message: "Not enough stock available",
      });
    }

    item.quantity = itemQuantity;

    await cart.save();
    await syncAbandonedCart(req.user.userId);

    res.status(200).json({
      success: true,
      cart,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// =====================================================
// REMOVE FROM CART
// =====================================================

export const removeFromCart = async (req, res) => {
  try {
    const { productId } = req.params;

    const cart = await Cart.findOne({
      user: req.user.userId,
    });

    if (!cart) {
      return res.status(404).json({
        success: false,
        message: "Cart not found",
      });
    }

    cart.items = cart.items.filter((item) => {
      const id = item.variantId?.toString() ||
        item.product.toString();

      return id !== productId.toString();
    });

    await cart.save();
    await syncAbandonedCart(req.user.userId);

    res.status(200).json({
      success: true,
      cart,
    });
  } catch (error) {
    console.error("REMOVE CART ERROR:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};
