import axios from "axios";
import crypto from "crypto";

const normalize = (value) => String(value || "").trim().toLowerCase();
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");

const hashPhone = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return undefined;
  // Meta expects country code; Sattviva customers are primarily in India.
  const normalized = digits.length === 10 ? `91${digits}` : digits;
  return hash(normalized);
};

export const sendMetaConversionEvent = async ({
  eventName,
  eventId,
  eventSourceUrl,
  customData = {},
  userData = {},
  clientIp,
  clientUserAgent,
}) => {
  const pixelId = process.env.META_PIXEL_ID || "1811302609861667";
  const accessToken = process.env.META_CAPI_ACCESS_TOKEN;
  if (!accessToken) {
    return { skipped: true, reason: "META_CAPI_ACCESS_TOKEN is not configured" };
  }

  const graphVersion = process.env.META_GRAPH_API_VERSION || "v23.0";
  const normalizedEmail = normalize(userData.email);
  const normalizedName = normalize(userData.firstName);
  const normalizedLastName = normalize(userData.lastName);

  const metaUserData = {
    ...(normalizedEmail ? { em: [hash(normalizedEmail)] } : {}),
    ...(userData.phone ? { ph: [hashPhone(userData.phone)] } : {}),
    ...(normalizedName ? { fn: [hash(normalizedName)] } : {}),
    ...(normalizedLastName ? { ln: [hash(normalizedLastName)] } : {}),
    ...(clientIp ? { client_ip_address: clientIp } : {}),
    ...(clientUserAgent ? { client_user_agent: clientUserAgent } : {}),
    ...(userData.fbp ? { fbp: String(userData.fbp).slice(0, 200) } : {}),
    ...(userData.fbc ? { fbc: String(userData.fbc).slice(0, 200) } : {}),
  };

  const payload = {
    data: [{
      event_name: eventName,
      event_time: Math.floor(Date.now() / 1000),
      event_id: eventId,
      action_source: "website",
      event_source_url: eventSourceUrl,
      user_data: metaUserData,
      custom_data: customData,
    }],
  };

  const response = await axios.post(
    `https://graph.facebook.com/${graphVersion}/${pixelId}/events`,
    payload,
    { params: { access_token: accessToken }, timeout: 10000 }
  );

  return response.data;
};
