import { estimateLiquidSendFeeSat } from "@/lib/transfers/liquid-fees";
import { describe, expect, it } from "vitest";
import {
  withdrawBalanceUnitLabel,
  withdrawMaxFeeReserveSat,
} from "@/lib/transfers/withdraw-balance";
import { formatRawAmount } from "@/lib/assets/amounts";

// The Send screen's balance card prints formatRawAmount(balance, precision) +
// this label. BTC balances are sats at precision 0.
describe("withdrawBalanceUnitLabel", () => {
  it("labels a BTC balance in sats, not with the BTC ticker", () => {
    const label = withdrawBalanceUnitLabel("BTC", "BTC");
    expect(`${formatRawAmount(350_000, 0)} ${label}`).toBe("350,000 sats");
  });

  it("keeps the ticker of every other asset", () => {
    expect(withdrawBalanceUnitLabel("rgb:usdt", "USDT")).toBe("USDT");
    expect(withdrawBalanceUnitLabel("lbtc-asset", undefined)).toBeUndefined();
  });
});

describe("withdrawMaxFeeReserveSat", () => {
  const base = { assetId: "BTC", balanceSat: 100_000, feeRateSatPerVb: 2 };

  it("reserves the on-chain fee for bitcoin and rgb sends", () => {
    for (const addressType of ["bitcoin", "rgb"] as const) {
      expect(withdrawMaxFeeReserveSat({ ...base, addressType, routeAccount: "RGB" })).toBe(300);
    }
  });

  it("reserves lwk's own fee for a Liquid send, whatever the Bitcoin rate is", () => {
    // Liquid executes at lwk's default 100 sat/kvB; the Bitcoin presets
    // this screen offers have nothing to do with what the send will cost.
    for (const feeRateSatPerVb of [1, 2, 50]) {
      expect(
        withdrawMaxFeeReserveSat({
          ...base,
          feeRateSatPerVb,
          addressType: "liquid",
          routeAccount: "LIQUID",
        }),
      ).toBe(estimateLiquidSendFeeSat(false));
    }
  });

  it("reserves a routing-fee floor for Lightning sends", () => {
    expect(
      withdrawMaxFeeReserveSat({ ...base, addressType: "lnurl-pay", routeAccount: "RGB" }),
    ).toBe(1_000);
    expect(
      withdrawMaxFeeReserveSat({
        ...base,
        balanceSat: 500,
        addressType: "lightning-address",
        routeAccount: "SPARK",
      }),
    ).toBe(10);
  });

  it("reserves the swap spread for Arkade Lightning sends", () => {
    expect(
      withdrawMaxFeeReserveSat({ ...base, addressType: "lightning", routeAccount: "ARKADE" }),
    ).toBe(2_000);
  });

  it("reserves nothing for direct transfers or assets", () => {
    expect(withdrawMaxFeeReserveSat({ ...base, addressType: "spark", routeAccount: "SPARK" })).toBe(
      0,
    );
    expect(
      withdrawMaxFeeReserveSat({ ...base, addressType: "bitcoin", routeAccount: "ARKADE" }),
    ).toBe(0);
    expect(
      withdrawMaxFeeReserveSat({
        ...base,
        assetId: "rgb:usdt",
        addressType: "bitcoin",
        routeAccount: "RGB",
      }),
    ).toBe(0);
  });
});
