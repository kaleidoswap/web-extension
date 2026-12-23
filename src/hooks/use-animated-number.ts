import { useEffect, useRef, useState } from "react";

interface AnimatedNumberResult {
  /** Smoothly interpolated integer value for odometer-style balance rendering. */
  value: number;
  /** Latest positive delta when funds arrive (clears automatically after display). */
  positiveDelta: number | null;
  /** Monotonic counter incremented on each positive arrival to retrigger CSS animations. */
  pulseKey: number;
}

/**
 * Smooth cubic-out rolling counter for live balance updates.
 *
 * `settled` says whether `target` is the whole number yet. While sources are
 * still loading the value snaps to each partial sum and reports no delta, so a
 * total that is only being assembled never reads as money arriving. The first
 * settled value snaps too. Respects `prefers-reduced-motion: reduce`.
 */
export function useAnimatedNumber(
  target: number,
  settled = true,
  durationMs = 560,
): AnimatedNumberResult {
  const [value, setValue] = useState(target);
  const [positiveDelta, setPositiveDelta] = useState<number | null>(null);
  const [pulseKey, setPulseKey] = useState(0);
  // Whether `value` has caught up with a settled target. Until it has, the
  // target itself is returned, so a snap never shows the previous number for
  // a frame while the effect below runs.
  const [tracking, setTracking] = useState(false);

  const prevTargetRef = useRef(target);
  const hydratedRef = useRef(target > 0);
  const wasSettledRef = useRef(false);
  const currentValueRef = useRef(target);

  useEffect(() => {
    const prev = prevTargetRef.current;
    prevTargetRef.current = target;

    const firstSettledValue = settled && !wasSettledRef.current;
    wasSettledRef.current = settled;
    if (!settled || firstSettledValue) {
      if (target > 0) hydratedRef.current = true;
      currentValueRef.current = target;
      setValue(target);
      setPositiveDelta(null);
      setTracking(settled);
      return;
    }

    if (prev === target) return;

    // First hydration from 0 -> initial balance: snap immediately instead of counting from zero.
    if (!hydratedRef.current && prev === 0 && target > 0) {
      hydratedRef.current = true;
      currentValueRef.current = target;
      setValue(target);
      return;
    }

    if (target > 0) {
      hydratedRef.current = true;
    }

    const delta = target - prev;
    let clearDeltaTimer: ReturnType<typeof setTimeout> | undefined;
    if (delta > 0) {
      setPositiveDelta(delta);
      setPulseKey((k) => k + 1);
      clearDeltaTimer = setTimeout(() => setPositiveDelta(null), 2600);
    }

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (reducedMotion || typeof requestAnimationFrame === "undefined") {
      currentValueRef.current = target;
      setValue(target);
      return () => {
        if (clearDeltaTimer) clearTimeout(clearDeltaTimer);
      };
    }

    const from = currentValueRef.current;
    const start = performance.now();
    let frameId = 0;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = Math.round(from + (target - from) * eased);
      currentValueRef.current = next;
      setValue(next);
      if (progress < 1) {
        frameId = requestAnimationFrame(tick);
      }
    };

    frameId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frameId);
      if (clearDeltaTimer) clearTimeout(clearDeltaTimer);
    };
  }, [target, settled, durationMs]);

  return { value: settled && tracking ? value : target, positiveDelta, pulseKey };
}
