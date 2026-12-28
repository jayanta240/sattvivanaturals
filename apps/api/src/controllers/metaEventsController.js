import { sendMetaConversionEvent } from "../utils/metaConversionsApi.js";

const ALLOWED_EVENTS = new Set([
  "ViewContent",
  "AddToCart",
  "InitiateCheckout",
  "Purchase",
]);

export const receiveMetaEvent = async (req, res) => {
  try {
    const {
      eventName,
      eventId,
      eventSourceUrl,
      customData = {},
      userData = {},
    } = req.body || {};

    if (!ALLOWED_EVENTS.has(eventName)) {
      return res.status(400).json({ success: false, message: "Unsupported Meta event" });
    }
    if (!eventId || typeof eventId !== "string" || eventId.length > 128) {
      return res.status(400).json({ success: false, message: "A valid event ID is required" });
    }

    const safeCustomData = {
      ...(Array.isArray(customData.content_ids) ? { content_ids: customData.content_ids.slice(0, 50).map(String) } : {}),
      ...(customData.content_type === "product" ? { content_type: "product" } : {}),
      ...(Number.isFinite(Number(customData.value)) ? { value: Number(customData.value) } : {}),
      ...(customData.currency === "INR" ? { currency: "INR" } : {}),
      ...(Number.isFinite(Number(customData.num_items)) ? { num_items: Number(customData.num_items) } : {}),
    };

    const result = await sendMetaConversionEvent({
      eventName,
      eventId,
      eventSourceUrl: typeof eventSourceUrl === "string" ? eventSourceUrl.slice(0, 1000) : "https://sattvivanaturals.com/",
      customData: safeCustomData,
      userData: {
        email: typeof userData.email === "string" ? userData.email.slice(0, 254) : "",
        phone: typeof userData.phone === "string" ? userData.phone.slice(0, 32) : "",
        firstName: typeof userData.firstName === "string" ? userData.firstName.slice(0, 80) : "",
        lastName: typeof userData.lastName === "string" ? userData.lastName.slice(0, 80) : "",
        fbp: typeof userData.fbp === "string" ? userData.fbp : "",
        fbc: typeof userData.fbc === "string" ? userData.fbc : "",
      },
      clientIp: req.ip,
      clientUserAgent: req.get("user-agent"),
    });

    if (result.skipped) {
      return res.status(202).json({ success: true, sent: false, reason: result.reason });
    }

    return res.status(200).json({ success: true, sent: true });
  } catch (error) {
    console.error("META CONVERSIONS API ERROR:", error.response?.data || error.message);
    return res.status(502).json({ success: false, message: "Meta event delivery failed" });
  }
};
