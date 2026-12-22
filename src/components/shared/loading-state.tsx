import { cn } from "kaleido-ui";
import { Spinner, type SpinnerSize } from "./spinner";

interface LoadingStateProps {
  /** Short present-tense label — "Loading trading data…". Also the a11y name. */
  label: string;
  /** Optional second line for slow waits ("Don't close the popup"). */
  hint?: string;
  size?: SpinnerSize;
  /**
   * Skip the anti-flash delay. Use only where the wait is known to be long
   * (a network round-trip the user just triggered), so the surface does not
   * sit blank for the first frames.
   */
  immediate?: boolean;
  className?: string;
}

/**
 * The centred "this area is loading" block. Fades in after a short delay so
 * fast resolutions never flash a spinner, and announces itself politely once.
 */
export function LoadingState({
  label,
  hint,
  size = "xl",
  immediate = false,
  className,
}: LoadingStateProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "ks-loading-reveal flex flex-col items-center justify-center gap-3.5 py-12",
        immediate && "ks-loading-reveal-now",
        className,
      )}
    >
      <Spinner size={size} tone="primary" />
      <div className="space-y-1.5 text-center">
        <p className="text-base text-white/70">{label}</p>
        {hint && <p className="mx-auto max-w-[18rem] px-4 text-sm text-white/45">{hint}</p>}
      </div>
    </div>
  );
}
