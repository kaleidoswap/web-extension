/**
 * Corridor swaps as activity.
 *
 * A swap is one event with two legs, and neither leg shows up on its own:
 * the Arkade side is a covenant spend no VTXO query attributes to a payment,
 * and the Lightning side never touches this wallet's node. Without this
 * builder a completed swap leaves no trace in history at all — which is why
 * the amounts, the spread and the direction are assembled here from the
 * venue's own record rather than inferred from balances.
 */

import type { ArkadeIntentsSwapView } from "@/lib/runtime/background-api-protocol";
import { BTC_ASSET_ID } from "@/types/wallet";

import type { ActivityItem } from "./types";
import { formatSats } from "@/lib/intents/format-sats";

/**
 * Terminal phases map to a badge; anything else is still in flight.
 *
 * `refunded` gets its own neutral status (the lockup came back to Arkade).
 * `cancelled` is not a failure to shout about — nothing ever became
 * enforceable, so no money moved — but it is not a success either, and
 * showing it as pending forever would be worse than either.
 */
function statusOf(phase: ArkadeIntentsSwapView["phase"]): string {
  switch (phase) {
    case "settled":
      return "confirmed";
    // Money came back: not a failure the user has to act on, and not
    // "Non riuscito" — the list shows it as "Refunded" in a neutral style.
    case "refunded":
      return "refunded";
    case "cancelled":
      return "failed";
    default:
      return "pending";
  }
}

/** Minimal `t` shape; the default renders the English source copy. */
export type ActivityTranslate = (key: string, options?: Record<string, unknown>) => string;

const ENGLISH: Record<string, string> = {
  "arkadeLive.activity.onArkade": "{{amount}} sats on Arkade",
  "arkadeLive.activity.onLightning": "{{amount}} sats on Lightning",
  "arkadeLive.activity.kindRefunded": "Arkade Intents swap · refunded",
  "arkadeLive.refundedBadge": "Refunded",
  "arkadeLive.activity.kindNeedsRecovery": "Arkade Intents swap · needs recovery",
  "arkadeLive.activity.kindToLightning": "Arkade Intents swap · to Lightning",
  "arkadeLive.activity.kindFromLightning": "Arkade Intents swap · from Lightning",
};

const englishT: ActivityTranslate = (key, options) =>
  (ENGLISH[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    String(options?.[name] ?? ""),
  );

function isUnpaidOrUnfundedSwap(swap: ArkadeIntentsSwapView): boolean {
  // Never-funded quotes moved no money, so they are not activity history.
  // Keep `prepared` sends where funding was actually attempted so a lost
  // notification or throw-after-broadcast remains visible to the user.
  if (swap.phase === "cancelled") return true;
  if (swap.phase === "prepared" && !swap.fundingAttempted) return true;
  if (swap.direction === "receive") {
    // On a receive, `funded` only means the hold-invoice watcher is armed;
    // the payer has not paid until managerState is "claimable" or "claimed"
    // (or the swap reaches "settled"). Hide unpaid / expired receive invoices.
    if (
      swap.phase === "funded" &&
      swap.managerState !== "claimable" &&
      swap.managerState !== "claimed"
    ) {
      return true;
    }
    if (swap.phase === "failed" && !swap.resolvedTxid && !swap.fundingTxid) {
      return true;
    }
  }
  return false;
}

export function buildArkadeIntentsActivity(
  swaps: ArkadeIntentsSwapView[],
  t: ActivityTranslate = englishT,
): ActivityItem[] {
  const onArkade = (value: number) =>
    t("arkadeLive.activity.onArkade", { amount: formatSats(value) });
  const onLightning = (value: number) =>
    t("arkadeLive.activity.onLightning", { amount: formatSats(value) });
  return swaps
    .filter((swap) => !isUnpaidOrUnfundedSwap(swap))
    .map((swap) => {
      const outbound = swap.direction === "send";
      // What the user actually parted with or gained — the near leg. The far
      // leg goes in `from`/`to`, where the spread becomes visible as the
      // difference between the two.
      const ownAmount = outbound ? swap.fromAmountSats : swap.toAmountSats;

      return {
        id: `arkade-intents-${swap.id}`,
        type: "swap",
        source: "payment",
        asset: BTC_ASSET_ID,
        assetName: "Bitcoin",
        assetTicker: "sats",
        assetPrecision: 0,
        amount: formatSats(ownAmount),
        rawSats: ownAmount,
        status: statusOf(swap.phase),
        // The row's visible status word; StatusType has no "refunded".
        label: swap.phase === "refunded" ? t("arkadeLive.refundedBadge") : undefined,
        timestamp: swap.createdAt ? swap.createdAt * 1000 : undefined,
        // A refund and a settle are different transactions, and the funding txid
        // is all there is while the swap is still open.
        txid: swap.resolvedTxid ?? swap.fundingTxid ?? swap.id,
        layer: outbound ? "Arkade" : "LN",
        direction: outbound ? "outbound" : "inbound",
        fee: swap.feeSats,
        from: outbound ? onArkade(swap.fromAmountSats) : onLightning(swap.fromAmountSats),
        to: outbound ? onLightning(swap.toAmountSats) : onArkade(swap.toAmountSats),
        kind:
          swap.phase === "refunded"
            ? t("arkadeLive.activity.kindRefunded")
            : swap.phase === "needs_recovery"
              ? t("arkadeLive.activity.kindNeedsRecovery")
              : outbound
                ? t("arkadeLive.activity.kindToLightning")
                : t("arkadeLive.activity.kindFromLightning"),
      };
    });
}

/**
 * Drop the Arkade history legs (funding, refund) a corridor swap row already
 * represents, so the swap is not counted twice.
 */
export function removeArkadeIntentsCoveredLegs(
  items: ActivityItem[],
  swaps: ArkadeIntentsSwapView[],
): void {
  const covered = new Set(
    swaps.flatMap((swap) => [swap.fundingTxid, swap.resolvedTxid]).filter(Boolean),
  );
  if (covered.size === 0) return;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.layer === "Arkade" && item.type !== "swap" && covered.has(item.txid)) {
      items.splice(i, 1);
    }
  }
}
