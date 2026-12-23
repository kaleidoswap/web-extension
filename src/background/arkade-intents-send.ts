/**
 * Arkade Intents — the `arkade:BTC -> lightning:BTC` pay flow, background side.
 *
 * Two steps, deliberately split: quoting moves nothing and can be repeated,
 * funding is irreversible and is what accepts the quote (this wire has no
 * accept message). The popup drives both, and the review screen it shows
 * between them is the user's confirmation — the confirmation *popup* is for
 * dApp-originated requests, not for a flow the user is already standing in.
 *
 * The address and amount to fund never leave this module. A quote hands the
 * popup only display data plus an `rfqId`; funding takes the id and reads the
 * derived lockup back out of the pending map. A popup that lies about the
 * address therefore cannot redirect the lockup, and a quote whose entry has
 * been evicted fails closed with "request a new quote" rather than funding
 * something unverified.
 */

import { decodeInvoice } from "@getalby/lightning-tools";
import { arkadeClientManager } from "@kaleidoswap/wallet-engine/adapters/arkade";
import { requireArkadeIntentsVenue, type IntentsWallet } from "./arkade-intents-session";
import {
  clearArkadeIntentsFundingAttempted,
  markArkadeIntentsFundingAttempted,
} from "./arkade-intents-swaps";
import { log } from "@/lib/log";
import { prepareWithSolvers, type QuotingSolver } from "@/background/arkade-intents";

/** What the popup is allowed to know about a quote. */
export interface ArkadeIntentsSendQuote extends QuotingSolver {
  rfqId: string;
  /** What leaves the Arkade balance — the quote's `from_amount`. */
  fundAmountSats: number;
  /** What the invoice receives — the quote's `to_amount`. */
  invoiceAmountSats: number;
  /** The spread. This wire carries no separate fee field. */
  feeSats: number;
  /** Deadline for funding, unix seconds. Funding later is refused. */
  validUntil: number;
  /** When the refund path opens if the solver never pays, unix seconds. */
  refundLocktime?: number;
  solverPubkey: string;
}

interface PendingFunding {
  address: string;
  fundAmountSats: number;
  invoiceAmountSats: number;
  validUntil: number;
}

/**
 * Quotes awaiting funding, keyed by `rfqId`. In-memory on purpose: a service
 * worker eviction loses at most an unfunded quote, which costs a re-request,
 * whereas persisting the funding target would widen what a storage-read
 * compromise could rewrite.
 */
let quotesByWallet = new WeakMap<IntentsWallet, Map<string, PendingFunding>>();

function pruneExpired(pendingFunding: Map<string, PendingFunding>, now: number): void {
  for (const [rfqId, pending] of pendingFunding) {
    if (pending.validUntil <= now) pendingFunding.delete(rfqId);
  }
}

/**
 * Quote a Lightning payment out of the Arkade balance. The venue derives the
 * lockup locally and persists its recovery record before returning, so a
 * quote is already resumable even though nothing is funded yet.
 */
export async function quoteArkadeIntentsSend(rawInvoice: string): Promise<ArkadeIntentsSendQuote> {
  const invoice = rawInvoice.trim();
  const decoded = decodeInvoice(invoice);
  if (!decoded) throw new Error("That does not look like a Lightning invoice");
  if (!decoded.satoshi || decoded.satoshi <= 0) {
    throw new Error("This invoice has no amount — Intents cannot quote it");
  }
  const expiresAt = decoded.expiry ? decoded.timestamp + decoded.expiry : decoded.timestamp + 3600;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (expiresAt <= nowSeconds) throw new Error("This invoice has expired");

  const wallet = arkadeClientManager.getWallet();
  const { result: prepared, solver } = await prepareWithSolvers(
    () => prepareSend(wallet, invoice, decoded.paymentHash, decoded.satoshi, expiresAt),
    (result) => result.record.id,
  );

  requireArkadeIntentsVenue(wallet);
  const pendingFunding = quotesByWallet.get(wallet) ?? new Map<string, PendingFunding>();
  quotesByWallet.set(wallet, pendingFunding);
  pruneExpired(pendingFunding, nowSeconds);
  pendingFunding.set(prepared.record.id, {
    address: prepared.address,
    fundAmountSats: prepared.fundAmountSats,
    invoiceAmountSats: prepared.summary.toAmountSats,
    validUntil: prepared.summary.validUntil,
  });

  return {
    rfqId: prepared.record.id,
    fundAmountSats: prepared.fundAmountSats,
    invoiceAmountSats: prepared.summary.toAmountSats,
    feeSats: prepared.summary.feeSats,
    validUntil: prepared.summary.validUntil,
    refundLocktime: prepared.summary.refundLocktime,
    solverPubkey: prepared.summary.solverPubkey,
    ...solver,
  };
}

async function prepareSend(
  wallet: IntentsWallet,
  invoice: string,
  paymentHash: string,
  amountSats: number,
  expiresAt: number,
) {
  return (await requireArkadeIntentsVenue(wallet).prepareLightningSend({
    invoice: {
      raw: invoice,
      paymentHash,
      amountSats,
      expiresAt,
    },
  })) as {
    record: { id: string };
    summary: {
      fromAmountSats: number;
      toAmountSats: number;
      feeSats: number;
      validUntil: number;
      refundLocktime?: number;
      solverPubkey: string;
    };
    address: string;
    fundAmountSats: number;
  };
}

/**
 * Fund the quoted lockup — the irreversible step, and the one that accepts
 * the quote. After it lands the wallet may go offline: the solver observes
 * the funding, pays the invoice, and claims with the preimage, while the
 * watch alarm reconciles the record from chain evidence either way.
 */
export async function fundArkadeIntentsSend(
  rfqId: string,
): Promise<{ rfqId: string; fundingTxid: string; fundAmountSats: number }> {
  const wallet = arkadeClientManager.getWallet();
  const pendingFunding = quotesByWallet.get(wallet);
  const pending = pendingFunding?.get(rfqId);
  if (!pendingFunding || !pending) {
    throw new Error("That quote is no longer available — request a new quote");
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (pending.validUntil <= nowSeconds) {
    pendingFunding.delete(rfqId);
    throw new Error("That quote expired before it was funded — request a new quote");
  }

  // Claim the quote before the send, not after: an overlapping call must not
  // pass the lookup while this one is in flight, and a send that throws after
  // it broadcast must not leave the quote fundable a second time. A failed
  // send therefore needs a fresh quote.
  pendingFunding.delete(rfqId);

  // Mark funding attempted BEFORE broadcasting so an error or worker eviction
  // mid-send never lets outcome checks treat the still-`prepared` record as
  // safely failed and issue a second lockup.
  await markArkadeIntentsFundingAttempted(rfqId);

  const venue = requireArkadeIntentsVenue(wallet);
  const fundingTxid = await wallet.send({
    address: pending.address,
    amount: pending.fundAmountSats,
  });

  // Record the commitment. A failure here is not fatal — the reconcile pass
  // reads the lockup's fate from chain evidence, not from this flag — so it
  // must not surface as a failed payment to a user whose sats already moved.
  try {
    await venue.notifyFunded(rfqId, fundingTxid);
    await clearArkadeIntentsFundingAttempted(rfqId);
  } catch (error) {
    log.warn("[ArkadeIntents] notifyFunded failed after a successful fund:", error);
  }

  return { rfqId, fundingTxid, fundAmountSats: pending.fundAmountSats };
}

/** Test seam: drop every pending quote. */
export function clearPendingArkadeIntentsQuotes(): void {
  quotesByWallet = new WeakMap();
}
