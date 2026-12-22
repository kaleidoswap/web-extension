/**
 * useNodeData - Dashboard-level composition hook
 *
 * Bundles all the data fetches the dashboard needs into one hook,
 * using useNodeQuery internally. Each query has independent
 * loading/error states.
 *
 * Each protocol query is gated on the specific protocol's connection
 * status to avoid flooding the console with "Not connected" / "Failed
 * to fetch" errors when only one of the two protocols is active.
 *
 * Usage:
 *   const { nodeInfo, btcBalance, refetchAll, isInitialLoading } = useNodeData()
 *
 * Asset inventory intentionally does NOT live here — the store's
 * loadAssets() (assets.slice) is the single asset pipeline. A previous
 * listAllAssets() query in this hook duplicated every protocol's asset
 * fetch on each mount/refresh, unused by any consumer.
 */

import { useCallback, useMemo } from "react";
import { useNodeQuery, type UseNodeQueryOptions } from "./use-node-query";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { OnchainBalance, NodeInfoResponse } from "@/lib/runtime/background-api-protocol";
import { getLightningSpendableBalanceSat } from "@/lib/wallet/node-info";
import { getRgbBalanceCacheKey } from "@/lib/dashboard-network-summary";
import { ARKADE_BALANCE_CACHE_KEY } from "./use-arkade-spendable-sats";

export interface UseNodeDataOptions {
  /** Whether all queries should execute */
  enabled?: boolean;
  /** Auto-poll interval in ms (default: 30000 = 30s) */
  refreshInterval?: number;
}

export function useNodeData(options: UseNodeDataOptions = {}) {
  const { enabled = true, refreshInterval = 30_000 } = options;

  // Per-protocol connection gates
  const isRgbConnected = useWalletStore((s) => s.accounts.RGB.connected);
  const isRgbL1Connected = useWalletStore((s) => s.accounts.RGB_L1.connected);
  const isSparkConnected = useWalletStore((s) => s.accounts.SPARK.connected);
  const isArkadeConnected = useWalletStore((s) => s.accounts.ARKADE.connected);
  const isLiquidConnected = useWalletStore((s) => s.accounts.LIQUID.connected);
  const isBarkConnected = useWalletStore((s) => s.accounts.BARK.connected);
  const makeOpts = useCallback(
    (gate: boolean, cacheKey: string, staleTimeMs?: number): UseNodeQueryOptions => ({
      enabled: enabled && gate,
      refreshInterval,
      cacheKey,
      staleTimeMs,
    }),
    [enabled, refreshInterval],
  );

  // RGB-specific queries
  const rgbNodeInfo = useNodeQuery(
    () => backgroundApi.getNodeInfo("RGB_LN"),
    useMemo(() => makeOpts(isRgbConnected, "node-info:RGB"), [isRgbConnected, makeOpts]),
  );

  const btcBalanceRgbLn = useNodeQuery(
    () => backgroundApi.getOnchainBalance("RGB_LN"),
    useMemo(
      () => makeOpts(isRgbConnected, getRgbBalanceCacheKey("RGB")),
      [isRgbConnected, makeOpts],
    ),
  );

  const btcBalanceRgbL1 = useNodeQuery(
    () => backgroundApi.getOnchainBalance("RGB_L1"),
    useMemo(
      () => makeOpts(isRgbL1Connected, getRgbBalanceCacheKey("RGB_L1")),
      [isRgbL1Connected, makeOpts],
    ),
  );
  const btcBalanceRgb = isRgbConnected ? btcBalanceRgbLn : btcBalanceRgbL1;

  // Channels are an RGB-node concept — only fetch when RGB is connected
  const channels = useNodeQuery(
    () => backgroundApi.listChannels("RGB_LN"),
    useMemo(() => makeOpts(isRgbConnected, "channels:RGB"), [isRgbConnected, makeOpts]),
  );

  // Spark-specific queries
  const sparkNodeInfo = useNodeQuery(
    () => backgroundApi.getNodeInfo("SPARK"),
    useMemo(() => makeOpts(isSparkConnected, "node-info:SPARK"), [isSparkConnected, makeOpts]),
  );

  const btcBalanceSpark = useNodeQuery(
    () => backgroundApi.getOnchainBalance("SPARK"),
    useMemo(
      () => makeOpts(isSparkConnected, "balance:onchain:SPARK"),
      [isSparkConnected, makeOpts],
    ),
  );

  // Arkade-specific queries
  const arkadeNodeInfo = useNodeQuery(
    () => backgroundApi.getNodeInfo("ARKADE"),
    useMemo(() => makeOpts(isArkadeConnected, "node-info:ARKADE"), [isArkadeConnected, makeOpts]),
  );

  const btcBalanceArkade = useNodeQuery(
    () => backgroundApi.getOnchainBalance("ARKADE"),
    useMemo(
      () => makeOpts(isArkadeConnected, ARKADE_BALANCE_CACHE_KEY),
      [isArkadeConnected, makeOpts],
    ),
  );

  // Liquid L-BTC — surfaced as "BTC on Liquid" in the unified BTC view.
  const btcBalanceLiquid = useNodeQuery(
    () => backgroundApi.getOnchainBalance("LIQUID"),
    useMemo(
      () => makeOpts(isLiquidConnected, "balance:onchain:LIQUID"),
      [isLiquidConnected, makeOpts],
    ),
  );

  // bark VTXO balance. The handler syncs before reading, so this is the
  // dashboard's live view of the account rather than the last alarm's.
  const btcBalanceBark = useNodeQuery(
    () => backgroundApi.getOnchainBalance("BARK"),
    useMemo(() => makeOpts(isBarkConnected, "balance:onchain:BARK"), [isBarkConnected, makeOpts]),
  );

  // Batch refetch
  const refetchRgbNodeInfo = rgbNodeInfo.refetch;
  const refetchBtcBalanceRgbLn = btcBalanceRgbLn.refetch;
  const refetchBtcBalanceRgbL1 = btcBalanceRgbL1.refetch;
  const refetchSparkNodeInfo = sparkNodeInfo.refetch;
  const refetchBtcBalanceSpark = btcBalanceSpark.refetch;
  const refetchArkadeNodeInfo = arkadeNodeInfo.refetch;
  const refetchBtcBalanceArkade = btcBalanceArkade.refetch;
  const refetchBtcBalanceLiquid = btcBalanceLiquid.refetch;
  const refetchBtcBalanceBark = btcBalanceBark.refetch;
  const refetchChannels = channels.refetch;
  const refetchAll = useCallback(async () => {
    await Promise.all([
      refetchRgbNodeInfo(),
      refetchBtcBalanceRgbLn(),
      refetchBtcBalanceRgbL1(),
      refetchSparkNodeInfo(),
      refetchBtcBalanceSpark(),
      refetchArkadeNodeInfo(),
      refetchBtcBalanceArkade(),
      refetchBtcBalanceLiquid(),
      refetchBtcBalanceBark(),
      refetchChannels(),
    ]);
  }, [
    refetchRgbNodeInfo,
    refetchBtcBalanceRgbLn,
    refetchBtcBalanceRgbL1,
    refetchSparkNodeInfo,
    refetchBtcBalanceSpark,
    refetchArkadeNodeInfo,
    refetchBtcBalanceArkade,
    refetchBtcBalanceLiquid,
    refetchBtcBalanceBark,
    refetchChannels,
  ]);

  // Aggregate loading state
  const isInitialLoading =
    rgbNodeInfo.isLoading &&
    btcBalanceRgb.isLoading &&
    sparkNodeInfo.isLoading &&
    btcBalanceSpark.isLoading &&
    arkadeNodeInfo.isLoading &&
    btcBalanceArkade.isLoading;
  const isRefreshing =
    rgbNodeInfo.isRefreshing ||
    btcBalanceRgb.isRefreshing ||
    sparkNodeInfo.isRefreshing ||
    btcBalanceSpark.isRefreshing ||
    arkadeNodeInfo.isRefreshing ||
    btcBalanceArkade.isRefreshing ||
    btcBalanceLiquid.isRefreshing;

  return {
    rgbNodeInfo,
    btcBalanceRgb,
    btcBalanceRgbLn,
    btcBalanceRgbL1,
    sparkNodeInfo,
    btcBalanceSpark,
    arkadeNodeInfo,
    btcBalanceArkade,
    btcBalanceBark,
    btcBalanceLiquid,
    channels,
    refetchAll,
    isInitialLoading,
    isRefreshing,
  };
}

// Re-export for convenience
export type { UseNodeQueryResult } from "./use-node-query";

/**
 * Helper: get onchain balance from adapter response
 */
export function getOnchainBalance(obj: OnchainBalance | undefined | null): {
  confirmedSat: number;
  unconfirmedSat: number;
  totalSat: number;
  lockedSat: number;
  coloredSat: number;
  coloredUnconfirmedSat: number;
} {
  return {
    confirmedSat: obj?.confirmed ?? 0,
    unconfirmedSat: obj?.unconfirmed ?? 0,
    totalSat: obj?.total ?? obj?.confirmed ?? 0,
    lockedSat: obj?.locked ?? 0,
    coloredSat: obj?.colored ?? 0,
    coloredUnconfirmedSat: obj?.coloredUnconfirmed ?? 0,
  };
}

/**
 * Confirmed on-chain Bitcoin balance for the dashboard and BTC card:
 * confirmed vanilla sats plus confirmed RGB colored UTXO sats.
 * Unconfirmed sats are surfaced separately as pending.
 */
export function getDashboardOnchainBtcBalance(obj: OnchainBalance | undefined | null): number {
  const { confirmedSat, coloredSat } = getOnchainBalance(obj);
  return confirmedSat + coloredSat;
}

/**
 * Unconfirmed (pending) on-chain Bitcoin sats the wallet is about to receive.
 * RGB colored sats are left out: they are pinned to the UTXOs hosting RGB
 * allocations, so they are not Bitcoin on its way (the breakdown shows them
 * on the colored row).
 */
export function getDashboardOnchainBtcPendingBalance(
  obj: OnchainBalance | undefined | null,
): number {
  return getOnchainBalance(obj).unconfirmedSat;
}

/**
 * Helper: get lightning balance from nodeInfo response
 */
export function getLightningBalance(nodeInfo: NodeInfoResponse | undefined | null): {
  localSat: number;
  numChannels: number;
  numPeers: number;
} {
  return {
    localSat: getLightningSpendableBalanceSat(nodeInfo),
    numChannels: nodeInfo?.num_channels ?? 0,
    numPeers: nodeInfo?.num_peers ?? 0,
  };
}
