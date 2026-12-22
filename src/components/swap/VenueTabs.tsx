/**
 * VenueTabs — provider selector strip at the top of the Swap UI.
 *
 * Lets the user pin the pair list to KaleidoSwap (maker / RGB Lightning) or
 * Flashnet (Spark via Orchestra). "All" is the default and merges both. The parent
 * hides this strip when only one venue has pairs available, since a
 * single-tab strip is just visual noise.
 *
 * Extracted from src/components/Swap.tsx — pure presentation component,
 * no hooks, no side effects.
 */
import { SWAP_VENUE_META, type SwapVenueFilter } from "./swap-model";

export interface VenueTabsProps {
  value: SwapVenueFilter;
  counts: { all: number; kaleidoswap: number; flashnet: number };
  onChange: (next: SwapVenueFilter) => void;
}

export function VenueTabs({ value, counts, onChange }: VenueTabsProps) {
  const tabs: Array<{ id: SwapVenueFilter; label: string; sub?: string; count: number }> = [
    { id: "all", label: "All", count: counts.all },
    {
      id: "kaleidoswap",
      label: SWAP_VENUE_META.kaleidoswap.label,
      sub: SWAP_VENUE_META.kaleidoswap.sub,
      count: counts.kaleidoswap,
    },
    {
      id: "flashnet",
      label: SWAP_VENUE_META.flashnet.label,
      sub: SWAP_VENUE_META.flashnet.sub,
      count: counts.flashnet,
    },
  ];

  return (
    <div
      role="tablist"
      aria-label="Swap provider"
      className="flex gap-1.5 rounded-xl bg-white/[0.04] p-1"
    >
      {tabs.map((tab) => {
        const isActive = value === tab.id;
        const isDisabled = tab.id !== "all" && tab.count === 0;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-disabled={isDisabled}
            disabled={isDisabled}
            onClick={() => onChange(tab.id)}
            className={
              "flex flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-1.5 text-xs font-semibold transition-all " +
              (isActive
                ? "bg-primary/15 text-primary shadow-inner"
                : isDisabled
                  ? "cursor-not-allowed text-white/20"
                  : "text-white/60 hover:bg-white/[0.04] hover:text-white/85")
            }
          >
            <span className="flex items-center gap-1.5">
              {tab.label}
              {tab.id !== "all" && (
                <span
                  className={
                    "rounded-full px-1.5 text-xxs font-mono " +
                    (isActive ? "bg-primary/25 text-primary" : "bg-white/[0.06] text-white/50")
                  }
                >
                  {tab.count}
                </span>
              )}
            </span>
            {tab.sub && (
              <span className="text-xxs font-normal leading-tight text-white/35">{tab.sub}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
