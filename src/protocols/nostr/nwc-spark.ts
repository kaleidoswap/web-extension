import { log } from "@/lib/log";
import { sparkClientManager } from "@/protocols/spark/client-manager";

// Spark SSP lookups behind NWC lookup_invoice / pay_invoice / list_transactions.
// The SparkAdapter keys invoice status by an in-memory map and reports the
// send request id as the payment hash, so the NWC service reads the SSP
// requests itself.

const SEND_REQUEST_PREFIX = "SparkLightningSendRequest:";
const USER_REQUEST_PAGE_SIZE = 50;

const RECEIVE_SETTLED = new Set([
  "LIGHTNING_PAYMENT_RECEIVED",
  "TRANSFER_COMPLETED",
  "PAYMENT_PREIMAGE_RECOVERED",
]);
const RECEIVE_FAILED = new Set([
  "TRANSFER_FAILED",
  "TRANSFER_CREATION_FAILED",
  "REFUND_SIGNING_COMMITMENTS_QUERYING_FAILED",
  "REFUND_SIGNING_FAILED",
  "PAYMENT_PREIMAGE_RECOVERING_FAILED",
]);
const SEND_SETTLED = new Set([
  "LIGHTNING_PAYMENT_SUCCEEDED",
  "PREIMAGE_PROVIDED",
  "TRANSFER_COMPLETED",
]);
const SEND_FAILED = new Set([
  "USER_TRANSFER_VALIDATION_FAILED",
  "LIGHTNING_PAYMENT_FAILED",
  "PREIMAGE_PROVIDING_FAILED",
  "TRANSFER_FAILED",
  "PENDING_USER_SWAP_RETURN",
  "USER_SWAP_RETURNED",
  "USER_SWAP_RETURN_FAILED",
]);

export type SparkRequestState = "pending" | "settled" | "failed";

export interface SparkLightningRequest {
  kind: "send" | "receive";
  requestId: string;
  invoice: string;
  /** Only receive requests carry it; derive a send's hash from its invoice. */
  paymentHash?: string;
  state: SparkRequestState;
  preimage?: string;
  feeMsat: number;
  feeKnown?: boolean;
  transferId?: string;
  createdAt?: number;
  updatedAt?: number;
}

interface CurrencyAmount {
  originalValue?: number;
  originalUnit?: string;
}

interface SparkWalletLike {
  getLightningSendRequest?: (id: string) => Promise<Record<string, unknown> | null>;
  getLightningReceiveRequest?: (id: string) => Promise<Record<string, unknown> | null>;
  getUserRequests?: (params: { first?: number; after?: string; types?: string[] }) => Promise<{
    entities?: Array<Record<string, unknown>>;
    pageInfo?: { hasNextPage?: boolean; endCursor?: string };
  } | null>;
}

export function isSparkLightningSendRequestId(id: string | undefined): boolean {
  return !!id && id.startsWith(SEND_REQUEST_PREFIX);
}

function sparkWallet(): SparkWalletLike | null {
  try {
    return (sparkClientManager.getWallet() as SparkWalletLike | null) ?? null;
  } catch {
    return null;
  }
}

export function currencyAmountToMsat(amount: unknown): number {
  const value = Number((amount as CurrencyAmount | undefined)?.originalValue ?? 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  switch ((amount as CurrencyAmount).originalUnit) {
    case "MILLISATOSHI":
      return Math.round(value);
    case "BITCOIN":
      return Math.round(value * 1e11);
    default:
      return Math.round(value * 1000);
  }
}

function toUnixSeconds(value: unknown): number | undefined {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function transferIdOf(request: Record<string, unknown>): string | undefined {
  return stringOrUndefined((request.transfer as { sparkId?: unknown } | undefined)?.sparkId);
}

export function mapSparkReceiveRequest(request: Record<string, unknown>): SparkLightningRequest {
  const status = String(request.status ?? "");
  const invoice = (request.invoice ?? {}) as Record<string, unknown>;
  return {
    kind: "receive",
    requestId: String(request.id ?? ""),
    invoice: String(invoice.encodedInvoice ?? ""),
    paymentHash: stringOrUndefined(invoice.paymentHash),
    state: RECEIVE_SETTLED.has(status)
      ? "settled"
      : RECEIVE_FAILED.has(status)
        ? "failed"
        : "pending",
    preimage: stringOrUndefined(request.paymentPreimage),
    feeMsat: 0,
    transferId: transferIdOf(request),
    createdAt: toUnixSeconds(request.createdAt),
    updatedAt: toUnixSeconds(request.updatedAt),
  };
}

export function mapSparkSendRequest(request: Record<string, unknown>): SparkLightningRequest {
  const status = String(request.status ?? "");
  const preimage = stringOrUndefined(request.paymentPreimage);
  const fee = (request.fee as CurrencyAmount | undefined)?.originalValue;
  return {
    kind: "send",
    requestId: String(request.id ?? ""),
    invoice: String(request.encodedInvoice ?? ""),
    state:
      preimage || SEND_SETTLED.has(status)
        ? "settled"
        : SEND_FAILED.has(status)
          ? "failed"
          : "pending",
    preimage,
    feeMsat: currencyAmountToMsat(request.fee),
    feeKnown: typeof fee === "number" && Number.isFinite(fee) && fee >= 0,
    transferId: transferIdOf(request),
    createdAt: toUnixSeconds(request.createdAt),
    updatedAt: toUnixSeconds(request.updatedAt),
  };
}

/** The SSP send request behind a SparkAdapter payment id, for its fee and transfer id. */
export async function getSparkLightningSend(
  requestId: string,
): Promise<SparkLightningRequest | null> {
  const wallet = sparkWallet();
  if (!wallet?.getLightningSendRequest) return null;
  try {
    const id = requestId.startsWith(SEND_REQUEST_PREFIX)
      ? requestId.slice(SEND_REQUEST_PREFIX.length)
      : requestId;
    const request = await wallet.getLightningSendRequest(id);
    return request ? mapSparkSendRequest(request) : null;
  } catch (err) {
    log.warn("[NWC] Spark send request lookup failed:", err);
    return null;
  }
}

/** Newest-first Spark lightning requests (one page per kind requested). */
export async function listSparkLightningRequests(
  types: Array<"LIGHTNING_SEND" | "LIGHTNING_RECEIVE"> = ["LIGHTNING_SEND", "LIGHTNING_RECEIVE"],
  maxPages = 1000,
): Promise<SparkLightningRequest[]> {
  const wallet = sparkWallet();
  if (!wallet?.getUserRequests) throw new Error("Spark request history unavailable");
  const out: SparkLightningRequest[] = [];
  let after: string | undefined;
  const cursors = new Set<string>();
  for (let page = 0; page < maxPages; page++) {
    let conn: Awaited<ReturnType<NonNullable<SparkWalletLike["getUserRequests"]>>>;
    try {
      conn = await wallet.getUserRequests({
        first: USER_REQUEST_PAGE_SIZE,
        ...(after ? { after } : {}),
        types,
      });
    } catch (err) {
      log.warn("[NWC] Spark user request listing failed:", err);
      throw err;
    }
    if (!conn) throw new Error("Spark returned no request history");
    for (const entity of conn?.entities ?? []) {
      if (entity.typename === "LightningReceiveRequest") out.push(mapSparkReceiveRequest(entity));
      else if (entity.typename === "LightningSendRequest") out.push(mapSparkSendRequest(entity));
    }
    if (!conn.pageInfo?.hasNextPage) return out;
    const cursor = conn.pageInfo.endCursor;
    if (!cursor || cursors.has(cursor)) throw new Error("Spark request pagination did not advance");
    cursors.add(cursor);
    after = cursor;
  }
  throw new Error("Spark history exceeds safe pagination limit; refusing partial results");
}

/**
 * Current state of a Spark receive invoice. With a stored request id this is
 * one lookup; otherwise the request is found by invoice in the user requests.
 */
export async function getSparkLightningReceive(args: {
  invoice: string;
  requestId?: string;
}): Promise<SparkLightningRequest | null> {
  const wallet = sparkWallet();
  if (!wallet) return null;
  if (args.requestId && wallet.getLightningReceiveRequest) {
    try {
      const request = await wallet.getLightningReceiveRequest(args.requestId);
      if (request) return mapSparkReceiveRequest(request);
    } catch (err) {
      log.warn("[NWC] Spark receive request lookup failed:", err);
    }
  }
  const target = args.invoice.trim().toLowerCase();
  if (!target) return null;
  const receives = await listSparkLightningRequests(["LIGHTNING_RECEIVE"]);
  return receives.find((request) => request.invoice.toLowerCase() === target) ?? null;
}
