import type { WithdrawDetectedAddressType } from "@/lib/transfers/execution";
import type { RouteOption } from "@/lib/transfers/route-resolver";
import {
  validateDestinationNetworkCompatibility,
  type WalletAccountNetwork,
} from "@/lib/wallet/networks";
import type { AccountId } from "@/lib/wallet/routing";
import { BTC_ASSET_ID } from "@/types/wallet";

type NetworkCheckedAddressType = Parameters<
  typeof validateDestinationNetworkCompatibility
>[0]["addressType"];

/**
 * Drop routes whose account is on a different network than the destination.
 * When that drops every route, `networkError` explains why nothing can pay.
 */
export function filterRoutesByDestinationNetwork<R extends Pick<RouteOption, "account">>(args: {
  routes: R[];
  destination: string;
  addressType: NetworkCheckedAddressType;
  getAccountNetwork: (account: AccountId) => WalletAccountNetwork | undefined;
}): { routes: R[]; networkError: string | null } {
  const { routes, destination, addressType, getAccountNetwork } = args;
  let firstError: string | null = null;
  const compatible = routes.filter((route) => {
    const accountNetwork = getAccountNetwork(route.account);
    if (!accountNetwork) return true;
    const error = validateDestinationNetworkCompatibility({
      destination,
      addressType,
      accountNetwork,
    });
    if (error) firstError ??= error;
    return !error;
  });
  return { routes: compatible, networkError: compatible.length === 0 ? firstError : null };
}

/** Any validation message except an informational `Warning:` blocks Review. */
export function isBlockingWithdrawValidationError(error: string | null | undefined): boolean {
  return Boolean(error) && !error!.startsWith("Warning:");
}

/**
 * Whether the send must go through the route picker. BTC sends pick their
 * paying account there; asset sends resolve the account from the asset.
 */
export function withdrawRequiresActiveRoute(
  selectedAssetId: string,
  addressType: WithdrawDetectedAddressType,
): boolean {
  return selectedAssetId === BTC_ASSET_ID && addressType !== "rgb" && addressType !== "crosschain";
}

export function hasActiveWithdrawRoute(routes: Pick<RouteOption, "disabled">[]): boolean {
  return routes.some((route) => !route.disabled);
}

/**
 * The address type shown in the destination field's "Detected" line. A
 * destination on the wrong network is not usable, so it is not reported as
 * detected while its network error is shown.
 */
export function getWithdrawDisplayedAddressType(
  addressType: WithdrawDetectedAddressType,
  destinationNetworkError: string | null,
): WithdrawDetectedAddressType {
  return destinationNetworkError ? "unknown" : addressType;
}
