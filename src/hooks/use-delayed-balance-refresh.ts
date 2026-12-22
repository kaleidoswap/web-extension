import { useCallback, useEffect, useRef } from "react";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { invalidate as invalidateQueryCache } from "@/lib/runtime/query-cache";
import { resetAssetsCacheLatch } from "@/store/slices/assets.slice";

export interface DelayedBalanceRefreshOptions {
  /**
   * Force every connected backend adapter to refresh before refetching. Needed
   * after a payment: protocols served from a cached backend snapshot (Liquid's
   * lwk scan, coalesced ~2.5s) would otherwise return the pre-send balance, so a
   * client-only refetch — and the dashboard's refetch when it remounts — just
   * re-reads the stale value. Off by default (e.g. the deposit path relies on
   * its own detection refresh).
   */
  forceBackendRefresh?: boolean;
}

export function useDelayedBalanceRefresh(
  refetch: () => void,
  options?: DelayedBalanceRefreshOptions,
): (delayMs: number) => void {
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const forceBackendRefresh = options?.forceBackendRefresh ?? false;

  const scheduleRefresh = useCallback(
    (delayMs: number) => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);

      timeoutRef.current = setTimeout(async () => {
        timeoutRef.current = null;
        // Force the backend to re-scan first (Liquid especially) so the values
        // below — and the dashboard's refetch when it remounts — reflect the
        // post-send state rather than a stale snapshot.
        if (forceBackendRefresh) {
          await backgroundApi.refreshBalances().catch(() => undefined);
        }
        // Drop cached balances/asset inventory so the post-op refetch hits the
        // node and the dashboard reconciles to the new totals.
        invalidateQueryCache("balance:");
        invalidateQueryCache("node-info:");
        invalidateQueryCache("assets:");
        resetAssetsCacheLatch();
        refetch();
      }, delayMs);
    },
    [refetch, forceBackendRefresh],
  );

  useEffect(
    () => () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    },
    [],
  );

  return scheduleRefresh;
}
