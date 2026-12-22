/**
 * The USDT → Lightning and Lightning → L-USDT maker routes on the swap
 * screen: the term readers against the signet maker's published pairs, which
 * routes a wallet gets, the estimate in USDT units, what blocks a route, and
 * how a stored asset swap reads in progress and activity.
 */

import { describe, expect, it } from "vitest";

import {
  assetInvoiceForSend,
  assetLockupFor,
  formatUsdt,
  L_USDT_ASSET_IDS,
  LIQUID_FEE_RESERVE_SAT as UI_LIQUID_FEE_RESERVE_SAT,
  parseUsdtInput,
  readAssetSubmarineTerms,
  readLiquidUsdtTerms,
  submarineSteps,
  swapPhase,
  swapRouteLabel,
  unitsToInput,
  USDT_RGB_CONTRACT_IDS,
} from "@/components/swap/btc-lightning-model";
import {
  ASSET_LOCKUP_HEADROOM,
  assetInvoiceAtConfirm,
  assetRouteFeeTermsText,
  assetRouteLimitsText,
  assetRouteProblem,
  walletPaysLiquidFees,
  assetRouteReady,
  buildMakerRoutes,
  estimateMakerRoute,
  isAssetRoute,
  makerAssetOf,
  makerConfirmations,
  makerEndpointNetwork,
  readMakerTerms,
  reversePayer,
  type MakerAccountAvailability,
  type MakerRoute,
} from "@/components/swap/maker-routes";
import { buildMakerSwapActivity } from "@/components/activity/maker-swaps-activity";
import {
  L_USDT_ASSETS,
  LIQUID_FEE_RESERVE_SAT,
  MAKER_PAIR_IDS,
} from "@/background/maker-v2-assets";
import { USDT_RGB_CONTRACTS } from "@/background/maker-v2";
import type { MakerV2Pairs, MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";

import { SIGNET_REVERSE_PAIRS, SIGNET_SUBMARINE_PAIRS } from "./fixtures/maker-v2-signet-pairs";

const PAIRS: MakerV2Pairs = {
  submarine: SIGNET_SUBMARINE_PAIRS,
  reverse: SIGNET_REVERSE_PAIRS,
  chain: {},
};

const ALL: MakerAccountAvailability = {
  bitcoin: true,
  spark: true,
  lightningNode: true,
  externalPay: true,
  externalInvoice: true,
  arkade: true,
  liquid: true,
};

const usdtRgb = { account: "RGB_L1", ticker: "USDT" } as const;
const lusdt = { account: "LIQUID", ticker: "USDT" } as const;

function route(r: MakerRoute): MakerRoute {
  return r;
}

describe("term readers on the signet maker's pairs", () => {
  it("reads USDT-RGB → Lightning with its published id, units and fees", () => {
    const terms = readAssetSubmarineTerms(PAIRS, "USDT-RGB");
    expect(terms).toMatchObject({
      asset: "USDT-RGB",
      decimals: 6,
      minUnits: 10_000_000,
      feePercent: 0.5,
      minerFeeSat: 1000,
      pairId: MAKER_PAIR_IDS.usdtRgbToLightning,
    });
    expect(terms!.satPerUnit).toBeGreaterThan(0);
    expect(terms!.maxUnits).toBeGreaterThan(terms!.minUnits);
  });

  it("reads L-USDT → Lightning in eight-decimal units with L-BTC as the fee asset", () => {
    const terms = readAssetSubmarineTerms(PAIRS, "L-USDT");
    expect(terms).toMatchObject({
      asset: "L-USDT",
      decimals: 8,
      minUnits: 1_000_000_000,
      pairId: MAKER_PAIR_IDS.liquidUsdtToLightning,
      feeAssetId: "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49",
    });
  });

  it("reads Lightning → L-USDT with the lockup + claim miner fees deducted in units", () => {
    const terms = readLiquidUsdtTerms(PAIRS);
    expect(terms).toMatchObject({
      minSat: 50_000,
      feePercent: 0.5,
      lockupFeeUnits: 1000,
      decimals: 8,
      claimFeeSat: 100,
      pairId: MAKER_PAIR_IDS.lightningToLiquidUsdt,
    });
  });

  it("returns null for a missing or malformed pair", () => {
    expect(readAssetSubmarineTerms(null, "USDT-RGB")).toBeNull();
    expect(
      readAssetSubmarineTerms(
        { submarine: { "USDT-RGB": { BTC: { rate: 0 } } }, reverse: {}, chain: {} },
        "USDT-RGB",
      ),
    ).toBeNull();
    expect(readLiquidUsdtTerms({ submarine: {}, reverse: {}, chain: {} })).toBeNull();
  });

  it("keeps the UI's asset ids and fee reserve equal to the background's pins", () => {
    expect(USDT_RGB_CONTRACT_IDS).toContain(USDT_RGB_CONTRACTS.signet);
    expect(L_USDT_ASSET_IDS).toContain(L_USDT_ASSETS.signet);
    expect(UI_LIQUID_FEE_RESERVE_SAT).toBe(LIQUID_FEE_RESERVE_SAT);
  });
});

describe("USDT amounts", () => {
  it("parses typed USDT into units at the asset's decimals", () => {
    expect(parseUsdtInput("12.5", 6)).toBe(12_500_000);
    expect(parseUsdtInput("12.5", 8)).toBe(1_250_000_000);
    expect(parseUsdtInput("1,000.25", 6)).toBe(1_000_250_000);
    expect(parseUsdtInput("0.1234567", 6)).toBe(123_456);
    expect(parseUsdtInput("", 6)).toBe(0);
    expect(parseUsdtInput(".", 6)).toBe(0);
    expect(parseUsdtInput("1.2.3", 6)).toBe(0);
    expect(parseUsdtInput("abc", 6)).toBe(0);
  });

  it("writes units back as an input string", () => {
    expect(unitsToInput(12_500_000, 6)).toBe("12.5");
    expect(unitsToInput(1_000_000_000, 8)).toBe("10");
    expect(unitsToInput(0, 6)).toBe("");
    expect(parseUsdtInput(unitsToInput(123_456_789, 8), 8)).toBe(123_456_789);
  });

  it("sizes the invoice so the expected lockup never exceeds what the user typed", () => {
    for (const asset of ["USDT-RGB", "L-USDT"] as const) {
      const terms = readAssetSubmarineTerms(PAIRS, asset)!;
      for (const typed of [terms.minUnits, terms.minUnits * 3 + 7, terms.maxUnits]) {
        const invoice = assetInvoiceForSend(typed, terms);
        expect(invoice).toBeGreaterThan(0);
        expect(assetLockupFor(invoice, terms)).toBeLessThanOrEqual(typed);
        // …and is the largest such invoice.
        expect(assetLockupFor(invoice + 1, terms)).toBeGreaterThan(typed);
      }
    }
  });

  it("resizes the invoice at confirm so a worse live rate still fits the approved send", () => {
    const reviewed = readAssetSubmarineTerms(PAIRS, "USDT-RGB")!;
    const send = 25_000_000;
    const reviewedInvoice = assetInvoiceForSend(send, reviewed);
    // The maker's rate fell 0.25% between review and confirm (fewer sat per unit).
    const live = { ...reviewed, satPerUnit: reviewed.satPerUnit * 0.9975 };
    expect(assetLockupFor(reviewedInvoice, live)).toBeGreaterThan(send);

    const invoice = assetInvoiceAtConfirm(send, reviewedInvoice, live);
    expect(assetLockupFor(invoice, live)).toBeLessThanOrEqual(send);
    // Headroom left for a further move up to ASSET_LOCKUP_HEADROOM before the create.
    const further = { ...live, satPerUnit: live.satPerUnit * (1 - ASSET_LOCKUP_HEADROOM / 2) };
    expect(assetLockupFor(invoice, further)).toBeLessThanOrEqual(send);
  });

  it("never resizes the invoice above the reviewed one, and refuses unreadable terms", () => {
    const reviewed = readAssetSubmarineTerms(PAIRS, "USDT-RGB")!;
    const reviewedInvoice = assetInvoiceForSend(25_000_000, reviewed);
    const better = { ...reviewed, satPerUnit: reviewed.satPerUnit * 1.02 };
    expect(assetInvoiceAtConfirm(25_000_000, reviewedInvoice, better)).toBe(reviewedInvoice);
    expect(assetInvoiceAtConfirm(25_000_000, reviewedInvoice, null)).toBe(0);
  });

  it("formats L-USDT with eight decimals", () => {
    expect(formatUsdt(1_250_000_000, 8)).toBe("12.50 USDT");
    expect(formatUsdt(12_500_000)).toBe("12.50 USDT");
  });
});

describe("route building", () => {
  it("adds the three asset routes for a wallet with Bitcoin, Lightning and Liquid", () => {
    const routes = buildMakerRoutes(PAIRS, ALL);
    const usdtRgbOut = routes.filter(
      (r) => r.kind === "submarine" && r.from.account === "RGB_L1" && r.from.ticker === "USDT",
    );
    const lusdtOut = routes.filter(
      (r) => r.kind === "submarine" && r.from.account === "LIQUID" && r.from.ticker === "USDT",
    );
    const lusdtIn = routes.filter(
      (r) => r.kind === "reverse" && r.to.account === "LIQUID" && r.to.ticker === "USDT",
    );
    expect(usdtRgbOut.map((r) => r.to.account).sort()).toEqual(["EXTERNAL_LN", "RGB_LN"]);
    expect(lusdtOut.map((r) => r.to.account).sort()).toEqual(["EXTERNAL_LN", "RGB_LN"]);
    // No Arkade payer for L-USDT: the corridor only lands on a USDT-RGB lock.
    expect(lusdtIn.map((r) => r.from.account).sort()).toEqual(["EXTERNAL_LN", "RGB_LN"]);
    for (const r of [...usdtRgbOut, ...lusdtOut, ...lusdtIn]) expect(isAssetRoute(r)).toBe(true);
  });

  it("offers no L-USDT route without a Liquid account", () => {
    const routes = buildMakerRoutes(PAIRS, { ...ALL, liquid: false });
    expect(routes.some((r) => r.from.account === "LIQUID" || r.to.account === "LIQUID")).toBe(
      false,
    );
    expect(routes.some((r) => r.kind === "submarine" && r.from.ticker === "USDT")).toBe(true);
  });

  it("offers only the L-USDT routes with Liquid but no Bitcoin account", () => {
    const routes = buildMakerRoutes(PAIRS, { ...ALL, bitcoin: false });
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.every((r) => r.from.account === "LIQUID" || r.to.account === "LIQUID")).toBe(
      true,
    );
  });

  it("drops a route whose pair the maker does not publish", () => {
    const { "L-USDT": _gone, ...submarine } = SIGNET_SUBMARINE_PAIRS as Record<string, unknown>;
    const routes = buildMakerRoutes({ ...PAIRS, submarine }, ALL);
    expect(
      routes.some(
        (r) => r.kind === "submarine" && r.from.account === "LIQUID" && r.from.ticker === "USDT",
      ),
    ).toBe(false);
    expect(
      routes.some(
        (r) => r.kind === "reverse" && r.to.account === "LIQUID" && r.to.ticker === "USDT",
      ),
    ).toBe(true);
  });

  it("names each endpoint's asset and network", () => {
    expect(makerAssetOf(usdtRgb)).toBe("USDT-RGB");
    expect(makerAssetOf(lusdt)).toBe("L-USDT");
    expect(makerAssetOf({ account: "SPARK", ticker: "BTC" })).toBe("BTC");
    expect(makerEndpointNetwork(usdtRgb)).toBe("RGB");
    expect(makerEndpointNetwork(lusdt)).toBe("Liquid");
  });

  it("has no Lightning payer for a USDT submarine, and one for the L-USDT reverse", () => {
    expect(
      reversePayer(
        route({ from: lusdt, to: { account: "SPARK", ticker: "BTC" }, kind: "submarine" }),
      ),
    ).toBeNull();
    expect(
      reversePayer(
        route({ from: { account: "SPARK", ticker: "BTC" }, to: lusdt, kind: "reverse" }),
      ),
    ).toBe("SPARK");
    expect(
      makerConfirmations(
        route({ from: { account: "SPARK", ticker: "BTC" }, to: lusdt, kind: "reverse" }),
      ),
    ).toBe(2);
  });
});

describe("estimates", () => {
  const rgbOut = route({
    from: usdtRgb,
    to: { account: "SPARK", ticker: "BTC" },
    kind: "submarine",
  });
  const lusdtOut = route({
    from: lusdt,
    to: { account: "RGB_LN", ticker: "BTC" },
    kind: "submarine",
  });
  const lusdtIn = route({ from: { account: "SPARK", ticker: "BTC" }, to: lusdt, kind: "reverse" });

  it("estimates USDT → Lightning in USDT units, with the invoice as what arrives", () => {
    const terms = readMakerTerms(PAIRS, rgbOut);
    const est = estimateMakerRoute(rgbOut, terms, 20_000_000)!;
    expect(est.sourceDecimals).toBe(6);
    expect(est.sendSat).toBe(20_000_000);
    expect(est.debitSat).toBe(20_000_000);
    expect(est.receive).toBe(est.invoiceSat);
    expect(est.invoiceSat).toBe(assetInvoiceForSend(20_000_000, terms.asset!));
    expect(est.feeSat).toBeGreaterThan(1000);
    expect(est.lbtcFees).toBeUndefined();
  });

  it("flags the L-USDT routes as paying fees in L-BTC", () => {
    expect(
      estimateMakerRoute(lusdtOut, readMakerTerms(PAIRS, lusdtOut), 2_000_000_000)!.lbtcFees,
    ).toBe(true);
    const inEst = estimateMakerRoute(lusdtIn, readMakerTerms(PAIRS, lusdtIn), 100_000)!;
    expect(inEst.lbtcFees).toBe(true);
    expect(inEst.receiveDecimals).toBe(8);
    // The rate less 0.5% and the 900 + 100 miner fees, counted as units.
    const rate = (SIGNET_REVERSE_PAIRS as { BTC: { "L-USDT": { rate: number } } }).BTC["L-USDT"]
      .rate;
    expect(inEst.receive).toBe(Math.floor(100_000 * rate * 0.995 - 1000));
  });

  it("matches the lock of a live signet create to within one unit", () => {
    // 2026-10-21 10:36 CEST: 100,000 sat at rate 82,737.633 locked 8,232,393,484.
    const live = {
      ...PAIRS,
      reverse: {
        BTC: {
          "L-USDT": {
            ...(SIGNET_REVERSE_PAIRS as { BTC: { "L-USDT": object } }).BTC["L-USDT"],
            rate: 82_737.633,
          },
        },
      },
    };
    const est = estimateMakerRoute(lusdtIn, readMakerTerms(live, lusdtIn), 100_000)!;
    expect(Math.abs(est.receive - 8_232_393_484)).toBeLessThanOrEqual(1);
  });

  it("shows the live limits and fee terms in the unit the user types", () => {
    expect(assetRouteLimitsText(rgbOut, readMakerTerms(PAIRS, rgbOut))).toMatch(
      /^10\.00 – 787\.\d\d USDT$/,
    );
    expect(assetRouteLimitsText(lusdtOut, readMakerTerms(PAIRS, lusdtOut))).toMatch(
      /^10\.00 – 787\.\d\d USDT$/,
    );
    expect(assetRouteFeeTermsText(rgbOut, readMakerTerms(PAIRS, rgbOut))).toBe("0.5% + 1,000 sat");
    // The reverse cap is the wallet's own 1M sat, below the maker's 30M.
    expect(assetRouteLimitsText(lusdtIn, readMakerTerms(PAIRS, lusdtIn))).toBe(
      "50,000 – 1,000,000 sat",
    );
  });
});

describe("what blocks an asset route", () => {
  const lusdtOut = route({
    from: lusdt,
    to: { account: "SPARK", ticker: "BTC" },
    kind: "submarine",
  });
  const lusdtIn = route({ from: { account: "SPARK", ticker: "BTC" }, to: lusdt, kind: "reverse" });
  const rgbOut = route({
    from: usdtRgb,
    to: { account: "SPARK", ticker: "BTC" },
    kind: "submarine",
  });
  const problem = (
    r: MakerRoute,
    amount: number,
    extra: Partial<Parameters<typeof assetRouteProblem>[0]> = {},
  ) =>
    assetRouteProblem({
      route: r,
      terms: readMakerTerms(PAIRS, r),
      estimate: estimateMakerRoute(r, readMakerTerms(PAIRS, r), amount),
      balance: null,
      lbtcSat: 50_000,
      engineReady: true,
      ...extra,
    });

  it("blocks every asset route while the wallet engine cannot run it", () => {
    expect(problem(rgbOut, 20_000_000, { engineReady: false })).toBe("engineMissing");
    expect(problem(lusdtIn, 100_000, { engineReady: false })).toBe("engineMissing");
  });

  it("blocks an L-USDT route when the Liquid account lacks L-BTC for fees", () => {
    expect(problem(lusdtOut, 2_000_000_000, { lbtcSat: LIQUID_FEE_RESERVE_SAT - 1 })).toBe(
      "notEnoughLbtc",
    );
    expect(problem(lusdtIn, 100_000, { lbtcSat: 0 })).toBe("notEnoughLbtc");
    expect(problem(lusdtIn, 100_000, { lbtcSat: LIQUID_FEE_RESERVE_SAT })).toBeNull();
    // USDT on RGB pays its fee in BTC: L-BTC does not matter.
    expect(problem(rgbOut, 20_000_000, { lbtcSat: 0 })).toBeNull();
  });

  it("needs no wallet L-BTC for an L-USDT payout claimed from the lockup's own L-BTC", () => {
    const claimsFromLockup = {
      usdtRgbToLightning: { ready: true },
      liquidUsdt: { ready: true },
      liquidUsdtClaimsFromFeeOutput: true,
    };
    expect(problem(lusdtIn, 100_000, { lbtcSat: 0, capabilities: claimsFromLockup })).toBeNull();
    expect(walletPaysLiquidFees(lusdtIn, claimsFromLockup)).toBe(false);
    // The wallet still funds its own L-USDT lockup, and refunds it, in L-BTC.
    expect(problem(lusdtOut, 2_000_000_000, { lbtcSat: 0, capabilities: claimsFromLockup })).toBe(
      "notEnoughLbtc",
    );
    expect(walletPaysLiquidFees(lusdtOut, claimsFromLockup)).toBe(true);
    // An SDK that cannot claim from it keeps the reserve.
    expect(
      problem(lusdtIn, 100_000, {
        lbtcSat: 0,
        capabilities: { ...claimsFromLockup, liquidUsdtClaimsFromFeeOutput: false },
      }),
    ).toBe("notEnoughLbtc");
  });

  it("checks balance and the maker's limits", () => {
    expect(problem(rgbOut, 20_000_000, { balance: 19_999_999 })).toBe("insufficient");
    expect(problem(rgbOut, 9_999_999)).toBe("belowMin");
    expect(problem(rgbOut, 900_000_000)).toBe("aboveMax");
    expect(problem(lusdtIn, 49_999)).toBe("belowMin");
    expect(problem(lusdtIn, 1_000_001)).toBe("aboveMax");
  });

  it("reads engine readiness per route from the background probe", () => {
    const caps = {
      usdtRgbToLightning: { ready: false, reason: "no" },
      liquidUsdt: { ready: true },
    };
    expect(assetRouteReady(rgbOut, caps)).toBe(false);
    expect(assetRouteReady(lusdtOut, caps)).toBe(true);
    expect(assetRouteReady(lusdtIn, caps)).toBe(true);
    expect(assetRouteReady(lusdtIn, null)).toBe(false);
    const btc = route({
      from: { account: "RGB_L1", ticker: "BTC" },
      to: { account: "SPARK", ticker: "BTC" },
      kind: "submarine",
    });
    expect(assetRouteReady(btc, null)).toBe(true);
  });
});

function summary(over: Partial<MakerV2SwapSummary>): MakerV2SwapSummary {
  return {
    id: "s1",
    pairId: "USDT-RGB/BTC",
    chain: "bitcoin",
    expectedAmount: 20_000_000,
    invoiceAmount: 23_700,
    funded: true,
    fundedTxid: "aa".repeat(32),
    kind: "submarine",
    claimed: false,
    claimConfirmed: false,
    lockupLost: false,
    createdAt: 1_000,
    refundable: false,
    timedOut: false,
    refunded: false,
    ...over,
  } as MakerV2SwapSummary;
}

describe("a stored asset swap", () => {
  it("is not done on the maker's word: only once the lockup is seen claimed", () => {
    expect(swapPhase(summary({ status: "transaction.claimed" }))).toBe("pending");
    expect(swapPhase(summary({ status: "transaction.claimed", lockupClaimed: true }))).toBe("done");
  });

  it("shows the refund path when refundable or refunding", () => {
    const refundable = summary({ status: "swap.expired", refundable: true });
    expect(swapPhase(refundable)).toBe("failed");
    const steps = submarineSteps(refundable);
    expect(steps.map((s) => s.label)).toContain("USDT refund to your wallet");
    const liquid = submarineSteps(
      summary({ pairId: "L-USDT/BTC", chain: "liquid", refundTxid: "bb".repeat(32) }),
    );
    expect(liquid.map((s) => s.label)).toContain("L-USDT refund to your wallet");
  });

  it("labels the routes", () => {
    expect(swapRouteLabel(summary({}))).toBe("USDT → Lightning");
    expect(swapRouteLabel(summary({ pairId: "L-USDT/BTC" }))).toBe("L-USDT → Lightning");
    expect(swapRouteLabel(summary({ pairId: "BTC/L-USDT", kind: "reverse" }))).toBe(
      "Lightning → L-USDT",
    );
  });

  it("reads in activity in USDT, with the refund visible", () => {
    const [row] = buildMakerSwapActivity([summary({ status: "swap.expired", refundable: true })]);
    expect(row).toMatchObject({ assetTicker: "USDT", amount: "20.00", label: "Refund available" });
    expect(row.from).toBe("20.00 USDT · RGB");
    const [lrow] = buildMakerSwapActivity([
      summary({
        pairId: "L-USDT/BTC",
        chain: "liquid",
        expectedAmount: 2_000_000_000,
        refunded: true,
      }),
    ]);
    expect(lrow).toMatchObject({
      assetPrecision: 8,
      amount: "20.00",
      label: "Refunded",
      layer: "Liquid",
    });
    const [rev] = buildMakerSwapActivity([
      summary({
        pairId: "BTC/L-USDT",
        kind: "reverse",
        chain: "liquid",
        paying: true,
        paymentProtocol: "SPARK",
        expectedAmount: 823_000_000,
        invoiceAmount: 10_000,
      }),
    ]);
    expect(rev.to).toBe("8.23 USDT · Liquid");
    expect(rev.kind).toBe("Swap · Spark → L-USDT");
  });
});
