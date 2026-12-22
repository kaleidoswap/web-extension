import type { CSSProperties } from "react";
import { cn } from "kaleido-ui";

type SkeletonTone = "primary" | "secondary" | "card";

interface SkeletonProps {
  className?: string;
  /**
   * `primary` — bright placeholder for headline numbers / main content (bg-white/10).
   * `secondary` — fainter placeholder for supporting text / fiat lines (bg-white/5).
   * `card` — neutral placeholder matching card surface (bg-white/[0.06]).
   */
  tone?: SkeletonTone;
  /**
   * Offsets the shimmer sweep, in ms. Staggering siblings turns a block of
   * placeholders into a wave instead of a wall flashing in lockstep.
   */
  delay?: number;
}

const TONE_CLASS: Record<SkeletonTone, string> = {
  primary: "bg-white/10",
  secondary: "bg-white/5",
  card: "bg-white/[0.06]",
};

export function Skeleton({ className, tone = "primary", delay = 0 }: SkeletonProps) {
  return (
    <div
      className={cn("ks-skeleton rounded", TONE_CLASS[tone], className)}
      style={delay ? ({ "--ks-skeleton-delay": `${delay}ms` } as CSSProperties) : undefined}
      aria-hidden="true"
    />
  );
}

interface SkeletonListRowsProps {
  rows?: number;
  /** Widths of the leading title / subline bars, so callers can echo their own copy. */
  titleWidth?: string;
  sublineWidth?: string;
  className?: string;
}

/**
 * Placeholder rows for an activity/transaction list: avatar, two leading text
 * lines, two trailing amount lines. Each row's shimmer is offset so the list
 * reads top-to-bottom.
 */
export function SkeletonListRows({
  rows = 3,
  titleWidth = "w-24",
  sublineWidth = "w-16",
  className,
}: SkeletonListRowsProps) {
  return (
    <div className={cn("space-y-2", className)} aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-2xl bg-white/[0.02] p-4">
          <Skeleton className="size-10 shrink-0 rounded-xl" delay={i * 110} />
          <div className="flex-1 space-y-2">
            <Skeleton className={cn("h-3", titleWidth)} delay={i * 110 + 55} />
            <Skeleton
              className={cn("h-2.5", sublineWidth)}
              tone="secondary"
              delay={i * 110 + 110}
            />
          </div>
          <div className="flex flex-col items-end space-y-1.5">
            <Skeleton className="h-3 w-14" delay={i * 110 + 55} />
            <Skeleton className="h-2 w-10" tone="secondary" delay={i * 110 + 110} />
          </div>
        </div>
      ))}
    </div>
  );
}
