import { useMemo } from "react";

import {
  getAccountNetworkUi,
  validateDestinationNetworkCompatibility,
} from "@/lib/wallet/networks";
import { ACCOUNT_META, METHOD_META, type AccountId } from "@/lib/wallet/routing";
import type { ArkadeLightningRouteNote } from "@/lib/intents/arkade-send-route";
import {
  applyArkadeLightningNote,
  applyBalanceConstraints,
  pickRecommendedSendRoute,
  resolveSendRoutes,
  type ResolvedSendRoute,
  type RouteOption,
  type RouteSpendableBalances,
} from "@/lib/transfers/route-resolver";
import type { WithdrawDetectedAddressType } from "@/lib/transfers/execution";
import type { ConnectionMap, WalletAccounts } from "@/lib/wallet/accounts";
import { filterRoutesByDestinationNetwork } from "@/lib/transfers/withdraw-destination-validation";
import { BTC_ASSET_ID } from "@/types/wallet";

interface UseWithdrawRoutingArgs {
  addressType: WithdrawDetectedAddressType;
  destination: string;
  selectedAssetId: string;
  selectedAssetAccount: AccountId | null;
  walletChoice: AccountId;
  isConnected: ConnectionMap;
  accounts: WalletAccounts;
  activeNetwork: AccountId;
  validationError: string | null;
  /** BTC each account would pay this destination from (sats): soft-disables underfunded routes and steers the recommendation. */
  spendableBalancesSats?: RouteSpendableBalances;
  /** Required amount for the send (sats). 0/undefined skips the balance check. */
  requiredAmountSats?: number;
  /**
   * True when destination is a BOLT-11 invoice that does NOT encode an amount
   * (the user must enter the amount). Arkade's Intents swap can't pay those —
   * the solver quotes from the invoice amount — so we hide that route.
   */
  isAmountlessLightningInvoice?: boolean;
  /** Accounts that must not pay this destination (e.g. Arkade into its own boarding address). */
  excludedAccounts?: readonly AccountId[];
  /**
   * What to say about Arkade's Intents route on a Lightning payment. When set,
   * an amountless invoice disables that route with the reason instead of hiding it.
   */
  arkadeLightningNote?: ArkadeLightningRouteNote | null;
}

interface UseWithdrawRoutingResult {
  resolvedRoutes: ReturnType<typeof resolveSendRoutes> & { networkError: string | null };
  availableRouteAccounts: AccountId[];
  recommendedRouteAccount: AccountId | undefined;
  selectedRouteSummary: ResolvedSendRoute | null;
  activeRouteAccount: AccountId | undefined;
  activeRouteAccountState: WalletAccounts[AccountId] | null;
  effectiveValidationError: string | null;
  /** Set when the destination is on a network no route's account is on. */
  destinationNetworkError: string | null;
  activeHeaderNetworkUi: ReturnType<typeof getAccountNetworkUi>;
  routeMethodLabel: string | undefined;
  routeAccountLabel: string | undefined;
}

function isLightningDestination(type: string): boolean {
  return type === "lightning" || type === "lightning-address" || type === "lnurl-pay";
}

export function useWithdrawRouting(args: UseWithdrawRoutingArgs): UseWithdrawRoutingResult {
  const {
    addressType,
    destination,
    selectedAssetId,
    selectedAssetAccount,
    walletChoice,
    isConnected,
    accounts,
    activeNetwork,
    validationError,
    spendableBalancesSats,
    requiredAmountSats,
    isAmountlessLightningInvoice,
    excludedAccounts,
    arkadeLightningNote,
  } = args;

  // Cross-chain (EVM/Solana) destinations are handled by the dedicated Orchestra
  // panel, never by the standard send-route resolver — treat them as "invalid"
  // here so this hook's narrower DestinationKind union stays satisfied.
  const routingAddressType = addressType === "crosschain" ? "invalid" : addressType;

  const resolvedRoutes = useMemo(() => {
    const base = resolveSendRoutes({
      destinationType: routingAddressType,
      selectedAssetId,
      accounts: isConnected,
    });

    // Hide routes whose account is on a different network than the destination;
    // when none is left, the network error explains why.
    const { routes: networkCompatibleRoutes, networkError } = filterRoutesByDestinationNetwork({
      routes: base.routes,
      destination,
      addressType: routingAddressType,
      getAccountNetwork: (account) => accounts[account]?.network,
    });

    // Arkade's Intents swap is quoted from the invoice amount, so it cannot
    // pay an amountless ("0-sat") invoice. Hide that route when there is none.
    const protocolCompatibleRoutes = (
      isAmountlessLightningInvoice && !arkadeLightningNote
        ? networkCompatibleRoutes.filter((route) => route.account !== "ARKADE")
        : networkCompatibleRoutes
    ).filter((route) => !excludedAccounts?.includes(route.account));

    const balancedRoutes =
      spendableBalancesSats && requiredAmountSats
        ? applyBalanceConstraints({
            routes: protocolCompatibleRoutes,
            balances: spendableBalancesSats,
            requiredAmountSats,
          })
        : protocolCompatibleRoutes;
    const finalRoutes = isLightningDestination(routingAddressType)
      ? applyArkadeLightningNote(balancedRoutes, arkadeLightningNote)
      : balancedRoutes;

    // The balances are BTC: they say nothing about an asset send's funds.
    const nextRecommended = pickRecommendedSendRoute(
      finalRoutes,
      selectedAssetId === BTC_ASSET_ID ? spendableBalancesSats : undefined,
    );
    const routesWithRecommendation: RouteOption[] = finalRoutes.map((r) => ({
      ...r,
      recommended: r === nextRecommended,
    }));
    return {
      routes: routesWithRecommendation,
      recommended: routesWithRecommendation.find((r) => r.recommended),
      networkError,
    };
  }, [
    destination,
    selectedAssetId,
    isConnected,
    accounts,
    spendableBalancesSats,
    requiredAmountSats,
    isAmountlessLightningInvoice,
    arkadeLightningNote,
    routingAddressType,
    excludedAccounts,
  ]);

  const availableRouteAccounts = useMemo<AccountId[]>(
    () => resolvedRoutes.routes.map((route) => route.account),
    [resolvedRoutes.routes],
  );

  const selectedRouteSummary = useMemo<ResolvedSendRoute | null>(() => {
    const preferredAccount =
      selectedAssetId !== BTC_ASSET_ID ? (selectedAssetAccount ?? "RGB") : walletChoice;
    const selected =
      resolvedRoutes.routes.find((route) => route.account === preferredAccount) ??
      resolvedRoutes.recommended ??
      resolvedRoutes.routes[0];
    if (!selected) return null;
    return { ...selected, protocol: selected.account };
  }, [resolvedRoutes, selectedAssetId, selectedAssetAccount, walletChoice]);

  const activeRouteAccount = selectedRouteSummary?.account;
  const activeRouteAccountState = activeRouteAccount ? accounts[activeRouteAccount] : null;

  const networkCompatibilityError = useMemo(() => {
    if (!activeRouteAccountState) return null;
    return validateDestinationNetworkCompatibility({
      destination,
      addressType: routingAddressType,
      accountNetwork: activeRouteAccountState.network,
    });
  }, [activeRouteAccountState, destination, routingAddressType]);

  const destinationNetworkError = networkCompatibilityError ?? resolvedRoutes.networkError;

  return {
    resolvedRoutes,
    availableRouteAccounts,
    recommendedRouteAccount: resolvedRoutes.recommended?.account,
    selectedRouteSummary,
    activeRouteAccount,
    activeRouteAccountState,
    effectiveValidationError: destinationNetworkError ?? validationError,
    destinationNetworkError,
    activeHeaderNetworkUi: getAccountNetworkUi(accounts[activeNetwork].network),
    routeMethodLabel: selectedRouteSummary
      ? METHOD_META[selectedRouteSummary.method].label
      : undefined,
    routeAccountLabel: activeRouteAccount ? ACCOUNT_META[activeRouteAccount].title : undefined,
  };
}
