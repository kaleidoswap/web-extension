import type { KeyboardEvent, ReactNode } from "react";
import { cn, Icon } from "kaleido-ui";

export interface BalanceBreakdownRow {
  key: string;
  label: string;
  sublabel: string;
  /** Accent color for the leading bar (CSS color string). */
  color: string;
  icon: ReactNode;
  /** Pre-formatted balance string (e.g. "0.001 BTC", "1,234 USDB"). */
  value: string;
  /** Optional raw numeric weight used to draw a proportional layer bar. */
  weight?: number;
  /** Optional smaller text rendered below the right-aligned value. */
  valueSubtext?: string;
  /** Visual tone for valueSubtext (defaults to muted). */
  valueSubtextTone?: "muted" | "warning";
  /** Dim the row when the balance is zero. */
  dimmed?: boolean;
  /**
   * Makes the row actionable — rendered as a button with a chevron. Used where
   * a balance bucket has somewhere to go (e.g. RGB-hosting UTXOs → the UTXO
   * management screen).
   */
  onClick?: () => void;
}

/**
 * Per-network balance breakdown list used on the asset detail screen (BTC
 * layers, RGB on-chain/LN, or a single account balance). Rows are divided
 * automatically; when two or more rows carry positive weights a slim
 * proportional bar is drawn along the top edge.
 */
export function AssetBalanceBreakdown({ rows }: { rows: BalanceBreakdownRow[] }) {
  const weightedRows = rows.filter((row) => typeof row.weight === "number" && row.weight > 0);
  const totalWeight = weightedRows.reduce((sum, row) => sum + (row.weight ?? 0), 0);
  const showDistributionBar = weightedRows.length >= 2 && totalWeight > 0;

  return (
    <div
      data-testid="asset-balance-breakdown"
      className="mt-4 w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-card/80"
    >
      {showDistributionBar && (
        <div aria-hidden className="flex h-1 w-full gap-0.5 bg-white/[0.04]">
          {weightedRows.map((row) => (
            <div
              key={row.key}
              className="h-full transition-all"
              style={{
                backgroundColor: row.color,
                width: `${Math.max(4, ((row.weight ?? 0) / totalWeight) * 100)}%`,
              }}
            />
          ))}
        </div>
      )}
      {rows.map((row, i, arr) => (
        <div
          key={row.key}
          {...(row.onClick
            ? {
                role: "button" as const,
                tabIndex: 0,
                onClick: row.onClick,
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    row.onClick?.();
                  }
                },
              }
            : {})}
          className={cn(
            "flex flex-wrap items-center justify-between gap-2 px-3.5 py-3",
            i < arr.length - 1 && "border-b border-white/[0.06]",
            row.dimmed && "opacity-55",
            row.onClick &&
              "cursor-pointer transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60",
          )}
        >
          <div className="flex items-center gap-3">
            <div className="h-7 w-1 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
            <div className="flex size-7 shrink-0 items-center justify-center rounded-xl border border-white/[0.06] bg-white/[0.05]">
              {row.icon}
            </div>
            <div className="flex flex-col leading-tight">
              <span className="text-xs font-semibold text-foreground">{row.label}</span>
              <span className="mt-0.5 text-xxs text-muted-foreground">{row.sublabel}</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="flex flex-col items-end leading-tight">
              <span className="text-sm font-bold text-foreground tabular-nums">{row.value}</span>
              {row.valueSubtext && (
                <span
                  className={cn(
                    "mt-0.5 text-xxs font-medium tabular-nums",
                    row.valueSubtextTone === "warning" ? "text-warning" : "text-muted-foreground",
                  )}
                >
                  {row.valueSubtext}
                </span>
              )}
            </div>
            {row.onClick && (
              <Icon
                name="chevron_right"
                className="text-base text-muted-foreground/60"
                aria-hidden
              />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
