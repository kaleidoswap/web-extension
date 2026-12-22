import { describe, expect, it } from "vitest";

import {
  getWithdrawAmountOverMax,
  ONCHAIN_SEND_FEE_RESERVE_VBYTES,
  withdrawMaxSendableRaw,
} from "@/lib/transfers/withdraw-balance";
import { estimateLiquidSendFeeSat } from "@/lib/transfers/liquid-fees";
import { BTC_ASSET_ID } from "@/types/wallet";

const btc = {
  assetId: BTC_ASSET_ID,
  routeAccount: undefined,
  balanceRaw: 100_000,
  feeRateSatPerVb: 2,
  liquidDrainable: false,
};

describe("max sendable per route", () => {
  it("keeps the on-chain network fee back", () => {
    expect(withdrawMaxSendableRaw({ ...btc, addressType: "bitcoin", routeAccount: "RGB_L1" })).toBe(
      100_000 - ONCHAIN_SEND_FEE_RESERVE_VBYTES * 2,
    );
  });

  it("keeps routing-fee headroom on Lightning, more when Arkade pays via a swap", () => {
    for (const addressType of ["lightning", "lightning-address", "lnurl-pay"] as const) {
      expect(withdrawMaxSendableRaw({ ...btc, addressType, routeAccount: "SPARK" })).toBe(99_000);
      expect(withdrawMaxSendableRaw({ ...btc, addressType, routeAccount: "ARKADE" })).toBe(98_000);
    }
  });

  it("sends the whole balance on direct Spark and Arkade transfers", () => {
    expect(withdrawMaxSendableRaw({ ...btc, addressType: "spark", routeAccount: "SPARK" })).toBe(
      100_000,
    );
    expect(withdrawMaxSendableRaw({ ...btc, addressType: "arkade", routeAccount: "ARKADE" })).toBe(
      100_000,
    );
  });

  it("keeps the Liquid fee back unless the send drains the account", () => {
    expect(withdrawMaxSendableRaw({ ...btc, addressType: "liquid", routeAccount: "LIQUID" })).toBe(
      100_000 - estimateLiquidSendFeeSat(false),
    );
    expect(
      withdrawMaxSendableRaw({
        ...btc,
        addressType: "liquid",
        routeAccount: "LIQUID",
        liquidDrainable: true,
      }),
    ).toBe(100_000);
  });

  it("reserves nothing from an asset balance", () => {
    expect(
      withdrawMaxSendableRaw({
        ...btc,
        assetId: "rgb:asset",
        addressType: "rgb",
        routeAccount: "RGB_L1",
        balanceRaw: 5_000,
      }),
    ).toBe(5_000);
  });

  it("never goes below zero when the fee exceeds the balance", () => {
    expect(
      withdrawMaxSendableRaw({
        ...btc,
        addressType: "bitcoin",
        routeAccount: "RGB",
        balanceRaw: 100,
      }),
    ).toBe(0);
  });
});

describe("Review gate on the max sendable", () => {
  const base = { amountEnterable: true, balanceRaw: 100_000, maxSendableRaw: 99_700 };

  it("warns without blocking between the max and the balance", () => {
    expect(getWithdrawAmountOverMax({ ...base, enteredRaw: 99_701 })).toEqual({
      maxSendableRaw: 99_700,
      blocking: false,
    });
    expect(getWithdrawAmountOverMax({ ...base, enteredRaw: 100_000 })).toEqual({
      maxSendableRaw: 99_700,
      blocking: false,
    });
  });

  it("blocks an amount above the balance and names the max", () => {
    expect(getWithdrawAmountOverMax({ ...base, enteredRaw: 100_001 })).toEqual({
      maxSendableRaw: 99_700,
      blocking: true,
    });
  });

  it("allows the max itself and anything below it", () => {
    expect(getWithdrawAmountOverMax({ ...base, enteredRaw: 99_700 })).toBeNull();
    expect(getWithdrawAmountOverMax({ ...base, enteredRaw: 1 })).toBeNull();
  });

  it("says nothing before an amount is entered", () => {
    expect(getWithdrawAmountOverMax({ ...base, enteredRaw: 0 })).toBeNull();
    expect(getWithdrawAmountOverMax({ ...base, enteredRaw: Number.NaN })).toBeNull();
  });

  it("leaves an empty account to the empty-account notice", () => {
    expect(
      getWithdrawAmountOverMax({ ...base, balanceRaw: 0, maxSendableRaw: 0, enteredRaw: 500 }),
    ).toBeNull();
  });

  it("only warns when the estimated fee would take the whole balance", () => {
    expect(
      getWithdrawAmountOverMax({ ...base, balanceRaw: 100, maxSendableRaw: 0, enteredRaw: 50 }),
    ).toEqual({ maxSendableRaw: 0, blocking: false });
  });

  it("does not check an amount fixed by the invoice", () => {
    expect(
      getWithdrawAmountOverMax({ ...base, amountEnterable: false, enteredRaw: 500_000 }),
    ).toBeNull();
  });
});
