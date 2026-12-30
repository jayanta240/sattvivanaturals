import express from "express";

import {createCoupon, getVisibleCoupons, applyCoupon,  getAllCoupons, updateCoupon, deleteCoupon,} from "../controllers/couponController.js";

import authMiddleware from "../middleware/authMiddleware.js";

import adminMiddleware from "../middleware/adminMiddleware.js";
import { auditAdminAction } from "../utils/auditLogger.js";

const router = express.Router();

router.post(
  "/",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("coupon.created", "coupon"),
  createCoupon
);

router.get(
  "/",
  getVisibleCoupons
);

router.post(
  "/apply",
  applyCoupon
);

router.get(
  "/admin",
  authMiddleware,
  adminMiddleware,
  getAllCoupons
);

router.put(
  "/:id",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("coupon.updated", "coupon"),
  updateCoupon
);

router.delete(
  "/:id",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("coupon.deleted", "coupon"),
  deleteCoupon
);
export default router;