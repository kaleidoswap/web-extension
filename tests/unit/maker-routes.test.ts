/**
 * The maker-rs v2 routes as pairs between the wallet's own accounts: which
 * routes a set of connected accounts gets, how a submarine invoice is sized
 * from what leaves the Bitcoin account, and the Send route's execution plan.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildMakerRoutes,
  makerLimits,
  makerSendForDebit,
  estimateMakerRoute,
  findMakerRoute,
  isHopPayout,
  makerOptionId,
  parseMakerOptionId,
  readMakerTerms,
  reversePayer,
  submarineInvoiceForSend,
  submarineLockupFor,
  assetMinUnits,
  assetRouteLimitsText,
  assetRouteProblem,
  makerErrorText,
  type MakerAccountAvailability,
} from "@/components/swap/maker-routes";
import { readBtcLightningTerms } from "@/components/swap/btc-lightning-model";
import {
  buildMakerSwapActivity,
  removeMakerSwapCoveredLegs,
} from "@/components/activity/maker-swaps-activity";
import type { ActivityItem } from "@/components/activity/types";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { MakerV2Pairs, MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";
import {
  buildWithdrawExecutionPlan,
  executeWithdrawPlan,
} from "@/lib/transfers/withdraw-execution";

const PAIRS: MakerV2Pairs = {
  submarine: {
    BTC: {
      BTC: {
        limits: { minimal: 25_000, maximal: 1_000_000 },
        fees: { percentage: 0.5, minerFees: 180 },
      },
    },
  },
  reverse: {
    BTC: {
      BTC: {
        limits: { minimal: 25_000, maximal: 1_000_000 },
        fees: { percentage: 0.5, minerFees: { lockup: 0, claim: 180 } },
      },
      "USDT-RGB": {
        rate: 1104,
        limits: { minimal: 25_000, maximal: 1_000_000 },
        fees: { percentage: 0.5, minerFees: { lockup: 200_000 } },
      },
    },
  },
  chain: {},
};

const ALL: MakerAccountAvailability = {
  bitcoin: true,
  spark: true,
  lightningNode: true,
  externalPay: true,
  externalInvoice: false,
  arkade: true,
};

afterEach(() => vi.restoreAllMocks());

// BOLT11 spec example invoice (250000 sat, "1 cup coffee") and its payment hash.
const SPEC_INVOICE =
  "lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp";
const SPEC_INVOICE_HASH = "0001020304050607080900010203040506070809000102030405060708090102";

describe("maker routes", () => {
  it("offers nothing without the Bitcoin account", () => {
    expect(buildMakerRoutes(PAIRS, { ...ALL, bitcoin: false })).toEqual([]);
  });

  it("pairs Bitcoin with every Lightning account that can take part", () => {
    const routes = buildMakerRoutes(PAIRS, ALL);
    const names = routes.map(
      (r) => `${r.from.account}:${r.from.ticker}>${r.to.account}:${r.to.ticker}`,
    );
    expect(names).toEqual([
      // Submarine: only accounts that can issue an invoice receive.
      "RGB_L1:BTC>RGB_LN:BTC",
      // Reverse: every account that can pay.
      "RGB_LN:BTC>RGB_L1:BTC",
      "EXTERNAL_LN:BTC>RGB_L1:BTC",
      // USDT on RGB, Arkade included through Intents.
      "RGB_LN:BTC>RGB_L1:USDT",
      "EXTERNAL_LN:BTC>RGB_L1:USDT",
      // On-chain BTC pays the USDT reverse through a submarine.
      "RGB_L1:BTC>RGB_L1:USDT",
    ]);
  });

  it("drops a direction the maker does not publish", () => {
    const routes = buildMakerRoutes({ ...PAIRS, submarine: {} }, ALL);
    expect(routes.some((r) => r.kind === "submarine")).toBe(false);
  });

  it("round-trips option ids and finds the payer", () => {
    const routes = buildMakerRoutes(PAIRS, ALL);
    const from = parseMakerOptionId(makerOptionId({ account: "RGB_LN", ticker: "BTC" }));
    const to = parseMakerOptionId(makerOptionId({ account: "RGB_L1", ticker: "USDT" }));
    const route = findMakerRoute(routes, from, to);
    expect(route?.kind).toBe("reverse");
    expect(route && reversePayer(route)).toBe("RGB_LN");
    expect(parseMakerOptionId("flashnet:SPARK:btc")).toBeNull();
  });
});

describe("submarine sizing", () => {
  const terms = readBtcLightningTerms(PAIRS, "toLightning")!;

  it("never expects the maker to ask for more than what the user sends", () => {
    for (const send of [25_305, 50_000, 100_000, 999_999]) {
      const invoice = submarineInvoiceForSend(send, terms);
      expect(submarineLockupFor(invoice, terms)).toBeLessThanOrEqual(send);
      // and it is the largest such invoice
      expect(submarineLockupFor(invoice + 1, terms)).toBeGreaterThan(send);
    }
  });

  it("offers no invoice for a fee that makes no sense, without searching for one", () => {
    const terms = { minSat: 1, maxSat: 1e9, minerFeeSat: 0 };
    for (const feePercent of [-100, -250]) {
      expect(submarineInvoiceForSend(1_000_000, { ...terms, feePercent })).toBe(0);
    }
    // Next to -100% the starting point is trillions of sats away from fitting.
    const near = submarineInvoiceForSend(1_000_000, { ...terms, feePercent: -99.9999999 });
    expect(Number.isSafeInteger(near)).toBe(true);
  });

  it("estimates the three route shapes", () => {
    const routes = buildMakerRoutes(PAIRS, ALL);
    const sub = routes.find((r) => r.kind === "submarine")!;
    const subEst = estimateMakerRoute(sub, readMakerTerms(PAIRS, sub), 100_000)!;
    expect(subEst.sendSat).toBe(100_000);
    expect(subEst.receive).toBe(subEst.invoiceSat);
    expect(subEst.feeSat).toBe(100_000 - subEst.invoiceSat);

    const rev = findMakerRoute(
      routes,
      { account: "RGB_LN", ticker: "BTC" },
      { account: "RGB_L1", ticker: "BTC" },
    )!;
    const revEst = estimateMakerRoute(rev, readMakerTerms(PAIRS, rev), 30_000)!;
    expect(revEst.feeSat).toBe(150 + 180);
    expect(revEst.receive).toBe(30_000 - 330);

    const usdt = findMakerRoute(
      routes,
      { account: "RGB_LN", ticker: "BTC" },
      { account: "RGB_L1", ticker: "USDT" },
    )!;
    const usdtEst = estimateMakerRoute(usdt, readMakerTerms(PAIRS, usdt), 30_000)!;
    // 30,000 sat × 1,104 units/sat, less 0.5% and the 0.20 USDT lockup fee.
    expect(usdtEst.receive).toBe(32_754_400);
    expect(usdtEst.feeUsdtUnits).toBe(33_120_000 - 32_754_400);
  });
});

function swap(over: Partial<MakerV2SwapSummary> = {}): MakerV2SwapSummary {
  return {
    id: "s1",
    pairId: "BTC/BTC",
    chain: "bitcoin",
    expectedAmount: 25_305,
    invoiceAmount: 25_000,
    funded: true,
    kind: "submarine",
    claimed: false,
    claimConfirmed: false,
    lockupLost: false,
    createdAt: 1_760_000_000_000,
    fundedTxid: "ab".repeat(32),
    status: "invoice.paid",
    refundable: false,
    timedOut: false,
    refunded: false,
    ...over,
  };
}

describe("maker swaps in Activity", () => {
  it("shows a funded swap as one row and drops its on-chain leg", () => {
    const rows = buildMakerSwapActivity([
      swap(),
      swap({ id: "unfunded", funded: false, fundedTxid: undefined }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "swap",
      status: "confirmed",
      fee: 305,
      layer: "Bitcoin",
    });

    const items = [
      { id: "leg", type: "send", txid: "ab".repeat(32) } as unknown as ActivityItem,
      { id: "other", type: "send", txid: "cd".repeat(32) } as unknown as ActivityItem,
      ...rows,
    ];
    removeMakerSwapCoveredLegs(items, [swap()]);
    expect(items.map((item) => item.id)).toEqual(["other", "maker-v2-s1"]);
  });

  it("folds an Arkade-paid USDT swap into one row with what left and what arrived", () => {
    const reverse = swap({
      id: "r1",
      kind: "reverse",
      pairId: "BTC/USDT-RGB",
      funded: false,
      fundedTxid: undefined,
      invoiceAmount: 60_000,
      expectedAmount: 66_240_000,
      paymentProtocol: "ARKADE",
      paying: true,
      claimed: true,
      claimConfirmed: true,
      claimTxid: "ef".repeat(32),
      corridorSwapId: "c1",
      corridorFundSat: 60_600,
      paymentHash: "AA".repeat(32),
    });
    const [row] = buildMakerSwapActivity([reverse]);
    expect(row).toMatchObject({
      id: "maker-v2-r1",
      status: "confirmed",
      layer: "Arkade",
      rawSats: 60_600,
      fee: 600,
      kind: "Swap · Arkade → USDT",
      from: "60,600 sats · Arkade",
      to: "66.24 USDT · RGB",
    });

    const items = [
      { id: "arkade-intents-c1", type: "swap", txid: "x" } as unknown as ActivityItem,
      {
        id: "ln",
        type: "send",
        txid: "y",
        paymentHash: "aa".repeat(32),
      } as unknown as ActivityItem,
      { id: "claim", type: "receive", txid: "ef".repeat(32) } as unknown as ActivityItem,
      { id: "unrelated", type: "send", txid: "z" } as unknown as ActivityItem,
      row,
    ];
    removeMakerSwapCoveredLegs(items, [reverse]);
    expect(items.map((item) => item.id)).toEqual(["unrelated", "maker-v2-r1"]);
  });
});

describe("pay an invoice from Bitcoin through a swap", () => {
  const route = {
    account: "RGB_L1" as const,
    method: "maker_submarine" as const,
    summary: "",
    recommended: false,
    protocol: "RGB_L1" as const,
  };
  const base = {
    addressType: "lightning" as const,
    destination: "lightning:lntbs250u1example",
    selectedAssetId: "BTC",
    enteredBtcAmountSats: 0,
    enteredAssetAmountRaw: 0,
    feeRate: 1,
    route,
    decodedLnInvoice: {
      paymentHash: "00".repeat(32),
      amountMsat: 25_000_000,
      expiresAt: 1_900_000_000,
      destination: "",
    },
    decodedRgbInvoice: null,
    witnessAmountSat: 0,
    donation: false,
  };

  it("plans a submarine swap bounded by the reviewed lockup", () => {
    expect(
      buildWithdrawExecutionPlan({ ...base, makerSubmarine: { maxLockupSat: 25_305 } }),
    ).toEqual({
      kind: "maker-submarine",
      invoice: "lntbs250u1example",
      maxLockupSat: 25_305,
    });
    expect(() => buildWithdrawExecutionPlan({ ...base, makerSubmarine: null })).toThrow(
      /not priced/,
    );
  });

  it("refuses to fund when the maker asks for more than the review showed", async () => {
    vi.spyOn(backgroundApi, "quoteMakerV2Submarine").mockResolvedValue({
      id: "q1",
      pairId: "BTC/BTC",
      chain: "bitcoin",
      expectedAmount: 25_400,
      invoiceAmount: 25_000,
      funded: false,
    });
    const fund = vi.spyOn(backgroundApi, "fundMakerV2Submarine");
    await expect(
      executeWithdrawPlan({ kind: "maker-submarine", invoice: SPEC_INVOICE, maxLockupSat: 25_305 }),
    ).rejects.toThrow(/more than/);
    expect(fund).not.toHaveBeenCalled();
  });

  it("funds by swap id, pinned to the reviewed invoice, when the ask is within the review", async () => {
    vi.spyOn(backgroundApi, "quoteMakerV2Submarine").mockResolvedValue({
      id: "q1",
      pairId: "BTC/BTC",
      chain: "bitcoin",
      expectedAmount: 25_300,
      invoiceAmount: 25_000,
      funded: false,
    });
    const fund = vi
      .spyOn(backgroundApi, "fundMakerV2Submarine")
      .mockResolvedValue({ id: "q1", txid: "ef".repeat(32), amount: 25_300 });
    const result = await executeWithdrawPlan({
      kind: "maker-submarine",
      invoice: SPEC_INVOICE,
      maxLockupSat: 25_305,
    });
    // The background funds only a swap whose invoice has this hash, so a
    // quote that drifted to another invoice can never be paid for.
    expect(fund).toHaveBeenCalledWith("q1", SPEC_INVOICE_HASH);
    expect(result).toMatchObject({ status: "confirmed", paymentProtocol: "RGB_L1" });
  });
});

describe("paying from Arkade through the Intents corridor", () => {
  const withCorridor: MakerV2Pairs = {
    ...PAIRS,
    submarine: {
      ...(PAIRS.submarine as Record<string, unknown>),
      ARKD: {
        BTC: {
          limits: { minimal: 10_000, maximal: 1_001_235 },
          fees: { percentage: 1, minerFees: 0 },
        },
      },
    },
  };
  const route = findMakerRoute(
    buildMakerRoutes(withCorridor, ALL),
    { account: "ARKADE", ticker: "BTC" },
    { account: "RGB_L1", ticker: "USDT" },
  )!;
  const terms = readMakerTerms(withCorridor, route);

  it("debits the invoice plus the corridor fee", () => {
    const estimate = estimateMakerRoute(route, terms, 60_000)!;
    // The balance must cover the full debit including the corridor fee.
    expect(estimate.sendSat).toBe(60_000);
    expect(estimate.debitSat).toBe(60_600);
    expect(estimate.feeSat).toBe(600);
  });

  it("sizes Max so the debit fits the balance", () => {
    const send = makerSendForDebit(route, terms, 60_000);
    expect(estimateMakerRoute(route, terms, send)!.debitSat).toBeLessThanOrEqual(60_000);
    expect(estimateMakerRoute(route, terms, send + 1)!.debitSat).toBeGreaterThan(60_000);
  });

  it("applies the tighter of the two limit sets", () => {
    expect(makerLimits(terms)).toEqual({ minSat: 25_000, maxSat: 1_000_000 });
  });

  it("charges no corridor fee from a Lightning account", () => {
    const spark = findMakerRoute(
      buildMakerRoutes(withCorridor, ALL),
      { account: "RGB_LN", ticker: "BTC" },
      { account: "RGB_L1", ticker: "USDT" },
    )!;
    const estimate = estimateMakerRoute(spark, readMakerTerms(withCorridor, spark), 60_000)!;
    expect(estimate.debitSat).toBe(60_000);
    expect(estimate.feeSat).toBe(0);
  });
});

describe("published maker settlement routes", () => {
  it("does not expose Spark even when connected, or chain routes from raw discovery", () => {
    const routes = buildMakerRoutes({ ...PAIRS, chain: { BTC: { "L-USDT": {} } } }, ALL);
    expect(routes.every((r) => r.from.account !== "SPARK" && r.to.account !== "SPARK")).toBe(true);
    expect(routes.every((r) => r.kind === "submarine" || r.kind === "reverse")).toBe(true);
  });

  it("requires the published Arkade corridor for the composed RGB route", () => {
    expect(buildMakerRoutes(PAIRS, ALL).some((r) => r.from.account === "ARKADE")).toBe(false);
  });

  it("prices L-BTC from its own pair and hides an unpublished direction", () => {
    const pairs = {
      ...PAIRS,
      submarine: {
        "L-BTC": {
          BTC: {
            limits: { minimal: 50000, maximal: 1000000 },
            fees: { percentage: 1, minerFees: 1000 },
          },
        },
      },
      reverse: {
        BTC: {
          "L-BTC": {
            limits: { minimal: 60000, maximal: 900000 },
            fees: { percentage: 2, minerFees: { lockup: 900, claim: 100 } },
          },
        },
      },
    };
    const routes = buildMakerRoutes(pairs, { ...ALL, bitcoin: false, liquid: true });
    const incoming = routes.find((r) => r.to.account === "LIQUID")!;
    const outgoing = routes.find((r) => r.from.account === "LIQUID")!;
    expect(readMakerTerms(pairs, outgoing).btc?.minSat).toBe(50000);
    expect(estimateMakerRoute(incoming, readMakerTerms(pairs, incoming), 100000)?.receive).toBe(
      97000,
    );
    expect(
      buildMakerRoutes({ ...pairs, reverse: {} }, { ...ALL, liquid: true }).some(
        (r) => r.to.account === "LIQUID",
      ),
    ).toBe(false);
  });
});

describe("claim confirmation in activity", () => {
  it("keeps a broadcast reverse claim pending until chain confirmation", () => {
    const pending = swap({ kind: "reverse", paying: true, claimed: true, claimConfirmed: false });
    expect(buildMakerSwapActivity([pending])[0].status).toBe("pending");
    expect(buildMakerSwapActivity([{ ...pending, claimConfirmed: true }])[0].status).toBe(
      "confirmed",
    );
  });
});

describe("USDT on RGB to on-chain BTC and Arkade", () => {
  const USDT_PAIRS: MakerV2Pairs = {
    ...PAIRS,
    submarine: {
      ...(PAIRS.submarine as Record<string, unknown>),
      "USDT-RGB": {
        BTC: {
          rate: 0.001,
          limits: { minimal: 1_000_000, maximal: 1_000_000_000 },
          fees: { percentage: 0.5, minerFees: 300 },
        },
      },
    },
    reverse: {
      BTC: {
        ...(PAIRS.reverse as Record<string, Record<string, unknown>>).BTC,
        ARKD: {
          limits: { minimal: 10_000, maximal: 1_000_000 },
          fees: { percentage: 0.25, minerFees: { lockup: 0, claim: 0 } },
        },
      },
    },
  };
  const USDT = { account: "RGB_L1", ticker: "USDT" } as const;
  const ONCHAIN = { account: "RGB_L1", ticker: "BTC" } as const;
  const ARKADE = { account: "ARKADE", ticker: "BTC" } as const;

  it("offers them as submarines that pay the payout leg's invoice", () => {
    const routes = buildMakerRoutes(USDT_PAIRS, { ...ALL, intentsReceive: true });
    expect(findMakerRoute(routes, USDT, ONCHAIN)?.kind).toBe("submarine");
    expect(findMakerRoute(routes, USDT, ARKADE)?.kind).toBe("submarine");
  });

  it("needs the payout direction published, and Arkade receive for Arkade", () => {
    const noArkade = buildMakerRoutes(USDT_PAIRS, ALL);
    expect(findMakerRoute(noArkade, USDT, ARKADE)).toBeNull();
    const noOnchain = buildMakerRoutes(
      {
        ...USDT_PAIRS,
        reverse: {
          BTC: { ARKD: (USDT_PAIRS.reverse as Record<string, Record<string, unknown>>).BTC.ARKD },
        },
      },
      { ...ALL, intentsReceive: true },
    );
    expect(findMakerRoute(noOnchain, USDT, ONCHAIN)).toBeNull();
    expect(findMakerRoute(noOnchain, USDT, ARKADE)).not.toBeNull();
  });

  it("subtracts the payout leg's fee from what arrives", () => {
    const routes = buildMakerRoutes(USDT_PAIRS, { ...ALL, intentsReceive: true });
    const toLightning = findMakerRoute(routes, USDT, { account: "RGB_LN", ticker: "BTC" })!;
    const toChain = findMakerRoute(routes, USDT, ONCHAIN)!;
    const send = 100_000_000; // 100 USDT
    const ln = estimateMakerRoute(toLightning, readMakerTerms(USDT_PAIRS, toLightning), send)!;
    const chain = estimateMakerRoute(toChain, readMakerTerms(USDT_PAIRS, toChain), send)!;
    expect(chain.invoiceSat).toBe(ln.invoiceSat);
    // The Lightning → BTC reverse keeps 0.5% of the invoice and its claim fee.
    expect(chain.receive).toBe(ln.invoiceSat - Math.ceil(ln.invoiceSat * 0.005) - 180);
    expect(chain.feeSat).toBeGreaterThan(ln.feeSat);
  });

  it("asks a hop payout for 1% over the maker's minimum", () => {
    const routes = buildMakerRoutes(USDT_PAIRS, { ...ALL, intentsReceive: true });
    const toLightning = findMakerRoute(routes, USDT, { account: "RGB_LN", ticker: "BTC" })!;
    const toArkade = findMakerRoute(routes, USDT, ARKADE)!;
    const asset = readMakerTerms(USDT_PAIRS, toArkade).asset!;
    expect(assetMinUnits(toLightning, asset)).toBe(1_000_000);
    expect(assetMinUnits(toArkade, asset)).toBe(1_010_000);
    expect(assetRouteLimitsText(toArkade, readMakerTerms(USDT_PAIRS, toArkade))).toMatch(
      /^1\.01 – /,
    );
    const problem = (route: typeof toArkade, send: number) =>
      assetRouteProblem({
        route,
        terms: readMakerTerms(USDT_PAIRS, route),
        estimate: estimateMakerRoute(route, readMakerTerms(USDT_PAIRS, route), send),
        balance: null,
        lbtcSat: null,
        engineReady: true,
      });
    expect(problem(toLightning, 1_000_000)).toBeNull();
    expect(problem(toArkade, 1_000_000)).toBe("belowMin");
    expect(problem(toArkade, 1_010_000)).toBeNull();
  });
});

describe("makerErrorText", () => {
  it("turns the wallet's internal amount checks into plain language", () => {
    expect(
      makerErrorText(
        "USDT-RGB → Lightning takes 10000000–900081699 units; this invoice needs about 9995220.",
      ),
    ).toMatch(/minimum/);
    expect(
      makerErrorText(
        "Submarine swap expectedAmount 21004201 is above the 20136372 the accepted pair card implies for the invoice",
      ),
    ).toMatch(/price check/);
    expect(makerErrorText('HTTP 422: {"error":"unfunded_reservation_limit"}')).toBe(
      "The maker's liquidity is reserved for pending swaps. Try again after those reservations expire.",
    );
    expect(makerErrorText("Route unavailable")).toBe("Route unavailable");
  });
});

describe("on-chain BTC to USDT on RGB", () => {
  const ONCHAIN = { account: "RGB_L1", ticker: "BTC" } as const;
  const USDT = { account: "RGB_L1", ticker: "USDT" } as const;
  const LIGHTNING = { account: "RGB_LN", ticker: "BTC" } as const;

  it("offers a submarine that pays the USDT reverse's invoice", () => {
    const route = findMakerRoute(buildMakerRoutes(PAIRS, ALL), ONCHAIN, USDT);
    expect(route?.kind).toBe("submarine");
    expect(isHopPayout(route!)).toBe(true);
  });

  it("needs both the BTC submarine and the USDT reverse published", () => {
    const noSubmarine = buildMakerRoutes({ ...PAIRS, submarine: {} }, ALL);
    expect(findMakerRoute(noSubmarine, ONCHAIN, USDT)).toBeNull();
    const noReverse = buildMakerRoutes(
      {
        ...PAIRS,
        reverse: {
          BTC: { BTC: (PAIRS.reverse as Record<string, Record<string, unknown>>).BTC.BTC },
        },
      },
      ALL,
    );
    expect(findMakerRoute(noReverse, ONCHAIN, USDT)).toBeNull();
    expect(
      findMakerRoute(buildMakerRoutes(PAIRS, { ...ALL, bitcoin: false }), ONCHAIN, USDT),
    ).toBeNull();
  });

  it("delivers what the reverse locks for the submarine's invoice", () => {
    const routes = buildMakerRoutes(PAIRS, ALL);
    const hop = findMakerRoute(routes, ONCHAIN, USDT)!;
    const reverse = findMakerRoute(routes, LIGHTNING, USDT)!;
    const send = 200_000;
    const estimate = estimateMakerRoute(hop, readMakerTerms(PAIRS, hop), send)!;
    expect(estimate.invoiceSat).toBe(
      submarineInvoiceForSend(send, readBtcLightningTerms(PAIRS, "toLightning")!),
    );
    expect(estimate.debitSat).toBe(send);
    expect(estimate.feeSat).toBe(send - estimate.invoiceSat);
    const paid = estimateMakerRoute(reverse, readMakerTerms(PAIRS, reverse), estimate.invoiceSat)!;
    expect(estimate.receive).toBe(paid.receive);
    expect(estimate.feeUsdtUnits).toBe(paid.feeUsdtUnits);
    expect(estimate.receiveDecimals).toBe(paid.receiveDecimals);
    expect(estimate.limitedSat).toBe(estimate.invoiceSat);
  });

  it("bounds the invoice by the tighter of the two pairs", () => {
    const pairs: MakerV2Pairs = {
      ...PAIRS,
      reverse: {
        BTC: {
          ...(PAIRS.reverse as Record<string, Record<string, unknown>>).BTC,
          "USDT-RGB": {
            rate: 1104,
            limits: { minimal: 50_000, maximal: 400_000 },
            fees: { percentage: 0.5, minerFees: { lockup: 200_000 } },
          },
        },
      },
    };
    const hop = findMakerRoute(buildMakerRoutes(pairs, ALL), ONCHAIN, USDT)!;
    expect(makerLimits(readMakerTerms(pairs, hop))).toEqual({ minSat: 50_000, maxSat: 400_000 });
  });
});
