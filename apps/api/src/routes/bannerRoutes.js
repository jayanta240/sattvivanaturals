import express from "express";

import {
  getAllBanners,
  getActiveBanners,
  createBanner,
  updateBanner,
  deleteBanner,
  toggleBannerStatus,
} from "../controllers/bannerController.js";

import authMiddleware from "../middleware/authMiddleware.js";
import adminMiddleware from "../middleware/adminMiddleware.js";
import { auditAdminAction } from "../utils/auditLogger.js";

const router = express.Router();


// ==========================================
// PUBLIC
// ==========================================

// Website Hero ke liye
router.get("/active", getActiveBanners);


// ==========================================
// ADMIN
// ==========================================

// Saare banners
router.get(
  "/",
  authMiddleware,
  adminMiddleware,
  getAllBanners
);

// Create
router.post(
  "/",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("banner.created", "banner"),
  createBanner
);

// Update
router.put(
  "/:id",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("banner.updated", "banner"),
  updateBanner
);

// Delete
router.delete(
  "/:id",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("banner.deleted", "banner"),
  deleteBanner
);

// Activate / Deactivate
router.patch(
  "/:id/toggle",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("banner.status_changed", "banner"),
  toggleBannerStatus
);

export default router;