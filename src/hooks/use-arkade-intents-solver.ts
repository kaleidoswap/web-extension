import { useEffect, useState } from "react";

import { getArkadeIntentsState } from "@/lib/runtime/background-api-protocol";
import type { ArkadeIntentsSolverState } from "@/lib/transfers/route-resolver";

/**
 * Which solver serves Arkade's Lightning rail, read from the background rather
 * than assumed: the default is per network (ours on signet, Ark Labs' on
 * mainnet) and the user can repoint it. A failed read is "unknown", never
 * absent — absent reads as "nobody in the path", which on mainnet is false.
 */
export function useArkadeIntentsSolver(enabled = true): ArkadeIntentsSolverState | undefined {
  const [solver, setSolver] = useState<ArkadeIntentsSolverState>();
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    getArkadeIntentsState()
      .then((state) => {
        if (!cancelled) setSolver(state.effectiveProvider);
      })
      .catch(() => {
        if (!cancelled) setSolver("unknown");
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return solver;
}
