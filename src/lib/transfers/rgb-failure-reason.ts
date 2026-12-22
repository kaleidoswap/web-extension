import { isRgbReceiveKind } from "./rgb-transfer-phase";

export type RgbFailureReason =
  "cancelledByYou" | "sendExpired" | "sendNotDelivered" | "receiveExpired" | "receiveCancelled";

interface FailedTransfer {
  kind?: unknown;
  status?: unknown;
  expiration?: unknown;
  updated_at?: unknown;
  cancelled_by_user?: unknown;
}

/**
 * Why a failed RGB transfer failed, as far as the wallet can tell: rgb-lib
 * records no reason, so it is read from who cancelled it and when it failed
 * relative to the invoice's expiry. Null for a transfer that did not fail.
 */
export function rgbFailureReason(t: FailedTransfer): RgbFailureReason | null {
  if (String(t.status ?? "").toLowerCase() !== "failed") return null;
  const expiration = typeof t.expiration === "number" ? t.expiration : null;
  const failedAt = typeof t.updated_at === "number" ? t.updated_at : null;
  const expired = expiration !== null && failedAt !== null && failedAt >= expiration;
  if (isRgbReceiveKind(t.kind)) return expired ? "receiveExpired" : "receiveCancelled";
  if (t.cancelled_by_user === true) return "cancelledByYou";
  return expired ? "sendExpired" : "sendNotDelivered";
}
