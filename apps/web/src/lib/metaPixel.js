const API = import.meta.env.VITE_API_URL || "https://sattvivanaturals-1.onrender.com/api";

const readCookie = (name) => {
  if (typeof document === "undefined") return "";
  const entry = document.cookie.split("; ").find((part) => part.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : "";
};

const getStoredCustomer = () => {
  try {
    const user = JSON.parse(localStorage.getItem("user") || "null");
    return {
      email: user?.email || "",
      phone: user?.phone || "",
      firstName: user?.name?.split(" ")?.[0] || "",
      lastName: user?.name?.split(" ")?.slice(1).join(" ") || "",
    };
  } catch {
    return {};
  }
};

const createEventId = () =>
  globalThis.crypto?.randomUUID?.() ||
  `sv-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export const trackMetaEvent = (eventName, customData = {}, customer = {}) => {
  if (typeof window === "undefined") return null;

  const eventId = createEventId();
  const eventData = {
    ...customData,
    currency: "INR",
  };

  if (typeof window.fbq === "function") {
    window.fbq("track", eventName, eventData, { eventID: eventId });
  }

  const storedCustomer = getStoredCustomer();
  const userData = {
    ...storedCustomer,
    ...customer,
    fbp: readCookie("_fbp"),
    fbc: readCookie("_fbc"),
  };

  // Server-side delivery is best-effort and must never interrupt shopping.
  fetch(`${API}/meta-events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify({
      eventName,
      eventId,
      eventSourceUrl: window.location.href,
      customData: eventData,
      userData,
    }),
  }).catch((error) => {
    console.warn("Meta Conversions API event could not be queued:", error);
  });

  return eventId;
};
