/**
 * useActivityTracker
 *
 * Wires real DOM interaction (mouse, keyboard, scroll, touch) to
 * `updateActivity()` so the auto-lock timer counts from the user's last
 * real action, not just from the last view change.
 *
 * Throttled so a few thousand mousemoves per minute don't translate into
 * chrome.storage.local writes — one ping per `throttleMs` (default 30 s).
 * That's a tiny fraction of the auto-lock window (default 10 min) so the
 * timer's resolution is still well within the user's expectation.
 *
 * Listeners are passive where possible so we never block scroll on the
 * touchstart / scroll paths.
 *
 * Covered by tests/unit/use-activity-tracker.test.ts.
 */
import { useEffect } from "react";

/** Events that count as "the user is here". */
const ACTIVITY_EVENTS = [
  "mousemove",
  "mousedown",
  "keydown",
  "scroll",
  "touchstart",
  "click",
  "wheel",
] as const;

export interface ActivityTrackerOptions {
  /**
   * Minimum gap between activity pings, in milliseconds. Defaults to 30s —
   * far below the smallest user-configurable lock timeout (1 min) but high
   * enough that a few thousand mousemoves a minute don't translate into
   * chrome.storage writes.
   */
  throttleMs?: number;
  /**
   * Used in tests to override the time source. Defaults to `Date.now`.
   */
  now?: () => number;
  /**
   * Override the target the listeners attach to (defaults to `window`).
   * Useful for jsdom tests, and for the confirmation popup which has its
   * own short-lived window.
   */
  target?: EventTarget;
}

/**
 * Build a single throttled activity handler + attach/detach helpers.
 * Pure — no React, no module-scoped state — so the React hook below stays
 * thin and the throttle logic is unit-testable in isolation.
 */
export function createActivityTracker(
  onActivity: () => void,
  options: ActivityTrackerOptions = {},
): { attach: () => () => void } {
  const throttleMs = options.throttleMs ?? 30_000;
  const now = options.now ?? Date.now;
  const target = options.target ?? (typeof window === "undefined" ? null : window);

  // `null` sentinel for "never pinged" so the very first event always
  // fires, regardless of what the clock reads. Using `0` would suppress
  // the first ping when `now()` returns a small value (or in tests with
  // a fixed clock).
  let lastPing: number | null = null;

  const handler = () => {
    const ts = now();
    if (lastPing !== null && ts - lastPing < throttleMs) return;
    lastPing = ts;
    onActivity();
  };

  return {
    attach() {
      if (!target) return () => {};

      for (const event of ACTIVITY_EVENTS) {
        // Passive on the scroll / touch paths so we never block the user's
        // input — the handler reads `now()` and may call `set()` but never
        // calls preventDefault.
        target.addEventListener(event, handler, { passive: true });
      }

      return () => {
        for (const event of ACTIVITY_EVENTS) {
          target.removeEventListener(event, handler);
        }
      };
    },
  };
}

/**
 * Attach the activity tracker to `window` for the lifetime of the
 * component. Safe to call in non-DOM environments — it no-ops on the
 * server (e.g. Vitest's Node default) when `window` is undefined.
 */
export function useActivityTracker(
  onActivity: () => void,
  options: ActivityTrackerOptions = {},
): void {
  useEffect(() => {
    const tracker = createActivityTracker(onActivity, options);
    return tracker.attach();
    // Intentionally empty deps: re-running this effect on every render
    // would tear down + reattach 7 listeners 60×/sec. The caller owns
    // memoization of onActivity / options if they need to change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
