import express from "express";
import { receiveMetaEvent } from "../controllers/metaEventsController.js";

const router = express.Router();

// Public endpoint: accepts only a small allowlist of website funnel events.
// The Meta access token remains server-side and is never exposed to the browser.
router.post("/", receiveMetaEvent);

export default router;
