/**
 * Arkade Intents — the `lightning:BTC -> arkade:BTC` receive flow.
 *
 * The mirror of the send flow, with the obligation reversed: here the SOLVER
 * funds the Arkade lockup and the swap only completes when we claim it,
 * revealing the preimage that lets the solver settle its own Lightning side.
 * So unlike a send, the wallet cannot simply walk away after committing —
 * which is why the watch alarm claims on the user's behalf, and why the UI
 * says to keep the wallet unlocked.
 *
 * Two things are checked before an invoice is ever shown to a payer:
 *  - the solver's invoice must carry OUR payment hash and the quoted amount
 *    (the venue does this given a decoder — an invoice on some other hash is
 *    paid in full to the solver with no lockup on ours, and leaves no
 *    on-chain trace);
 *  - the claim-daemon key, when configured, is the only party the preimage
 *    is sealed to. It is never guessed: without one no claim packet is sealed
 *    at all and this wallet claims interactively (the watch alarm and the
 *    invoice screen do it), exactly like the wallet engine's own receive.
 */

import { decodeInvoice } from "@getalby/lightning-tools";
import { arkadeClientManager } from "@kaleidoswap/wallet-engine/adapters/arkade";
import { requireArkadeIntentsVenue } from "./arkade-intents-session";
import {
  getActiveSolverTransport,
  getArkadeIntentsConfig,
  prepareWithSolvers,
  type QuotingSolver,
} from "@/background/arkade-intents";
import { log } from "@/lib/log";

export interface ArkadeIntentsReceiveQuote extends QuotingSolver {
  rfqId: string;
  /** The solver's hold invoice — paying it arms the swap. */
  invoice: string;
  /** What the payer sends, sats. */
  payAmountSats: number;
  /** What lands on Arkade, sats — and the floor the claim refuses to go under. */
  expectedAmountSats: number;
  /** Last moment the invoice can be paid, unix seconds. */
  invoiceExpiresAt: number;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Ask the solver for a hold invoice. Nothing is committed until someone pays
 * it — an unpaid invoice simply expires.
 */
export async function quoteArkadeIntentsReceive(
  amountSats: number,
): Promise<ArkadeIntentsReceiveQuote> {
  if (!Number.isInteger(amountSats) || amountSats <= 0) {
    throw new Error("Enter how many sats you want to receive");
  }
  const wallet = arkadeClientManager.getWallet();
  const config = await getArkadeIntentsConfig();
  // The claim packet is sealed to one claim daemon before any solver is
  // asked, so it only makes sense when there is one solver to ask.
  const covclaimd =
    config.covclaimdPubkey && (getActiveSolverTransport()?.solvers.length ?? 1) === 1
      ? config.covclaimdPubkey
      : undefined;

  const prepare = async () =>
    (await requireArkadeIntentsVenue(wallet).prepareLightningReceive({
      amountSats,
      // Exact-out: the user names what lands on Arkade, and the solver's spread
      // decides what the payer is asked for.
      amountSide: "to",
      // Optional: only a configured key is ever used; none means no sealed
      // claim packet and an interactive claim by this wallet.
      ...(covclaimd ? { covclaimdPubkey: hexToBytes(covclaimd) } : {}),
      // The venue verifies the SOLVER's invoice against our own payment hash,
      // so the decoder has to be ours, not the solver's word for it.
      decodeInvoice: (bolt11: string) => {
        const decoded = decodeInvoice(bolt11);
        if (!decoded) throw new Error("The solver returned an invoice we cannot decode");
        return {
          raw: bolt11,
          paymentHash: decoded.paymentHash,
          amountSats: decoded.satoshi,
          expiresAt: decoded.expiry ? decoded.timestamp + decoded.expiry : decoded.timestamp + 3600,
        };
      },
    })) as {
      record: { id: string };
      invoice: string;
      payAmountSats: number;
      invoiceExpiresAt: number;
      summary: { toAmountSats: number };
    };
  const { result: received, solver } = await prepareWithSolvers(
    prepare,
    (result) => result.record.id,
  );

  const venue = requireArkadeIntentsVenue(wallet);
  // Arm the watcher now: the payer is external, so there is no "dispatched"
  // moment to wait for. Until this, the record sits `prepared` and nothing
  // would notice the solver's lockup; an unpaid invoice simply ends
  // `cancelled`. A failure here is not fatal — `claimReceive` (screen poll,
  // watch alarm) hands the record to the manager too.
  try {
    await venue.notifyFunded(received.record.id);
  } catch (error) {
    log.warn("[ArkadeIntents] could not arm the receive watcher yet:", error);
  }

  return {
    rfqId: received.record.id,
    invoice: received.invoice,
    payAmountSats: received.payAmountSats,
    expectedAmountSats: received.summary.toAmountSats,
    invoiceExpiresAt: received.invoiceExpiresAt,
    ...solver,
  };
}

/**
 * Claim the solver-funded lockup — the step that completes the swap by
 * publishing the preimage. The watch alarm does this on its own; this exists
 * so a user standing in front of the screen doesn't have to wait for the next
 * tick. Both paths are idempotent: an already-claimed swap returns settled.
 */
export async function claimArkadeIntentsReceive(rfqId: string): Promise<{ phase: string }> {
  const record = (await requireArkadeIntentsVenue().claimReceive(rfqId, {
    // A user-driven claim should answer quickly rather than block the popup
    // for the venue's default wait.
    waitSeconds: 3,
  })) as { phase: string };
  return { phase: record.phase };
}
