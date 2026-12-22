/**
 * Maker-rs v2 swaps as activity.
 *
 * A swap between two of this wallet's accounts is one event, but it leaves
 * several traces: an on-chain lockup, claim or refund; a Lightning payment
 * from (or receive into) the paying account; and, from Arkade, an Intents
 * corridor swap. Each would otherwise show as its own row with nothing saying
 * it was part of a swap. This builds one row from the swap record, with what
 * left which account and what arrived where, and drops the legs it covers.
 */

import type { MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";
import { BTC_ASSET_ID } from "@/types/wallet";

import {
  chainSwapAssets,
  formatUsdt,
  reversePayoutOf,
  submarineSourceOf,
  swapPhase,
  swapRouteLabel,
  swapUsdtDecimals,
} from "@/components/swap/btc-lightning-model";
import { formatSats } from "@/lib/intents/format-sats";

import type { ActivityItem } from "./types";

/** Matches the Intents activity builder's row ids. */
const INTENTS_ROW_PREFIX = "arkade-intents-";

const PAYER_LABEL: Record<NonNullable<MakerV2SwapSummary["paymentProtocol"]>, string> = {
  SPARK: "Spark",
  RGB_LN: "Lightning node",
  EXTERNAL_LN: "Lightning wallet",
  ARKADE: "Arkade",
};

function statusOf(swap: MakerV2SwapSummary): string {
  const phase = swapPhase(swap);
  // Broadcast is still pending until the claim has confirmed on its chain.
  if ((swap.kind === "reverse" || swap.kind === "chain") && swap.claimed && !swap.claimConfirmed)
    return "pending";
  if (phase === "done" || swap.claimConfirmed) return "confirmed";
  if (swap.refunded) return "refunded";
  if (phase === "failed") return swap.refundable || swap.refundTxid ? "pending" : "failed";
  return "pending";
}

/** Funded submarines and every reverse swap; an unfunded submarine moved nothing. */
function movedFunds(swap: MakerV2SwapSummary): boolean {
  if (swap.kind === "reverse") return Boolean(swap.paying || swap.claimed || swap.claimConfirmed);
  // Shown again as soon as a lockup turns up on chain.
  if (swap.fundingNotSeen) return false;
  return swap.funded || Boolean(swap.fundedTxid);
}

/** What the row calls the swap, by the accounts it ran between. */
function kindOf(swap: MakerV2SwapSummary): string {
  if (swap.kind !== "reverse") return `Swap · ${swapRouteLabel(swap)}`;
  const from = swap.paymentProtocol ? PAYER_LABEL[swap.paymentProtocol] : "Lightning";
  const payout = reversePayoutOf(swap);
  const to =
    payout === "USDT-RGB"
      ? "USDT"
      : payout === "L-USDT"
        ? "L-USDT"
        : payout === "L-BTC"
          ? "L-BTC"
          : "Bitcoin";
  return `Swap · ${from} → ${to}`;
}

export function buildMakerSwapActivity(swaps: MakerV2SwapSummary[]): ActivityItem[] {
  return swaps.filter(movedFunds).map((swap) => {
    const reverse = swap.kind === "reverse";
    const payout = reverse ? reversePayoutOf(swap) : null;
    const source = reverse ? null : submarineSourceOf(swap);
    const chainTo = swap.kind === "chain" ? chainSwapAssets(swap).to : null;
    const usdt = payout === "USDT-RGB" || payout === "L-USDT";
    // An asset submarine locked USDT units; its row is in USDT.
    const assetSource = source === "USDT-RGB" || source === "L-USDT";
    const decimals = swapUsdtDecimals(swap);
    // What left the paying account: the lockup for a submarine, the invoice
    // for a reverse swap, plus the corridor's fee when Arkade paid it.
    const debit = reverse ? (swap.corridorFundSat ?? swap.invoiceAmount) : swap.expectedAmount;
    const fromPlace = reverse
      ? swap.paymentProtocol
        ? PAYER_LABEL[swap.paymentProtocol]
        : "Lightning"
      : source === "USDT-RGB"
        ? "RGB"
        : swap.chain === "liquid"
          ? "Liquid"
          : "Bitcoin";
    const to =
      swap.kind === "chain"
        ? chainTo === "L-USDT"
          ? `${formatUsdt(swap.receiveAmount ?? 0, decimals)} · Liquid`
          : `${formatSats(swap.receiveAmount ?? 0)} sats · ${chainTo === "BTC" ? "Bitcoin" : "Liquid"}`
        : usdt
          ? `${formatUsdt(swap.expectedAmount, decimals)} · ${payout === "L-USDT" ? "Liquid" : "RGB"}`
          : reverse
            ? `${formatSats(swap.expectedAmount)} sats · ${swap.chain === "liquid" ? "Liquid" : "Bitcoin"}`
            : `${formatSats(swap.invoiceAmount)} sats · Lightning`;
    if (assetSource) {
      const amount = formatUsdt(debit, decimals).replace(/\s*USDT$/, "");
      return {
        id: `maker-v2-${swap.id}`,
        type: "swap",
        source: "onchain",
        asset: source,
        assetName: source === "L-USDT" ? "Liquid USDT" : "Tether USD",
        assetTicker: "USDT",
        assetPrecision: decimals,
        amount,
        status: statusOf(swap),
        // A refund is visible in the list, not only on the progress screen.
        label: swap.refunded
          ? "Refunded"
          : swap.refundable
            ? "Refund available"
            : swap.refundTxid
              ? "Refunding"
              : undefined,
        timestamp: swap.createdAt,
        txid: swap.claimTxid ?? swap.refundTxid ?? swap.fundedTxid ?? swap.id,
        layer: source === "L-USDT" ? "Liquid" : "RGB-L1",
        direction: "outbound",
        from: `${amount} USDT · ${fromPlace}`,
        to,
        paymentHash: swap.paymentHash,
        kind: kindOf(swap),
      };
    }
    return {
      id: `maker-v2-${swap.id}`,
      type: "swap",
      source: reverse ? "payment" : "onchain",
      asset: BTC_ASSET_ID,
      assetName: "Bitcoin",
      assetTicker: "sats",
      assetPrecision: 0,
      amount: formatSats(debit),
      rawSats: debit,
      status: statusOf(swap),
      label: swap.refunded ? "Refunded" : undefined,
      timestamp: swap.createdAt,
      txid: swap.claimTxid ?? swap.refundTxid ?? swap.fundedTxid ?? swap.id,
      layer: reverse
        ? swap.paymentProtocol === "ARKADE"
          ? "Arkade"
          : "LN"
        : swap.chain === "liquid"
          ? "Liquid"
          : "Bitcoin",
      direction: "outbound",
      fee: reverse
        ? swap.corridorFundSat
          ? swap.corridorFundSat - swap.invoiceAmount
          : undefined
        : Math.max(0, swap.expectedAmount - swap.invoiceAmount),
      from: `${formatSats(debit)} sats · ${fromPlace}`,
      to,
      paymentHash: swap.paymentHash,
      kind: kindOf(swap),
    };
  });
}

/** Txids compare as lowercase hex, whatever case the engine reported. */
function txidKey(txid: string | undefined): string {
  return (txid ?? "").trim().toLowerCase();
}

/**
 * Drop every row a swap row already represents: its on-chain lockup, claim
 * and refund; the Lightning payment or receive with the swap's payment hash;
 * and the Intents corridor swap that paid it from Arkade.
 *
 * The lockup send's on-chain fee is carried onto the swap row as its network
 * fee, so one row shows the amount locked and the fee paid to lock it apart.
 */
export function removeMakerSwapCoveredLegs(
  items: ActivityItem[],
  swaps: MakerV2SwapSummary[],
): void {
  const txids = new Set(
    swaps
      .flatMap((swap) => [swap.fundedTxid, swap.claimTxid, swap.refundTxid])
      .map(txidKey)
      .filter(Boolean),
  );
  const swapRowByLockup = new Map<string, ActivityItem>();
  for (const swap of swaps) {
    if (!swap.fundedTxid) continue;
    const row = items.find((item) => item.id === `maker-v2-${swap.id}`);
    if (row) swapRowByLockup.set(txidKey(swap.fundedTxid), row);
  }
  const hashes = new Set(
    swaps.map((swap) => swap.paymentHash?.toLowerCase()).filter((h): h is string => Boolean(h)),
  );
  const corridorRows = new Set(
    swaps
      .map((swap) => swap.corridorSwapId)
      .filter((id): id is string => Boolean(id))
      .map((id) => `${INTENTS_ROW_PREFIX}${id}`),
  );
  if (txids.size === 0 && hashes.size === 0 && corridorRows.size === 0) return;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.id.startsWith("maker-v2-")) continue;
    const covered = item.type !== "swap" && txids.has(txidKey(item.txid));
    if (covered && item.fee != null && item.fee > 0) {
      const swapRow = swapRowByLockup.get(txidKey(item.txid));
      if (swapRow && swapRow.networkFee == null) swapRow.networkFee = item.fee;
    }
    if (
      corridorRows.has(item.id) ||
      covered ||
      (item.paymentHash !== undefined && hashes.has(item.paymentHash.toLowerCase()))
    ) {
      items.splice(i, 1);
    }
  }
}
