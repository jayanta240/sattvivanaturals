import express from "express";

import {
  createOrder,
  getMyOrders,
  getAllOrders,
  getOrderById,
  updateOrderStatus,
  updateTrackingNumber,
  createRazorpayOrder,
  cancelOrder,
  returnOrder,
  replaceOrder,
  createBuyNowOrder,
  downloadInvoice,
  sendReviewEmailManually,
} from "../controllers/orderController.js";

import authMiddleware, {
  optionalAuthMiddleware,
} from "../middleware/authMiddleware.js";

import adminMiddleware from "../middleware/adminMiddleware.js";
import { auditAdminAction } from "../utils/auditLogger.js";





const router = express.Router();

router.post(
  "/",
  optionalAuthMiddleware,
  auditAdminAction("order.created", "order"),
  createOrder
);

router.get("/my-orders", authMiddleware, getMyOrders);

router.post(
  "/:id/send-review",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("order.review_email_sent", "order"),
  sendReviewEmailManually
);

router.get("/", authMiddleware, adminMiddleware, getAllOrders);

// Used by the success page to poll for Shiprocket order/shipment IDs,
// which are created in the background after the order response.
router.get("/:id", optionalAuthMiddleware, getOrderById);

router.put("/:id/status", authMiddleware, adminMiddleware, auditAdminAction("order.status_updated", "order"), updateOrderStatus);

router.put("/:id/tracking", authMiddleware, adminMiddleware, auditAdminAction("order.tracking_updated", "order"), updateTrackingNumber);

router.post(
  "/create-razorpay-order",
  optionalAuthMiddleware,
  auditAdminAction("payment.checkout_started", "payment"),
  createRazorpayOrder
);

router.put(
    "/:id/cancel",
    authMiddleware,
    auditAdminAction("order.cancelled", "order"),
    cancelOrder
  );


  router.post(
    "/buy-now",
    optionalAuthMiddleware,
    auditAdminAction("order.buy_now_created", "order"),
    createBuyNowOrder
  );

  router.put(
    "/:id/return",
    authMiddleware,
    auditAdminAction("order.return_requested", "order"),
    returnOrder
  );
  
  router.put(
    "/:id/replace",
    authMiddleware,
    auditAdminAction("order.replacement_requested", "order"),
    replaceOrder
  );

  router.get(
  "/:id/invoice",
  authMiddleware,
  downloadInvoice
);
export default router;