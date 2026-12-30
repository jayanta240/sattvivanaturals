import express from "express";
import {createCategory, getCategories, getCategoryById, updateCategory, deleteCategory} from "../controllers/categoryController.js";

import authMiddleware from "../middleware/authMiddleware.js";
import adminMiddleware from "../middleware/adminMiddleware.js";
import { auditAdminAction } from "../utils/auditLogger.js";

const router = express.Router();

router.post("/", authMiddleware, adminMiddleware, auditAdminAction("category.created", "category"), createCategory);

router.get("/", getCategories);

router.get("/:id", getCategoryById);

router.put("/:id", authMiddleware, adminMiddleware, auditAdminAction("category.updated", "category"), updateCategory);

router.delete("/:id", authMiddleware, adminMiddleware, auditAdminAction("category.deleted", "category"), deleteCategory);

export default router;