/**
 * The stored maker-rs v2 swaps, for screens outside the swap form (Activity,
 * the home banner). Independent of the swap network chosen in Settings: a
 * swap is listed whatever network it was made on.
 *
 * On mount it asks the background to refresh the open swaps' maker status
 * (`GET /v2/swap/{id}`, throttled background-side), so the list shows the
 * maker's real status rather than the last one the watcher stored.
 */

import { useCallback, useEffect, useState } from "react";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";

const swapsLog = log.scope("MakerSwaps");

export function useMakerSwaps({
  refreshIntervalMs = 15_000,
  refreshStatuses = true,
}: { refreshIntervalMs?: number; refreshStatuses?: boolean } = {}): {
  swaps: MakerV2SwapSummary[];
  reload: () => Promise<void>;
} {
  const [swaps, setSwaps] = useState<MakerV2SwapSummary[]>([]);

  const reload = useCallback(async () => {
    try {
      setSwaps((await backgroundApi.listMakerV2Swaps()).swaps);
    } catch (err) {
      swapsLog.warn("could not list maker swaps", err);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void reload();
    if (refreshStatuses) {
      void backgroundApi
        .refreshMakerV2SwapStatuses()
        .then(({ updated }) => {
          if (!cancelled && updated > 0) void reload();
        })
        .catch((err: unknown) => swapsLog.warn("could not refresh maker swap statuses", err));
    }
    const timer = setInterval(() => void reload(), refreshIntervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [refreshIntervalMs, refreshStatuses, reload]);

  return { swaps, reload };
}
