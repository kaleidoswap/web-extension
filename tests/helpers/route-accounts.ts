import type { RouteResolverAccounts } from "@/lib/transfers/route-resolver";

/**
 * A complete `RouteResolverAccounts` from the subset a test actually cares about.
 *
 * Fixtures used to write these as inline literals naming only the accounts under
 * test. That compiled for as long as nobody type-checked `tests/`, and it meant
 * every account added to the interface — `RGB_L1` and `LIQUID` both arrived after
 * these tests were written — left them describing a wallet shape that cannot
 * exist, without a word of complaint.
 *
 * Unlisted accounts default to disconnected, so a test states only what it is
 * about and adding a sixth account is a one-line change here rather than a sweep
 * across four spec files.
 */
export function routeAccounts(
  connected: Partial<RouteResolverAccounts> = {},
): RouteResolverAccounts {
  return {
    RGB: false,
    RGB_L1: false,
    SPARK: false,
    ARKADE: false,
    BARK: false,
    LIQUID: false,
    ...connected,
  };
}
