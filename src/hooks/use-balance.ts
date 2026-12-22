/**
 * useBalance - Focused hook for balance data
 *
 * Hook-based balance/asset fetching. Provides refetch for post-action refresh.
 *
 * Usage:
 *   const { lightningBalance, onchainBalance, refetch } = useBalance()
 *   // After sending: await refetch()
 */

import { useCallback, useMemo } from "react";
import { useNodeQuery, type UseNodeQueryOptions } from "./use-node-query";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { useWalletStore } from "@/store/wallet-store";
import { getOnchainBalance, getLightningBalance } from "./use-node-data";
import { getRgbBalanceCacheKey } from "@/lib/dashboard-network-summary";

export interface BalanceData {
  /** Lightning balance in sats */
  lightningBalance: number;
  /** Confirmed on-chain balance in sats */
  onchainBalance: number;
  /** Total BTC balance (lightning + onchain) in sats */
  totalBalance: number;
}

export function useBalance(options: UseNodeQueryOptions = {}) {
  const { enabled = true, refreshInterval = 0, showLoadingOnRefetch = false } = options;
  const rlnConnected = useWalletStore((s) => s.accounts.RGB.connected);
  const rgbL1Connected = useWalletStore((s) => s.accounts.RGB_L1.connected);
  const sparkConnected = useWalletStore((s) => s.accounts.SPARK.connected);
  const arkadeConnected = useWalletStore((s) => s.accounts.ARKADE.connected);
  const liquidConnected = useWalletStore((s) => s.accounts.LIQUID.connected);
  // The on-chain RGB BTC balance comes from whichever RGB backing is live —
  // node-backed RGB_LN, or node-less RGB_L1 (the background resolves "RGB_LN" →
  // RGB_L1 when only L1 is up). Lightning balance stays RGB_LN-only.
  const rgbAnyConnected = rlnConnected || rgbL1Connected;
  const rgbBalanceProtocol = rlnConnected ? "RGB_LN" : "RGB_L1";

  const rgbNodeInfo = useNodeQuery(() => backgroundApi.getNodeInfo("RGB_LN"), {
    enabled: enabled && rlnConnected,
    refreshInterval,
    showLoadingOnRefetch,
    cacheKey: "node-info:RGB",
  });

  const rgbOnchain = useNodeQuery(() => backgroundApi.getOnchainBalance(rgbBalanceProtocol), {
    enabled: enabled && rgbAnyConnected,
    refreshInterval,
    showLoadingOnRefetch,
    cacheKey: getRgbBalanceCacheKey(rlnConnected ? "RGB" : "RGB_L1"),
  });

  const sparkOnchain = useNodeQuery(() => backgroundApi.getOnchainBalance("SPARK"), {
    enabled: enabled && sparkConnected,
    refreshInterval,
    showLoadingOnRefetch,
    cacheKey: "balance:onchain:SPARK",
  });

  const arkadeOnchain = useNodeQuery(() => backgroundApi.getOnchainBalance("ARKADE"), {
    enabled: enabled && arkadeConnected,
    refreshInterval,
    showLoadingOnRefetch,
    cacheKey: "balance:onchain:ARKADE",
  });

  // L-BTC on Liquid — counted as on-chain BTC alongside Spark/Arkade.
  const liquidOnchain = useNodeQuery(() => backgroundApi.getOnchainBalance("LIQUID"), {
    enabled: enabled && liquidConnected,
    refreshInterval,
    showLoadingOnRefetch,
    cacheKey: "balance:onchain:LIQUID",
  });

  const rgbLightningBalance = getLightningBalance(rgbNodeInfo.data).localSat;
  const rgbOnchainBalance = getOnchainBalance(rgbOnchain.data).confirmedSat;
  const sparkBalance = getOnchainBalance(sparkOnchain.data).confirmedSat;
  const arkadeBalance = getOnchainBalance(arkadeOnchain.data).confirmedSat;
  const liquidBalance = getOnchainBalance(liquidOnchain.data).confirmedSat;

  const lightningBalance = rgbLightningBalance;
  const onchainBalance = rgbOnchainBalance + sparkBalance + arkadeBalance + liquidBalance;
  const totalBalance =
    rgbLightningBalance + rgbOnchainBalance + sparkBalance + arkadeBalance + liquidBalance;

  const refetchRgbNodeInfo = rgbNodeInfo.refetch;
  const refetchRgbOnchain = rgbOnchain.refetch;
  const refetchSparkOnchain = sparkOnchain.refetch;
  const refetchArkadeOnchain = arkadeOnchain.refetch;
  const refetchLiquidOnchain = liquidOnchain.refetch;
  const refetch = useCallback(async () => {
    await Promise.all([
      refetchRgbNodeInfo(),
      refetchRgbOnchain(),
      refetchSparkOnchain(),
      refetchArkadeOnchain(),
      refetchLiquidOnchain(),
    ]);
  }, [
    refetchRgbNodeInfo,
    refetchRgbOnchain,
    refetchSparkOnchain,
    refetchArkadeOnchain,
    refetchLiquidOnchain,
  ]);

  const balanceData: BalanceData = useMemo(
    () => ({
      lightningBalance,
      onchainBalance,
      totalBalance,
    }),
    [lightningBalance, onchainBalance, totalBalance],
  );

  return {
    ...balanceData,
    isLoading:
      rgbNodeInfo.isLoading ||
      rgbOnchain.isLoading ||
      sparkOnchain.isLoading ||
      arkadeOnchain.isLoading ||
      liquidOnchain.isLoading,
    isRefreshing:
      rgbNodeInfo.isRefreshing ||
      rgbOnchain.isRefreshing ||
      sparkOnchain.isRefreshing ||
      arkadeOnchain.isRefreshing ||
      liquidOnchain.isRefreshing,
    error:
      rgbNodeInfo.error ||
      rgbOnchain.error ||
      sparkOnchain.error ||
      arkadeOnchain.error ||
      liquidOnchain.error,
    refetch,
  };
}

export function useAssets(options: UseNodeQueryOptions = {}) {
  const assetsQuery = useNodeQuery(() => backgroundApi.listAssets(), options);

  const assets = useMemo(() => {
    if (!Array.isArray(assetsQuery.data)) return [];
    return assetsQuery.data;
  }, [assetsQuery.data]);

  return {
    assets,
    isLoading: assetsQuery.isLoading,
    isRefreshing: assetsQuery.isRefreshing,
    error: assetsQuery.error,
    refetch: assetsQuery.refetch,
  };
}
