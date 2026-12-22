/**
 * The spendable Arkade balance in sats, from the same query (and cache key)
 * the Dashboard and Send use — so Receive's Intents panel can never show a
 * different "Arkade balance" than Send does.
 */

import { useMemo } from "react";
import { useNodeQuery } from "./use-node-query";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";

export const ARKADE_BALANCE_CACHE_KEY = "balance:onchain:ARKADE";

export function useArkadeSpendableSats(enabled = true): number | undefined {
  const isArkadeConnected = useWalletStore((s) => s.accounts.ARKADE.connected);
  const query = useNodeQuery(
    () => backgroundApi.getOnchainBalance("ARKADE"),
    useMemo(
      () => ({
        enabled: enabled && isArkadeConnected,
        refreshInterval: 30_000,
        cacheKey: ARKADE_BALANCE_CACHE_KEY,
      }),
      [enabled, isArkadeConnected],
    ),
  );
  if (!query.data) return undefined;
  // Same reading as use-node-data getOnchainBalance(...).confirmedSat.
  return query.data.confirmed ?? 0;
}
