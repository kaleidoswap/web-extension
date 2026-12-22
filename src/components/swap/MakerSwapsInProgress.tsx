import { useState } from "react";
import { Icon, ToneBadge, cn } from "kaleido-ui";

import type { MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";

import { makerAssetArtwork } from "./swap-asset-logo";
import { SwapAssetIcon } from "./SwapAssetIcon";
import {
  formatSats,
  formatUsdt,
  reversePayoutOf,
  submarineSourceOf,
  swapUsdtDecimals,
  selectSwapsInProgress,
  swapRouteLabel,
  swapStatusLabel,
} from "./btc-lightning-model";

/**
 * Compact active/refundable swaps banner placed at the top of the Swap screen
 * so pending or refundable swaps are immediately visible without cluttering
 * the main swap form. Expands inline to open any swap's progress/refund view.
 */
export function MakerSwapsInProgress({
  swaps,
  onOpen,
}: {
  swaps: MakerV2SwapSummary[];
  onOpen: (id: string) => void;
}) {
  const rows = selectSwapsInProgress(swaps);
  const [expanded, setExpanded] = useState(true);
  if (rows.length === 0) return null;

  const hasRefundable = rows.some((swap) => swap.refundable);

  return (
    <section
      className={cn(
        "mb-3 overflow-hidden rounded-2xl border",
        hasRefundable
          ? "border-warning/35 bg-warning/[0.08]"
          : "border-primary/25 bg-primary/[0.06]",
      )}
      data-testid="maker-swaps-in-progress"
    >
      <button
        type="button"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left"
      >
        <span className="flex items-center gap-2 text-xs font-bold">
          <span
            className={cn(
              "size-2 animate-pulse rounded-full",
              hasRefundable ? "bg-warning" : "bg-primary",
            )}
            aria-hidden
          />
          <span className={hasRefundable ? "text-warning" : "text-primary"}>
            {rows.length === 1
              ? hasRefundable
                ? "1 swap ready to refund"
                : "1 swap in progress"
              : `${rows.length} active swaps`}
          </span>
        </span>
        <Icon
          name={expanded ? "expand_less" : "expand_more"}
          size="xs"
          className={hasRefundable ? "text-warning" : "text-primary"}
        />
      </button>

      {expanded && (
        <ul className="space-y-1.5 border-t border-white/[0.06] px-2.5 py-2">
          {rows.map((swap) => {
            const reverse = swap.kind === "reverse";
            const payout = reverse ? reversePayoutOf(swap) : null;
            const source = reverse ? null : submarineSourceOf(swap);
            const usdt = payout === "USDT-RGB" || payout === "L-USDT";
            const assetSource = source === "USDT-RGB" || source === "L-USDT";
            const liquid = swap.chain === "liquid";
            return (
              <li key={swap.id}>
                <button
                  type="button"
                  onClick={() => onOpen(swap.id)}
                  className="flex w-full items-center gap-3 rounded-xl bg-card/85 px-3 py-2 text-left transition-colors hover:bg-card"
                >
                  <SwapAssetIcon
                    ticker={usdt || assetSource ? "USDT" : "BTC"}
                    network={
                      liquid
                        ? "Liquid"
                        : usdt || assetSource
                          ? "RGB"
                          : reverse || swap.kind === "chain"
                            ? "Bitcoin"
                            : "LN"
                    }
                    {...makerAssetArtwork(payout ?? source ?? "BTC", swap.network, swap.assetId)}
                    size={28}
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                    {swapRouteLabel(swap)}
                  </span>
                  <span className="flex flex-col items-end gap-0.5">
                    <span className="font-mono text-xs tabular-nums text-foreground">
                      {assetSource
                        ? formatUsdt(swap.expectedAmount, swapUsdtDecimals(swap))
                        : formatSats(reverse ? swap.invoiceAmount : swap.expectedAmount)}
                    </span>
                    <ToneBadge tone={swap.refundable ? "warning" : "info"}>
                      {swapStatusLabel(swap)}
                    </ToneBadge>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
