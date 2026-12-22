/**
 * Refund-window countdown from an Intents `refund_locktime` (unix seconds).
 *
 * Pure helpers so the swap-status UI and unit tests share one clock-math
 * implementation. Pass `nowSeconds` for deterministic tests.
 */

export interface RefundCountdown {
  /** True when now >= refundLocktime (refund CTA should be enabled). */
  ready: boolean;
  /** Whole seconds remaining until ready; 0 when ready. */
  remainingSeconds: number;
  /** Human-readable "18 h 42 min" / "12 min" / "ready". English; UI translates. */
  labelKey: "ready" | "hours_minutes" | "minutes" | "seconds";
  hours: number;
  minutes: number;
  seconds: number;
}

/**
 * Compute countdown state from a refund locktime.
 * @param refundLocktimeUnixSeconds — from quote.refundLocktime / refund_locktime
 * @param nowSeconds — defaults to wall clock; inject in tests
 */
export function computeRefundCountdown(
  refundLocktimeUnixSeconds: number | undefined | null,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): RefundCountdown | null {
  if (
    typeof refundLocktimeUnixSeconds !== "number" ||
    !Number.isFinite(refundLocktimeUnixSeconds)
  ) {
    return null;
  }
  const remaining = Math.max(0, Math.floor(refundLocktimeUnixSeconds - nowSeconds));
  if (remaining === 0) {
    return {
      ready: true,
      remainingSeconds: 0,
      labelKey: "ready",
      hours: 0,
      minutes: 0,
      seconds: 0,
    };
  }
  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  const seconds = remaining % 60;
  if (hours > 0) {
    return {
      ready: false,
      remainingSeconds: remaining,
      labelKey: "hours_minutes",
      hours,
      minutes,
      seconds,
    };
  }
  if (minutes > 0) {
    return {
      ready: false,
      remainingSeconds: remaining,
      labelKey: "minutes",
      hours: 0,
      minutes,
      seconds,
    };
  }
  return {
    ready: false,
    remainingSeconds: remaining,
    labelKey: "seconds",
    hours: 0,
    minutes: 0,
    seconds,
  };
}

/** Format a countdown as English "18 h 42 min" — UI wraps with i18n. */
export function formatRefundCountdown(c: RefundCountdown): string {
  if (c.ready || c.labelKey === "ready") return "ready";
  if (c.labelKey === "hours_minutes") {
    return c.minutes > 0 ? `${c.hours} h ${c.minutes} min` : `${c.hours} h`;
  }
  if (c.labelKey === "minutes") {
    return c.seconds > 0 && c.minutes < 5 ? `${c.minutes} min ${c.seconds} s` : `${c.minutes} min`;
  }
  return `${c.seconds} s`;
}
