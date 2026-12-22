import { describe, expect, it } from "vitest";

import {
  filterRoutesByDestinationNetwork,
  getWithdrawDisplayedAddressType,
  hasActiveWithdrawRoute,
  isBlockingWithdrawValidationError,
  withdrawRequiresActiveRoute,
} from "@/lib/transfers/withdraw-destination-validation";
import type { WalletAccountNetwork } from "@/lib/wallet/networks";
import type { AccountId } from "@/lib/wallet/routing";
import { BTC_ASSET_ID } from "@/types/wallet";

const MAINNET_ADDRESS = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
const SIGNET_ADDRESS = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";

function networks(map: Partial<Record<AccountId, WalletAccountNetwork>>) {
  return (account: AccountId) => map[account];
}

describe("filterRoutesByDestinationNetwork", () => {
  const routes = [{ account: "RGB" as const }, { account: "SPARK" as const }];

  it("explains why nothing can pay a mainnet address from test-network accounts", () => {
    const result = filterRoutesByDestinationNetwork({
      routes,
      destination: MAINNET_ADDRESS,
      addressType: "bitcoin",
      getAccountNetwork: networks({ RGB: "signet", SPARK: "regtest" }),
    });
    expect(result.routes).toEqual([]);
    expect(result.networkError).toBe(
      "Error: This destination is mainnet, but the selected account is on Mutinynet.",
    );
  });

  it("keeps compatible routes without an error", () => {
    const result = filterRoutesByDestinationNetwork({
      routes,
      destination: SIGNET_ADDRESS,
      addressType: "bitcoin",
      getAccountNetwork: networks({ RGB: "signet", SPARK: "mainnet" }),
    });
    expect(result.routes).toEqual([{ account: "RGB" }]);
    expect(result.networkError).toBeNull();
  });

  it("keeps routes whose account network is unknown", () => {
    const result = filterRoutesByDestinationNetwork({
      routes,
      destination: MAINNET_ADDRESS,
      addressType: "bitcoin",
      getAccountNetwork: networks({ RGB: "signet" }),
    });
    expect(result.routes).toEqual([{ account: "SPARK" }]);
    expect(result.networkError).toBeNull();
  });

  it("reports no error when there were no routes to begin with", () => {
    const result = filterRoutesByDestinationNetwork({
      routes: [],
      destination: MAINNET_ADDRESS,
      addressType: "bitcoin",
      getAccountNetwork: networks({}),
    });
    expect(result.networkError).toBeNull();
  });
});

describe("isBlockingWithdrawValidationError", () => {
  it("blocks on any error that is not a warning", () => {
    expect(isBlockingWithdrawValidationError("Error: Spark wallet is not connected.")).toBe(true);
    expect(isBlockingWithdrawValidationError("Invalid address format.")).toBe(true);
    expect(isBlockingWithdrawValidationError("Warning: No RGB assets available to send.")).toBe(
      false,
    );
    expect(isBlockingWithdrawValidationError(null)).toBe(false);
    expect(isBlockingWithdrawValidationError("")).toBe(false);
  });
});

describe("send route requirement", () => {
  it("requires an active route for BTC sends only", () => {
    expect(withdrawRequiresActiveRoute(BTC_ASSET_ID, "bitcoin")).toBe(true);
    expect(withdrawRequiresActiveRoute(BTC_ASSET_ID, "lightning")).toBe(true);
    expect(withdrawRequiresActiveRoute(BTC_ASSET_ID, "rgb")).toBe(false);
    expect(withdrawRequiresActiveRoute("rgb:asset", "spark")).toBe(false);
  });

  it("treats a route list with only disabled routes as having no active route", () => {
    expect(hasActiveWithdrawRoute([])).toBe(false);
    expect(hasActiveWithdrawRoute([{ disabled: true }])).toBe(false);
    expect(hasActiveWithdrawRoute([{ disabled: true }, {}])).toBe(true);
  });
});

describe("getWithdrawDisplayedAddressType", () => {
  it("does not report a wrong-network destination as detected", () => {
    expect(getWithdrawDisplayedAddressType("bitcoin", "Error: This destination is mainnet")).toBe(
      "unknown",
    );
    expect(getWithdrawDisplayedAddressType("bitcoin", null)).toBe("bitcoin");
  });
});
