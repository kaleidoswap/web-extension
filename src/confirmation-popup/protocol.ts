export type ProtocolTone = "primary" | "info" | "warning";

export interface ProtocolBadge {
  label: string;
  tone: ProtocolTone;
}

/**
 * The provider whose call opened a CONNECT_WEBAPP prompt. The background sets
 * it from the request type it received, never from page-supplied params.
 */
export type ConnectProvider = "nostr" | "webln" | "webbtc" | "webrgb";

const NOSTR: ProtocolBadge = { label: "Nostr", tone: "primary" };
const WEBLN: ProtocolBadge = { label: "WebLN", tone: "warning" };
const WEBBTC: ProtocolBadge = { label: "WebBTC", tone: "warning" };
const WEBRGB: ProtocolBadge = { label: "WebRGB", tone: "info" };

const CONNECT_BADGES: Record<ConnectProvider, ProtocolBadge> = {
  nostr: NOSTR,
  webln: WEBLN,
  webbtc: WEBBTC,
  webrgb: WEBRGB,
};

// Lightning requests whose type carries no WEBLN_ prefix.
const WEBLN_TYPES = new Set([
  "REQUEST_PAYMENT",
  "SIGN_MESSAGE",
  "PAYMENT_REQUEST",
  "INVOICE_REQUEST",
  "BALANCE_REQUEST",
]);

// Protocol badge, derived from request type. Only `RGB_LN_*` requests ride
// Lightning; every other RGB request (including dApp asset sends) is on-chain.
// A request that belongs to no provider (an unlock, an unknown type) gets no
// badge rather than a guessed one.
export function getProtocol(
  type: string,
  params: { provider?: string; nostr?: boolean } = {},
): ProtocolBadge | null {
  if (type === "CONNECT_WEBAPP") {
    const { provider } = params;
    if (provider && Object.hasOwn(CONNECT_BADGES, provider)) {
      return CONNECT_BADGES[provider as ConnectProvider];
    }
    // A prompt persisted before `provider` existed: only the Nostr one is marked.
    return params.nostr ? NOSTR : null;
  }
  if (type.startsWith("NOSTR_")) return NOSTR;
  if (type.startsWith("RGB_LN_")) return { label: "WebRGB-LN", tone: "info" };
  if (type.includes("RGB") || type === "ASSET_SEND_REQUEST") return WEBRGB;
  if (type.startsWith("WEBBTC_") || type.startsWith("BITCOINWALLET_")) return WEBBTC;
  if (type.startsWith("WEBLN_") || type.startsWith("LNURL_") || WEBLN_TYPES.has(type)) {
    return WEBLN;
  }
  return null;
}
