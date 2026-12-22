import { describe, expect, it } from "vitest";

import {
  ARKADE_DEFAULT_DUST_SAT,
  arkadeAmountIssueMessage,
  arkadeDustSat,
  arkadeSendKind,
  getArkadeAmountIssue,
  isOwnArkadeBoardingAddress,
  resolveSendReviewFee,
  sendReviewAmounts,
} from "@/lib/transfers/send-review-fee";
import {
  pickRecommendedSendRoute,
  sendRouteBalancesForDestination,
  type RouteOption,
} from "@/lib/transfers/route-resolver";
import { validateWithdrawReview } from "@/lib/transfers/withdraw-execution";

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key} ${JSON.stringify(options)}` : key;

describe("Arkade dust", () => {
  it("falls back to 330 sats until the operator's dust is read", () => {
    expect(arkadeDustSat(undefined)).toBe(ARKADE_DEFAULT_DUST_SAT);
    expect(arkadeDustSat(0)).toBe(330);
    expect(arkadeDustSat(546)).toBe(546);
  });

  it("knows which sends are Arkade's", () => {
    expect(arkadeSendKind({ addressType: "arkade", routeAccount: "ARKADE", assetId: "BTC" })).toBe(
      "transfer",
    );
    expect(arkadeSendKind({ addressType: "bitcoin", routeAccount: "ARKADE", assetId: "BTC" })).toBe(
      "offboard",
    );
    expect(arkadeSendKind({ addressType: "bitcoin", routeAccount: "RGB", assetId: "BTC" })).toBe(
      null,
    );
    expect(arkadeSendKind({ addressType: "arkade", routeAccount: "ARKADE", assetId: "tok" })).toBe(
      null,
    );
  });

  it("refuses an amount below dust, and an exit whose output falls below it after the fee", () => {
    expect(getArkadeAmountIssue({ kind: "transfer", amountSat: 329, dustSat: 330 })).toEqual({
      reason: "below-dust",
      dustSat: 330,
    });
    expect(getArkadeAmountIssue({ kind: "transfer", amountSat: 330, dustSat: 330 })).toBeNull();
    expect(getArkadeAmountIssue({ kind: "transfer", amountSat: 0, dustSat: 330 })).toBeNull();
    expect(getArkadeAmountIssue({ kind: null, amountSat: 10, dustSat: 330 })).toBeNull();
    expect(
      getArkadeAmountIssue({ kind: "offboard", amountSat: 500, dustSat: 330, offboardFeeSat: 200 }),
    ).toEqual({ reason: "below-dust-after-fee", dustSat: 330, feeSat: 200 });
    expect(
      getArkadeAmountIssue({ kind: "offboard", amountSat: 600, dustSat: 330, offboardFeeSat: 200 }),
    ).toBeNull();
  });

  it("explains the refusal", () => {
    expect(arkadeAmountIssueMessage({ reason: "below-dust", dustSat: 330 }, t)).toContain(
      "walletUx.arkadeBelowDust",
    );
  });

  it("blocks the review below dust for an Ark transfer and an offboard", () => {
    const base = {
      enteredAssetAmountRaw: 0,
      selectedAssetId: "BTC",
      assetBalance: 10_000,
      maxRgbLightningCapacityMsat: 0,
      formatAvailableBalance: String,
      t,
    };
    expect(
      validateWithdrawReview({
        ...base,
        addressType: "arkade",
        enteredBtcAmountSats: 100,
        route: { account: "ARKADE" },
      })?.title,
    ).toBe("walletUx.amountTooSmall");
    expect(
      validateWithdrawReview({
        ...base,
        addressType: "bitcoin",
        enteredBtcAmountSats: 400,
        route: { account: "ARKADE" },
        arkade: { dustSat: 330, offboardFeeSat: 100 },
      })?.title,
    ).toBe("walletUx.amountTooSmall");
    expect(
      validateWithdrawReview({
        ...base,
        addressType: "bitcoin",
        enteredBtcAmountSats: 400,
        route: { account: "RGB" },
      }),
    ).toBeNull();
  });
});

describe("review fee", () => {
  const args = {
    routeAccount: undefined,
    assetId: "BTC",
    estimatedFeeSat: 0,
    arkadeOffboardFeeSat: undefined,
    liquidDrain: false,
  };

  it("says an Ark transfer and a Spark transfer carry no network fee", () => {
    expect(
      resolveSendReviewFee({ ...args, addressType: "arkade", routeAccount: "ARKADE" }),
    ).toEqual({ kind: "none" });
    expect(resolveSendReviewFee({ ...args, addressType: "spark", assetId: "btkn1x" })).toEqual({
      kind: "none",
    });
  });

  it("takes an Arkade exit's fee out of the amount, not the screen's fee rate", () => {
    const fee = resolveSendReviewFee({
      ...args,
      addressType: "bitcoin",
      routeAccount: "ARKADE",
      estimatedFeeSat: 1_500,
      arkadeOffboardFeeSat: 210,
    });
    expect(fee).toEqual({ kind: "amount", feeSat: 210, exact: false, deducted: true });
    expect(sendReviewAmounts({ amount: 10_000, fee, btc: true })).toEqual({
      recipientReceives: 9_790,
      totalDeducted: 10_000,
    });
    expect(
      resolveSendReviewFee({ ...args, addressType: "bitcoin", routeAccount: "ARKADE" }),
    ).toEqual({ kind: "unknown", deducted: true });
  });

  it("shows the Liquid fee, on top or out of a drain", () => {
    const onTop = resolveSendReviewFee({ ...args, addressType: "liquid", estimatedFeeSat: 200 });
    expect(sendReviewAmounts({ amount: 1_000, fee: onTop, btc: true })).toEqual({
      recipientReceives: 1_000,
      totalDeducted: 1_200,
    });
    const drain = resolveSendReviewFee({
      ...args,
      addressType: "liquid",
      estimatedFeeSat: 200,
      liquidDrain: true,
    });
    expect(sendReviewAmounts({ amount: 1_000, fee: drain, btc: true }).recipientReceives).toBe(800);
    const asset = resolveSendReviewFee({
      ...args,
      addressType: "liquid",
      assetId: "usdt",
      estimatedFeeSat: 250,
    });
    expect(asset).toMatchObject({ kind: "amount", feeSat: 250 });
    expect(sendReviewAmounts({ amount: 5, fee: asset, btc: false }).totalDeducted).toBeNull();
  });

  it("keeps an on-chain estimate on top and hides a fee it cannot estimate", () => {
    expect(
      resolveSendReviewFee({
        ...args,
        addressType: "bitcoin",
        routeAccount: "RGB",
        estimatedFeeSat: 300,
      }),
    ).toEqual({ kind: "amount", feeSat: 300, exact: false, deducted: false });
    expect(resolveSendReviewFee({ ...args, addressType: "lightning" })).toEqual({
      kind: "hidden",
    });
  });

  it("shows the estimated Spark Lightning fee on top and computes total deducted", () => {
    const fee = resolveSendReviewFee({
      ...args,
      addressType: "lightning",
      routeAccount: "SPARK",
      sparkLightningFeeSat: 5.2,
    });
    expect(fee).toEqual({ kind: "amount", feeSat: 6, exact: false, deducted: false });
    expect(sendReviewAmounts({ amount: 2_000, fee, btc: true })).toEqual({
      recipientReceives: 2_000,
      totalDeducted: 2_006,
    });
    expect(
      resolveSendReviewFee({
        ...args,
        addressType: "lightning",
        routeAccount: "SPARK",
        sparkLightningFeeSat: null,
      }),
    ).toEqual({ kind: "hidden" });
  });
});

describe("send route recommendation", () => {
  const route = (account: RouteOption["account"], disabled = false): RouteOption => ({
    account,
    method: "bitcoin_l1",
    summary: "",
    recommended: false,
    disabled,
  });

  it("pays a Bitcoin address from the RGB account's on-chain balance", () => {
    const balances = { RGB: 50_000, SPARK: 1_000 };
    expect(
      sendRouteBalancesForDestination({
        destinationType: "bitcoin",
        balances,
        rgbOnchainSat: 0,
      }),
    ).toEqual({ RGB: 0, SPARK: 1_000 });
    expect(
      sendRouteBalancesForDestination({ destinationType: "lightning", balances, rgbOnchainSat: 0 }),
    ).toBe(balances);
  });

  it("never recommends an empty account", () => {
    const routes = [route("RGB"), route("SPARK"), route("ARKADE")];
    expect(pickRecommendedSendRoute(routes, { RGB: 0, SPARK: 0, ARKADE: 5_000 })?.account).toBe(
      "ARKADE",
    );
    expect(pickRecommendedSendRoute(routes, { RGB: 0, SPARK: 0, ARKADE: 0 })).toBeUndefined();
    expect(pickRecommendedSendRoute(routes, { RGB: 0 })?.account).toBe("SPARK");
    expect(pickRecommendedSendRoute(routes, undefined)?.account).toBe("RGB");
    expect(
      pickRecommendedSendRoute([route("RGB", true), route("SPARK")], { RGB: 9, SPARK: 9 })?.account,
    ).toBe("SPARK");
  });
});

describe("own Arkade boarding address", () => {
  it("recognises the wallet's boarding address whatever its case", () => {
    expect(isOwnArkadeBoardingAddress(" BC1PABC ", "bc1pabc")).toBe(true);
    expect(isOwnArkadeBoardingAddress("bc1pother", "bc1pabc")).toBe(false);
    expect(isOwnArkadeBoardingAddress("bc1pabc", undefined)).toBe(false);
  });
});
