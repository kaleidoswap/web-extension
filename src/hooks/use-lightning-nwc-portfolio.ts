import { useNodeQuery } from "@/hooks/use-node-query";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import {
  fetchLightningNwcPortfolioSnapshot,
  parseLightningNwcWholeSats,
  LIGHTNING_NWC_PORTFOLIO_CACHE_KEY,
  type LightningNwcPortfolioSnapshot,
} from "@/lib/portfolio/external-lightning";

export interface UseLightningNwcPortfolioOptions {
  enabled?: boolean;
  refreshInterval?: number;
}

export function deriveLightningNwcPortfolioState(
  query: Pick<
    ReturnType<typeof useNodeQuery<LightningNwcPortfolioSnapshot>>,
    "data" | "error" | "isLoading" | "isRefreshing"
  >,
) {
  const lastKnownSnapshot = query.data;
  const freshSnapshot = query.error ? null : lastKnownSnapshot;
  const status = lastKnownSnapshot?.status ?? null;
  const isConnected = Boolean(!query.error && status?.configured && status.connected);
  const parsedBalance = isConnected ? parseLightningNwcWholeSats(freshSnapshot?.balance) : null;
  const hasBalance = isConnected && parsedBalance !== null;
  const balanceSats = hasBalance ? parsedBalance : 0;
  const balanceUnavailable =
    Boolean(query.error) ||
    (isConnected && (Boolean(freshSnapshot?.balanceUnavailable) || parsedBalance === null));

  return {
    status,
    balanceSats,
    hasBalance,
    balanceUnavailable,
    statusUnavailable: Boolean(query.error),
    isConfigured: Boolean(status?.configured),
    isConnected,
  };
}

export function useLightningNwcPortfolio(options: UseLightningNwcPortfolioOptions = {}) {
  const { enabled = true, refreshInterval = 15_000 } = options;
  const query = useNodeQuery(
    () =>
      fetchLightningNwcPortfolioSnapshot({
        getStatus: backgroundApi.lightningNwcGetStatus,
        getBalance: backgroundApi.lightningNwcGetBalance,
      }),
    {
      enabled,
      refreshInterval,
      cacheKey: LIGHTNING_NWC_PORTFOLIO_CACHE_KEY,
    },
  );

  // A rejected refresh can preserve the last-known selection for honest
  // partial-state UI, but it must never keep contributing the cached amount.
  const state = deriveLightningNwcPortfolioState(query);

  return {
    ...state,
    isLoading: query.isLoading,
    isRefreshing: query.isRefreshing,
    error: query.error,
    refetch: query.refetch,
  };
}
