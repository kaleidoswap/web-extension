import { useCallback, useEffect, useState } from "react";

import {
  listArkadeIntentsSwaps,
  type ArkadeIntentsSwapView,
} from "@/lib/runtime/background-api-protocol";

/**
 * Every corridor swap on record. A read failure yields an empty list: the
 * banner and the Activity section are hints, not the source of truth, and
 * must never block the screen they sit on.
 */
export function useArkadeIntentsSwaps(): {
  swaps: ArkadeIntentsSwapView[];
  reload: () => Promise<void>;
} {
  const [swaps, setSwaps] = useState<ArkadeIntentsSwapView[]>([]);
  const reload = useCallback(async () => {
    try {
      const { swaps: all } = await listArkadeIntentsSwaps();
      setSwaps(all);
    } catch {
      setSwaps([]);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { swaps, reload };
}
