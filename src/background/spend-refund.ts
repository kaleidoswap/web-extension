import { PolicyError, ProtocolError, type PaymentStatus } from "@/protocols/types/base";
import { canRetryWithoutCheck, classifyTransferError } from "@/lib/transfers/transfer-errors";
import { decodeInvoiceWithFallback } from "@/lib/transfers/invoice-decode";
import { log } from "@/lib/log";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { releaseSpend, type AllowanceWindow } from "./permission-store";
import { DappAuthorityChangedError } from "./dapp-authority";

// Engine codes raised before anything is handed to the network.
const PRE_SEND_PROTOCOL_CODES: ReadonlySet<string> = new Set([
  "INSUFFICIENT_BALANCE",
  "NOT_SUPPORTED",
  "NOT_CONFIGURED",
  "VALIDATION_ERROR",
  "FEE_TOO_HIGH",
]);

/**
 * True only when the error proves the payment was never dispatched. Timeouts,
 * connection drops and unrecognised failures may have left a payment in
 * flight, so they return false.
 */
export function isProvablyNotSent(error: unknown): boolean {
  if (error instanceof DappAuthorityChangedError) return true;
  if (error instanceof PolicyError) return true;
  if (error instanceof ProtocolError && error.code) {
    if (PRE_SEND_PROTOCOL_CODES.has(error.code)) return true;
    if (
      error.protocol === "SPARK" &&
      error.code === "SEND_PAYMENT_ERROR" &&
      error.details instanceof Error &&
      /^maxFeeSats does not cover (?:fee estimate|the quote)(?: \[field: maxFeeSats(?:, [^\r\n\]]*)?\])?$/.test(
        error.details.message,
      )
    )
      return true;
    if (error.code === "CONNECTION_ERROR") return false;
  }
  return canRetryWithoutCheck(classifyTransferError(error));
}

interface ReleaseSpendIfNotSentOptions {
  scope: string;
  assetId: string;
  amount: number;
  window: AllowanceWindow;
  error: unknown;
  /** Optional status lookup; a definitive failed/cancelled status also refunds. */
  lookupPaymentStatus?: () => Promise<Pick<PaymentStatus, "status"> | null | undefined>;
}

/**
 * Return a reserved spending allowance after a failed send, but only when the
 * failure is known to be pre-send. An ambiguous failure keeps the reservation
 * so a dApp cannot retry a possibly-delivered payment on a refunded budget.
 */
export async function releaseSpendIfNotSent({
  scope,
  assetId,
  amount,
  window,
  error,
  lookupPaymentStatus,
}: ReleaseSpendIfNotSentOptions): Promise<boolean> {
  let notSent = isProvablyNotSent(error);
  if (!notSent && lookupPaymentStatus) {
    const status = await lookupPaymentStatus().catch(() => null);
    notSent = status?.status === "failed" || status?.status === "cancelled";
  }
  if (!notSent) {
    log.warn("[Background] keeping spend reservation after an ambiguous payment failure", {
      scope,
      assetId,
      amount,
    });
    return false;
  }
  return releaseSpend(scope, assetId, amount, window);
}

/** Status lookup for a BOLT11 send on the active protocol, keyed by its payment hash. */
export function invoicePaymentStatusLookup(
  decoder: Pick<ProtocolManager, "decodeInvoice" | "getPaymentStatus"> &
    Partial<Pick<ProtocolManager, "getActiveAdapter">> & {
      listLightningSwaps?: () => Promise<
        Array<{
          direction: string;
          status: string;
          invoice?: string;
          fundingTxid?: string;
        }>
      >;
    },
  invoice: string,
  authorizedHash?: string,
): () => Promise<PaymentStatus | null> {
  return async () => {
    const adapter = decoder.getActiveAdapter?.() ?? decoder;
    if (adapter.listLightningSwaps) {
      const swaps = await adapter.listLightningSwaps().catch(() => []);
      const normalized = invoice
        .trim()
        .toLowerCase()
        .replace(/^lightning:/, "");
      const matching = swaps.filter(
        (swap) => swap.direction === "send" && swap.invoice?.trim().toLowerCase() === normalized,
      );
      if (
        matching.length &&
        matching.every((swap) => swap.status === "quoted" && !swap.fundingTxid)
      ) {
        return { status: "cancelled", paymentHash: authorizedHash ?? "" };
      }
    }
    if (authorizedHash) return decoder.getPaymentStatus(authorizedHash);
    const decoded = await decodeInvoiceWithFallback(decoder, invoice);
    const paymentHash = decoded.paymentHash || decoded.payment_hash;
    return paymentHash ? await decoder.getPaymentStatus(paymentHash) : null;
  };
}
