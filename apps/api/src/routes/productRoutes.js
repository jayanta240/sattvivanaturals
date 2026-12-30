import express from "express";
import {createProduct, getProducts, getProductById, getSeoIndexProducts, updateProduct, deleteProduct} from "../controllers/productController.js";
import authMiddleware from "../middleware/authMiddleware.js";
import adminMiddleware from "../middleware/adminMiddleware.js";
import { auditAdminAction } from "../utils/auditLogger.js";

const router = express.Router();
router.get("/", getProducts);

router.get("/seo-index", getSeoIndexProducts);

router.get("/:id", getProductById);

router.post(
  "/",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("product.created", "product"),
  createProduct
);

router.put(
  "/:id",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("product.updated", "product"),
  updateProduct
);

router.delete(
  "/:id",
  authMiddleware,
  adminMiddleware,
  auditAdminAction("product.deleted", "product"),
  deleteProduct
);
export default router;