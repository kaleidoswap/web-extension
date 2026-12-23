import { formatRawAmount } from "@/lib/assets/amounts";

/** Public, clone-safe receive history. Never contains blinding secrets. */
export type RgbRequestStatus =
  "waiting" | "incoming" | "received" | "expired" | "cancelled" | "failed" | "unknown";
/** One transfer received against an RGB invoice (multi-use invoices carry several). */
export interface RgbReceivePayment {
  batchTransferIdx?: number;
  status: RgbRequestStatus;
  receivedAmount?: string | null;
  txid?: string;
  createdAt: number;
}

export interface RgbReceiveRequest {
  recipientId: string;
  invoice: string | null;
  assetId: string | null;
  /** Amount requested in the invoice, not proof of receipt. */
  amount: number | null;
  receivedAmount?: string | null;
  confirmations?: number | null;
  icon?: string;
  /** "bridge": a BFA mint paid it and waits for its lock on the bridge's EVM chain. */
  receivePhase?: "broadcast" | "confirmations" | "bridge" | null;
  ticker?: string;
  precision?: number;
  witness: boolean;
  createdAt: number;
  expiresAt: number | null;
  minConfirmations: number;
  status: RgbRequestStatus;
  archived: boolean;
  batchTransferIdx?: number;
  receiveOutpoint?: string;
  txid?: string;
  /** Total transfers this invoice can accept (rgb-lib quota, default 1). */
  quota?: number;
  /** Individual payments matched to this invoice's recipientId. */
  payments?: RgbReceivePayment[];
  /** The website that asked for this invoice through window.rgb, if any. */
  origin?: string;
  /** Why the last refresh could not advance this request's transfer. Never stored. */
  refreshError?: string;
}
/** Keep the exact decimal representation when reopening a fixed invoice. */
export function rgbRequestAmountInput({
  amount,
  precision,
}: Pick<RgbReceiveRequest, "amount" | "precision">): string {
  return amount === null || precision === undefined ? "" : formatRawAmount(amount, precision);
}

export interface RgbRequestsView {
  scope: string;
  network: string;
  requests: RgbReceiveRequest[];
  lastSyncedAt: number | null;
  /** Transfers the last refresh could not advance, rgb-lib's reason included. Never stored. */
  refreshFailures?: string[];
}
export function rgbEnum(value: unknown): string {
  return typeof value === "string"
    ? value
    : value && typeof value === "object"
      ? (Object.keys(value)[0] ?? "")
      : "";
}
export function requestStatus(
  status: unknown,
  expiresAt: number | null,
  now = Date.now() / 1000,
): RgbRequestStatus {
  switch (rgbEnum(status).toLowerCase()) {
    case "waitingcounterparty":
      return expiresAt !== null && expiresAt <= now ? "expired" : "waiting";
    case "waitingconfirmations":
    case "waitingbroadcast":
      return "incoming";
    case "settled":
      return "received";
    case "failed":
      return "failed";
    default:
      return "unknown";
  }
}
export function isTerminalRgbRequest(status: RgbRequestStatus): boolean {
  return status === "received" || status === "cancelled" || status === "failed";
}
export function canShareRgbRequest(request: RgbReceiveRequest, now = Date.now() / 1000): boolean {
  if (!request.invoice) return false;
  if (request.expiresAt !== null && request.expiresAt <= now) return false;
  const quota = request.quota ?? 1;
  if (quota > 1) {
    const used = (request.payments ?? []).filter(
      (p) => p.status === "incoming" || p.status === "received",
    ).length;
    return request.status !== "cancelled" && request.status !== "failed" && used < quota;
  }
  return request.status === "waiting";
}

/** True when rgb-lib reports a proxy/consignment operation expired before acceptance. */
export function isOperationExpiredError(message?: string | null): boolean {
  return Boolean(message && /operation\s*expired/i.test(message));
}

/** One-tap receive selector: picks the newest open any-asset request without a refresh error. */
export function pickAutoStartRgbRequest(
  requests: RgbReceiveRequest[],
): RgbReceiveRequest | undefined {
  return requests
    .filter((r) => !r.assetId && r.status === "waiting" && !r.refreshError)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
}
