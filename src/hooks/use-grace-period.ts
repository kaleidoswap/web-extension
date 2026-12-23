import { useEffect, useState } from "react";

/**
 * True while `active` has held for less than `ms`.
 *
 * Lets a placeholder cover a short wait for the remaining sources, so a value
 * is not shown half-assembled, without hiding what is already known behind a
 * source that never answers.
 */
export function useGracePeriod(active: boolean, ms: number): boolean {
  const [expired, setExpired] = useState(false);
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    setExpired(false);
  }

  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setExpired(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);

  return active && !expired;
}
