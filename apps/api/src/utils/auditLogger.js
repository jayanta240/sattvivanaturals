import AuditLog from "../models/AuditLog.js";
import User from "../models/User.js";

const safeActor = async (req) => {
  const userId = req.user?.userId || req.user?._id || null;
  if (!userId) return { actorId: null, actorRole: "anonymous" };

  try {
    const user = await User.findById(userId).select("name email role").lean();
    return {
      actorId: String(userId),
      actorName: user?.name || "",
      actorEmail: user?.email || "",
      actorRole: user?.role || req.user?.role || "user",
    };
  } catch {
    return { actorId: String(userId), actorRole: req.user?.role || "user" };
  }
};

export const recordAuditEvent = async (event = {}) => {
  const entry = {
    action: event.action || "unknown",
    category: event.category || "system",
    status: event.status === "failure" ? "failure" : "success",
    actorId: event.actorId || null,
    actorName: event.actorName || "",
    actorEmail: event.actorEmail || "",
    actorRole: event.actorRole || "anonymous",
    targetId: event.targetId || "",
    method: event.method || "",
    path: event.path || "",
    statusCode: Number(event.statusCode || 0),
    ipAddress: event.ipAddress || "",
    userAgent: event.userAgent || "",
    details: event.details || {},
  };

  // Render stdout is immediately useful; MongoDB keeps a durable audit trail.
  console.info("[AUDIT]", JSON.stringify({ ...entry, timestamp: new Date().toISOString() }));
  try {
    await AuditLog.create(entry);
  } catch (error) {
    // Audit storage must never break the customer's request or business operation.
    console.error("[AUDIT_STORAGE_FAILED]", error.message);
  }
};

export const auditAdminAction = (action, category = "admin") => (req, res, next) => {
  res.on("finish", () => {
    void (async () => {
      const actor = await safeActor(req);
      await recordAuditEvent({
        action,
        category,
        status: res.statusCode < 400 ? "success" : "failure",
        ...actor,
        targetId: req.params?.id || "",
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        ipAddress: req.ip || req.socket?.remoteAddress || "",
        userAgent: String(req.get("user-agent") || "").slice(0, 300),
        details: {
          changedFields: Object.keys(req.body || {}).filter((key) =>
            !["password", "otp", "token", "accessToken", "secret"].includes(key)
          ).slice(0, 30),
        },
      });
    })().catch((error) => console.error("[AUDIT_FAILED]", error.message));
  });
  next();
};
