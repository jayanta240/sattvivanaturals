import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { trackMetaEvent } from '@/lib/metaPixel';
const API = import.meta.env.VITE_API_URL;


const CartContext = createContext();

const CART_STORAGE_KEY = 'e-commerce-cart';

const getSamplePackCode = (product = {}) => {
  const explicit = String(product.samplePackCode || "").toLowerCase();
  if (["sample-combo-1", "sample-combo-2", "sample-combo-3"].includes(explicit)) return explicit;
  const slug = String(product.slug || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const legacy = { combo4: "sample-combo-1", combo5: "sample-combo-2", combo6: "sample-combo-3" };
  if (legacy[slug]) return legacy[slug];
  const match = `${product.title || product.name || ""} ${product.slug || ""}`.match(/sample\s*combo\s*([123])\b/i);
  return match ? `sample-combo-${match[1]}` : null;
};

const SAMPLE_PACK_DELIVERY_FEES = {
  "sample-combo-1": 100,
  "sample-combo-2": 100,
  "sample-combo-3": 150,
};


export const useCart = () => useContext(CartContext);

export const CartProvider = ({ children }) => {
  const [cartItems, setCartItems] =
  useState(() => {

    try {

      const savedCart =
        localStorage.getItem(
          CART_STORAGE_KEY
        );


      return savedCart
        ? JSON.parse(savedCart)
        : [];

    } catch (error) {

      console.error(
        "Cart localStorage error:",
        error
      );

      return [];

    }

  });

  useEffect(() => {
  const fetchCart = async () => {
    try {
      const token = localStorage.getItem("token");

      if (!token) {

        console.log(
          "GUEST CART: Using localStorage"
        );
      
        return;
      
      }

      const response = await fetch(
        `${API}/cart`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );

      const data = await response.json();

      if (!data.success || !data.cart) return;
const formattedItems = data.cart.items
  .filter((item) => item.product)
  .map((item) => {
    const selectedVariant = item.variantId
      ? item.product.variants?.find(
          (variant) =>
            variant._id.toString() === item.variantId.toString()
        )
      : null;

    return {
      product: {
        ...item.product,
        image: item.product.images?.[0] || "/images/logo.png",
      },
      variant: {
        id: item.variantId || item.product._id,
        _id: item.variantId || item.product._id,
        title: selectedVariant?.size || item.product.category,
        price:
          selectedVariant?.price ??
          item.product.price,
        price_formatted: `₹${
          selectedVariant?.price ??
          item.product.price
        }`,
        inventory_quantity:
          selectedVariant?.stock ??
          item.product.stock,
        manage_inventory: true,
      },
      quantity: item.quantity,
    };
  });

setCartItems(formattedItems);

    } catch (error) {
      console.error("Cart fetch error:", error);
    }
  };

  fetchCart();
}, []);

  useEffect(() => {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cartItems));
  }, [cartItems]);

  const addToCart = useCallback(
    async (
      product,
      variant,
      quantity,
      availableQuantity
    ) => {
      const token =
        localStorage.getItem("token");
      const productId = product?._id || product?.id;

      if (!productId) {
        throw new Error("This product is unavailable and cannot be added to the cart.");
      }

      // Some products do not have size/weight variants. Treat the product itself
      // as its default variant so the same Add to Cart action works on mobile and
      // desktop product pages.
      const cartVariant = variant || {
        id: productId,
        _id: productId,
        title: product?.category || "Default",
        price: product?.price || 0,
        price_formatted: `₹${product?.price || 0}`,
        inventory_quantity: availableQuantity,
        manage_inventory: false,
      };
      const variantId = (cartVariant.id || cartVariant._id).toString();
      const sampleCode = getSamplePackCode(product);
      const isSample = Boolean(sampleCode);
      const existingSampleCodes = new Set(cartItems.map(item => getSamplePackCode(item.product)).filter(Boolean));
      const hasSample = existingSampleCodes.size > 0;
      const hasRegular = cartItems.some(item => !getSamplePackCode(item.product));
      if ((isSample && hasRegular) || (!isSample && hasSample)) throw new Error("Sample combos cannot be ordered with regular products. Please place a separate order.");
      if (isSample && !existingSampleCodes.has(sampleCode) && existingSampleCodes.size >= 2) throw new Error("You can select only two different sample combos per order.");
      const existingItem = cartItems.find(
          item =>
            (item.variant.id || item.variant._id).toString() ===
            variantId.toString()
      );
  
      const currentCartQuantity =
        existingItem
          ? existingItem.quantity
          : 0;

      if (isSample && currentCartQuantity + Number(quantity) > 1) {
        throw new Error("For more sample packs contact Sattviva Naturals");
      }
  
      if (
        cartVariant.manage_inventory &&
        currentCartQuantity + quantity >
          availableQuantity
      ) {
        throw new Error(
          `Not enough stock for ${product.title} (${variant.title}). Only ${availableQuantity} left.`
        );
      }
  
      // =========================
      // GUEST CART
      // =========================
  
      if (!token) {
        setCartItems(prevItems => {
          const variantId = (cartVariant.id || cartVariant._id).toString();

          const existingItem = prevItems.find(
            item =>
              (item.variant.id || item.variant._id).toString() ===
              variantId.toString()
          );
  
          if (existingItem) {
            return prevItems.map(item =>
              (item.variant.id || item.variant._id).toString() ===
(cartVariant.id || cartVariant._id).toString()
                ? {
                    ...item,
                    quantity:
                      item.quantity +
                      quantity,
                  }
                : item
            );
          }
  
          return [
            ...prevItems,
            {
              product,
              variant: cartVariant,
              quantity,
            },
          ];
        });
  
        trackMetaEvent("AddToCart", {
          content_ids: [String(productId)],
          content_type: "product",
          value: Number(cartVariant.price || product?.price || 0) * Number(quantity || 1),
          num_items: Number(quantity || 1),
        });

        return;
      }
  
      // =========================
      // LOGGED-IN USER CART
      // =========================
  
      // Update the interface first, just as we do for guests. The server update
      // follows immediately; if it fails, restore the exact previous cart.
      const previousItems = cartItems;
      const canonicalId = variantId;
      setCartItems(prevItems => {

        const existingItem = prevItems.find(
          item =>
            (item.variant.id || item.variant._id).toString() ===
            canonicalId
        );
  
        if (existingItem) {
          return prevItems.map(item =>
            (item.variant.id || item.variant._id).toString() === canonicalId
              ? {
                  ...item,
                  quantity:
                    item.quantity + quantity,
                }
              : item
          );
        }
  
        return [
          ...prevItems,
          {
            product,
            variant: { ...cartVariant, id: canonicalId, _id: canonicalId },
            quantity,
          },
        ];
      });

      try {
        const response = await fetch(
          `${API}/cart/add`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ productId, variantId,quantity }),
          }
        );

        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.message || "Failed to add product to cart");
        }

        trackMetaEvent("AddToCart", {
          content_ids: [String(productId)],
          content_type: "product",
          value: Number(cartVariant.price || product?.price || 0) * Number(quantity || 1),
          num_items: Number(quantity || 1),
        });
      } catch (error) {
        setCartItems(previousItems);
        throw error;
      }
    },
    [cartItems]
  );

  const removeFromCart = useCallback(
    async (variantId) => {
      const token = localStorage.getItem("token");

      if (!token) {
        setCartItems((items) =>
          items.filter(
            (item) =>
              (item.variant.id || item.variant._id).toString() !==
              variantId.toString()
          )
        );
        return;
      }

      try {
        const response = await fetch(`${API}/cart/remove/${variantId}`, {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        const data = await response.json();

        if (!response.ok || !data.success) {
          throw new Error(data.message || "Failed to remove item");
        }

        setCartItems((items) =>
          items.filter(
            (item) =>
              (item.variant.id || item.variant._id).toString() !==
              variantId.toString()
          )
        );
      } catch (error) {
        console.error("Remove cart error:", error);
        throw error;
      }
    },
    []
  );

  const updateQuantity = useCallback(
    async (variantId, quantity) => {

     
      try {
  
        const token =
          localStorage.getItem("token");
  
  
        // =========================
        // GUEST CART
        // =========================
  
        if (!token) {
  
          setCartItems(prevItems =>
            prevItems.map(item =>
              item.variant.id.toString() === variantId.toString()
                ? {
                    ...item,
                    quantity,
                  }
                : item
            )
          );
  
          return;
  
        }
  
  
        // =========================
        // LOGGED-IN USER CART
        // =========================
  
        const response = await fetch(
          `${API}/cart/update`,
          {
            method: "PUT",
  
            headers: {
              "Content-Type":
                "application/json",
  
              Authorization:
                `Bearer ${token}`,
            },
  
            body: JSON.stringify({
              productId: variantId.toString(),
              quantity,
            }),
          }
        );
  
  
        const data =
          await response.json();
  
  
        if (!response.ok) {
  
          throw new Error(
            data.message ||
            "Failed to update cart"
          );
  
        }
  
  
        setCartItems(prevItems =>
          prevItems.map(item =>
            item.variant.id.toString() === variantId.toString()
              ? {
                  ...item,
                  quantity,
                }
              : item
          )
        );
  
  
      } catch (error) {
  
        console.error(
          "Update cart error:",
          error
        );
  
      }
  
    },
    [cartItems]
  );

  const clearCart = useCallback(() => {
  setCartItems([]);

  localStorage.removeItem(
    CART_STORAGE_KEY
  );
}, []);

  const getCartTotal = useCallback(() => {
    const total = cartItems.reduce(
      (sum, item) =>
        sum +
        Number(
          item.variant?.price ??
          item.product?.price ??
          0
        ) * Number(item.quantity || 1),
      0
    );

    return `₹${total}`;
  }, [cartItems]);

  const value = useMemo(() => ({
    cartItems,
    addToCart,
    removeFromCart,
    updateQuantity,
    clearCart,
    getCartTotal,
  }), [cartItems, addToCart, removeFromCart, updateQuantity, clearCart, getCartTotal]);

  return (
    <CartContext.Provider value={value}>
      {children}
    </CartContext.Provider>
  )
};
