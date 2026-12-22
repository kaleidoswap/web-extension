/**
 * Shared rules for Lightning payments a site or an NWC client asks for:
 * which invoices the Bitcoin path may pay, how a spending budget covers the
 * routing fee, and when a payment counts as settled.
 */
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { DecodedInvoice, PaymentResult, PaymentStatus } from "@/protocols/types/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { log } from "@/lib/log";
import { getSparkLightningSend, isSparkLightningSendRequestId } from "@/protocols/nostr/nwc-spark";
import { reportedNwcFeeMsat } from "@/protocols/nostr/nwc-history";
import {
  adjustSpend,
  BTC_ALLOWANCE_ASSET,
  checkAllowance,
  releaseSpend,
  reserveSpend,
  type SpendReservation,
} from "./permission-store";
import { ProviderRequestError } from "./provider-errors";
import { invoicePaymentStatusLookup, releaseSpendIfNotSent } from "./spend-refund";

/** Routing-fee cap reserved on top of the principal for a payment without a prompt. */
export const MAX_AUTOMATIC_PAYMENT_FEE_SATS = 1_000;

/** How long a site request waits for a pending payment to settle. */
export const PAYMENT_SETTLEMENT_TIMEOUT_MS = 60_000;
const PAYMENT_SETTLEMENT_POLL_MS = 2_000;

// ---------------------------------------------------------------------------
// Invoices that carry an RGB asset
// ---------------------------------------------------------------------------

/** The RGB asset an invoice carries, as the decode reports it (`true` when only an amount is set). */
export function invoiceRgbAsset(
  details: Partial<DecodedInvoice> & Record<string, unknown>,
): string | true | undefined {
  for (const key of ["asset_id", "assetId"] as const) {
    const value = details[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  // `asset` is also used for descriptive BTC asset objects; only an RGB id counts.
  if (typeof details.asset === "string" && /^rgb:/i.test(details.asset.trim())) {
    return details.asset.trim();
  }
  for (const key of ["asset_amount", "assetAmount"] as const) {
    const value = Number(details[key]);
    if (details[key] != null && Number.isFinite(value) && value > 0) return true;
  }
  return undefined;
}

export const RGB_ASSET_INVOICE_MESSAGE =
  "This invoice carries an RGB asset, which a Bitcoin payment cannot settle. Pay it with window.rgb.payLnInvoice(), which shows the asset and amount for approval.";

/** Refuse, on a Bitcoin payment path, an invoice whose decode names an RGB asset. */
export function assertBitcoinOnlyInvoice(details: Partial<DecodedInvoice>): void {
  if (invoiceRgbAsset(details as Partial<DecodedInvoice> & Record<string, unknown>)) {
    throw new ProviderRequestError(RGB_ASSET_INVOICE_MESSAGE, "METHOD_NOT_SUPPORTED");
  }
}

// ---------------------------------------------------------------------------
// Routing fees within spending budgets
// ---------------------------------------------------------------------------

/**
 * The fee cap a payment can be held to, or undefined when the paying account
 * cannot enforce one. Only the Lightning path on the native Spark adapter
 * honours `maxFeeSats`; keysend, Bark and other adapters do not.
 */
export function lightningFeeCapSats(args: {
  protocol: string | null | undefined;
  invoice?: string;
  keysend?: boolean;
}): number | undefined {
  if (args.keysend || args.protocol !== "SPARK") return undefined;
  return /^ln(?:bcrt|tbs?|bc|sb)/i.test(args.invoice?.trim() ?? "")
    ? MAX_AUTOMATIC_PAYMENT_FEE_SATS
    : undefined;
}

/**
 * Reserve the principal plus the fee cap against the BTC budget. Without an
 * enforceable cap nothing is reserved, so the caller asks for confirmation
 * even when a budget exists; the budget's remainder is still returned for
 * the prompt.
 */
export async function reserveLightningSpend(
  scope: string,
  amountSats: number,
  feeCapSats: number | undefined,
): Promise<SpendReservation> {
  if (feeCapSats !== undefined) {
    return await reserveSpend(scope, BTC_ALLOWANCE_ASSET, amountSats, feeCapSats);
  }
  return {
    reserved: false,
    ...(await checkAllowance(scope, BTC_ALLOWANCE_ASSET, Infinity)),
  };
}

/** Settle a reserved fee cap to the fee the payment actually paid. */
export async function settleReservedFee(
  scope: string,
  reservation: SpendReservation,
  feePaidMsat: number | undefined,
): Promise<void> {
  if (!reservation.reserved || reservation.feeCapSats === undefined || feePaidMsat === undefined) {
    return;
  }
  const change = Math.ceil(feePaidMsat / 1000) - reservation.feeCapSats;
  if (change > 0) log.warn("[Background] Settled fee exceeded the reserved fee", { change });
  await adjustSpend(scope, BTC_ALLOWANCE_ASSET, change, reservation).catch((err) =>
    log.warn("[Background] Could not reconcile the fee allowance:", err),
  );
}

// ---------------------------------------------------------------------------
// Final payment status
// ---------------------------------------------------------------------------

type SettlementManager = Pick<ProtocolManager, "decodeInvoice" | "getPaymentStatus"> &
  Partial<Pick<ProtocolManager, "getActiveAdapter">>;

export interface SettlementOptions {
  timeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export type PaymentSettlement =
  | { outcome: "settled"; preimage: string; feePaidMsat?: number }
  | { outcome: "failed"; reason?: string }
  | { outcome: "pending" }
  /** Settled per the wallet, which could not produce the preimage. */
  | { outcome: "unproven" };

const FAILED_STATUSES = new Set(["failed", "cancelled"]);

function preimageOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const HEX64 = /^[0-9a-f]{64}$/i;

/**
 * Whether `preimage` proves payment of `paymentHash`. Without a known hash
 * there is nothing to check it against, so the wallet's word stands.
 */
function provesPayment(preimage: string, paymentHash: string | undefined): boolean {
  if (!paymentHash) return true;
  return HEX64.test(preimage) && bytesToHex(sha256(hexToBytes(preimage))) === paymentHash;
}

/** Spark reports a Lightning send by its SSP request id, which the SSP answers for directly. */
function sparkSendStatusLookup(requestId: string): () => Promise<PaymentStatus | null> {
  return async () => {
    const send = await getSparkLightningSend(requestId);
    if (!send) return null;
    return {
      paymentHash: requestId,
      status:
        send.state === "settled" ? "confirmed" : send.state === "failed" ? "failed" : "pending",
    };
  };
}

/** Find a sent payment's preimage in the active adapter's payment history. */
async function recoverPreimage(
  manager: SettlementManager,
  paymentId: string | undefined,
  hashes: Array<string | undefined>,
): Promise<{ preimage?: string; feePaidMsat?: number }> {
  if (paymentId && isSparkLightningSendRequestId(paymentId)) {
    const send = await getSparkLightningSend(paymentId);
    return {
      preimage: send?.state === "settled" ? preimageOf(send.preimage) : undefined,
      feePaidMsat: send?.feeKnown ? send.feeMsat : undefined,
    };
  }
  const wanted = new Set(hashes.filter((hash): hash is string => Boolean(hash)));
  const adapter = manager.getActiveAdapter?.();
  if (!wanted.size || typeof adapter?.listPayments !== "function") return {};
  try {
    const listed = (await adapter.listPayments()) as unknown;
    const payments = Array.isArray(listed)
      ? listed
      : ((listed as { payments?: unknown } | null)?.payments ?? []);
    if (!Array.isArray(payments)) return {};
    for (const payment of payments as Array<Record<string, unknown>>) {
      const hash = payment?.payment_hash ?? payment?.paymentHash;
      if (typeof hash !== "string" || !wanted.has(hash) || payment.inbound === true) continue;
      const preimage = preimageOf(payment.preimage ?? payment.payment_preimage);
      if (preimage) return { preimage };
    }
  } catch (err) {
    log.warn("[Background] Could not read the payment history for a preimage:", err);
  }
  return {};
}

/**
 * Wait, for a bounded time, until a payment the wallet returned is settled or
 * failed. A payment settles only with a preimage; one the wallet reports as
 * pending past the deadline stays pending.
 */
export async function awaitPaymentSettlement(
  manager: SettlementManager,
  payment: Pick<PaymentResult, "paymentHash" | "preimage" | "status" | "fee" | "feeKnown">,
  context: { invoice?: string; invoicePaymentHash?: string },
  options: SettlementOptions = {},
): Promise<PaymentSettlement> {
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? PAYMENT_SETTLEMENT_TIMEOUT_MS;
  const pollMs = options.pollMs ?? PAYMENT_SETTLEMENT_POLL_MS;

  const status = payment.status as string | undefined;
  if (status && FAILED_STATUSES.has(status)) return { outcome: "failed" };
  const expectedHash = [context.invoicePaymentHash, payment.paymentHash]
    .find((hash): hash is string => !!hash && HEX64.test(hash))
    ?.toLowerCase();
  const proven = (value: string | undefined): string | undefined => {
    if (!value || provesPayment(value, expectedHash)) return value;
    log.warn("[Background] Ignoring a preimage that does not match the payment hash");
    return undefined;
  };
  let preimage = proven(preimageOf(payment.preimage));
  let feePaidMsat = reportedNwcFeeMsat(payment);
  if (preimage && status !== "pending" && status !== "unknown") {
    return { outcome: "settled", preimage, feePaidMsat };
  }

  const paymentId = payment.paymentHash || context.invoicePaymentHash || undefined;
  if (status !== "confirmed") {
    const lookup: (() => Promise<PaymentStatus | null>) | undefined =
      paymentId && isSparkLightningSendRequestId(paymentId)
        ? sparkSendStatusLookup(paymentId)
        : context.invoice
          ? invoicePaymentStatusLookup(manager, context.invoice, paymentId)
          : paymentId
            ? () => manager.getPaymentStatus(paymentId)
            : undefined;
    if (!lookup) return { outcome: "pending" };
    const deadline = now() + timeoutMs;
    for (;;) {
      const current = await lookup().catch((err) => {
        log.warn("[Background] Payment status lookup failed:", err);
        return null;
      });
      if (current && FAILED_STATUSES.has(current.status)) {
        return { outcome: "failed", reason: current.error };
      }
      if (current?.status === "confirmed") {
        if (feePaidMsat === undefined && typeof current.fee === "number" && current.fee > 0) {
          feePaidMsat = Math.ceil(current.fee * 1000);
        }
        break;
      }
      // "unknown" means the lookup itself cannot answer; polling will not change that.
      if (current?.status === "unknown" || now() >= deadline) return { outcome: "pending" };
      await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
    }
  }

  if (!preimage) {
    const recovered = await recoverPreimage(manager, paymentId, [
      payment.paymentHash,
      context.invoicePaymentHash,
    ]);
    preimage = proven(recovered.preimage);
    feePaidMsat = recovered.feePaidMsat ?? feePaidMsat;
  }
  return preimage ? { outcome: "settled", preimage, feePaidMsat } : { outcome: "unproven" };
}

export const PAYMENT_PENDING_MESSAGE =
  "The payment was sent but has not settled yet. Check the wallet's activity before paying again.";
export const PAYMENT_UNPROVEN_MESSAGE =
  "The wallet reports the payment as settled but did not return its preimage. Check the wallet's activity before paying again.";

/**
 * Send a site-initiated Lightning payment and return it only once settled,
 * with its preimage. A failure before or right after sending returns the
 * reservation to the budget; a payment still pending keeps it.
 */
export async function executeSiteLightningPayment(args: {
  manager: SettlementManager;
  scope: string;
  reservation: SpendReservation;
  /** Principal reserved, in whole sats; the fee cap is added from the reservation. */
  amountSats: number;
  invoice?: string;
  invoicePaymentHash?: string;
  send: () => Promise<PaymentResult>;
  settlement?: SettlementOptions;
}): Promise<PaymentResult & { preimage: string }> {
  const { manager, scope, reservation, invoice } = args;
  const reservedSats = args.amountSats + (reservation.feeCapSats ?? 0);
  let payment: PaymentResult;
  try {
    payment = await args.send();
  } catch (err) {
    if (reservation.reserved) {
      await releaseSpendIfNotSent({
        window: reservation,
        scope,
        assetId: BTC_ALLOWANCE_ASSET,
        amount: reservedSats,
        error: err,
        lookupPaymentStatus: invoice ? invoicePaymentStatusLookup(manager, invoice) : undefined,
      });
    }
    throw err;
  }

  const settlement = await awaitPaymentSettlement(
    manager,
    payment,
    { invoice, invoicePaymentHash: args.invoicePaymentHash },
    args.settlement,
  );
  switch (settlement.outcome) {
    case "failed":
      if (reservation.reserved) {
        await releaseSpend(scope, BTC_ALLOWANCE_ASSET, reservedSats, reservation);
      }
      throw new Error(
        settlement.reason
          ? `Lightning payment failed: ${settlement.reason}`
          : "Lightning payment failed",
      );
    case "pending":
      throw new Error(PAYMENT_PENDING_MESSAGE);
    case "unproven":
      throw new Error(PAYMENT_UNPROVEN_MESSAGE);
    case "settled":
      await settleReservedFee(scope, reservation, settlement.feePaidMsat);
      return {
        ...payment,
        preimage: settlement.preimage,
        status: "confirmed",
        ...(settlement.feePaidMsat === undefined ? {} : { fee: settlement.feePaidMsat / 1000 }),
      };
  }
}
