import { describe, expect, it } from "vitest";

import {
  getFilteredBtcAmount,
  shouldShowBtcAssetForProtocolFilter,
} from "@/lib/assets/wallet-filtering";

describe("wallet asset filtering", () => {
  const balances = {
    btcTotal: 109_000,
    btcOnchain: 0,
    btcLightning: 0,
    btcSpark: 10_000,
    btcArkade: 99_000,
    btcLiquid: 0,
  };

  it("hides BTC when an account-native asset filter is selected", () => {
    expect(shouldShowBtcAssetForProtocolFilter("all")).toBe(true);
    expect(shouldShowBtcAssetForProtocolFilter("btc")).toBe(true);
    expect(shouldShowBtcAssetForProtocolFilter("spark")).toBe(false);
    expect(shouldShowBtcAssetForProtocolFilter("arkade")).toBe(false);
    expect(shouldShowBtcAssetForProtocolFilter("rgb")).toBe(false);
  });

  it("scopes BTC amounts to the selected network slice", () => {
    expect(getFilteredBtcAmount("all", balances)).toBe(109_000);
    expect(getFilteredBtcAmount("spark", balances)).toBe(10_000);
    expect(getFilteredBtcAmount("arkade", balances)).toBe(99_000);
  });

  it("uses one selected external Lightning balance for the Lightning slice", () => {
    const withLightning = {
      ...balances,
      btcTotal: 131_222,
      btcLightning: 22_222,
    };

    expect(getFilteredBtcAmount("all", withLightning)).toBe(131_222);
    expect(getFilteredBtcAmount("lightning", withLightning)).toBe(22_222);
  });
});
