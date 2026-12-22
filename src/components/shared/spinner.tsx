import type { CSSProperties } from "react";
import { cn } from "kaleido-ui";

export type SpinnerSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

/**
 * `primary` — brand green, the default for content-area loaders.
 * `inverse` — for use on a filled primary button, where the label is dark.
 * `muted` — low-emphasis, for inline/secondary waits.
 * `current` — inherits the surrounding text colour.
 */
export type SpinnerTone = "primary" | "inverse" | "muted" | "current";

const SIZE_CLASS: Record<SpinnerSize, string> = {
  xs: "size-3",
  sm: "size-4",
  md: "size-5",
  lg: "size-8",
  xl: "size-12",
  "2xl": "size-16",
};

/* Stroke scales with the ring so small spinners stay legible and large ones
 * stay elegant rather than turning into a thick donut. */
const RING: Record<SpinnerSize, string> = {
  xs: "1.5px",
  sm: "2px",
  md: "2px",
  lg: "2.5px",
  xl: "3px",
  "2xl": "3.5px",
};

const TONE_CLASS: Record<SpinnerTone, string> = {
  primary: "text-primary",
  inverse: "text-background",
  muted: "text-white/45",
  current: "",
};

interface SpinnerProps {
  size?: SpinnerSize;
  tone?: SpinnerTone;
  className?: string;
  /**
   * Announced to assistive tech. Omit when the spinner sits inside an element
   * that already carries the `role="status"` / accessible name — a duplicate
   * announcement is worse than none.
   */
  label?: string;
}

/**
 * The single indeterminate loading indicator for the extension. Prefer this
 * over a rotating `autorenew` glyph (the glyph is not radially symmetric, so
 * it visibly wobbles) and over hand-rolled `border-t-primary` rings.
 */
export function Spinner({ size = "md", tone = "primary", className, label }: SpinnerProps) {
  return (
    <span
      className={cn("ks-spinner animate-spin", SIZE_CLASS[size], TONE_CLASS[tone], className)}
      style={{ "--ks-spinner-ring": RING[size] } as CSSProperties}
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
