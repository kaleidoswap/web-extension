/**
 * The swap screen's Bitcoin ⇄ Lightning model: the maker's terms as its pair
 * tables publish them, and what a stored swap shows at each maker status.
 */

import { describe, expect, it } from "vitest";

import {
  amountProblem,
  estimateReverseReceiveSat,
  estimateUsdtReceiveUnits,
  formatUsdt,
  looksLikeBolt11,
  makerFeeSat,
  normalizeInvoice,
  readBtcLightningTerms,
  readUsdtRgbTerms,
  reversePayoutOf,
  reverseSteps,
  selectMakerSwapsForActivity,
  submarineSteps,
  swapPhase,
  swapRouteLabel,
  swapStatusLabel,
} from "@/components/swap/btc-lightning-model";
import type { MakerV2Pairs, MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";

/** The signet maker's tables, trimmed to the BTC rows (2026-10-10). */
const PAIRS: MakerV2Pairs = {
  submarine: {
    BTC: {
      BTC: {
        pairId: "BTC/BTC",
        rate: 1,
        limits: { minimal: 10_000, maximal: 1_109_850, maximalZeroConf: 0 },
        fees: { percentage: 0.5, minerFees: 180 },
      },
    },
    "L-BTC": { BTC: { limits: { minimal: 50_000, maximal: 1 }, fees: { percentage: 0.1 } } },
  },
  reverse: {
    BTC: {
      BTC: {
        pairId: "BTC/BTC",
        limits: { minimal: 10_000, maximal: 259_869 },
        fees: { percentage: 0.5, minerFees: { lockup: 0, claim: 180 } },
      },
    },
  },
  chain: {},
};

function summary(over: Partial<MakerV2SwapSummary> = {}): MakerV2SwapSummary {
  return {
    id: "s1",
    pairId: "BTC/BTC",
    chain: "bitcoin",
    expectedAmount: 50_430,
    invoiceAmount: 50_000,
    funded: true,
    kind: "submarine",
    claimed: false,
    claimConfirmed: false,
    lockupLost: false,
    createdAt: 1,
    fundedTxid: "ab".repeat(32),
    refundable: false,
    timedOut: false,
    refunded: false,
    ...over,
  };
}

describe("maker terms", () => {
  it("reads both route shapes off the pair tables", () => {
    expect(readBtcLightningTerms(PAIRS, "toLightning")).toEqual({
      minSat: 10_000,
      maxSat: 1_109_850,
      feePercent: 0.5,
      minerFeeSat: 180,
    });
    expect(readBtcLightningTerms(PAIRS, "toBitcoin")).toEqual({
      minSat: 10_000,
      maxSat: 259_869,
      feePercent: 0.5,
      minerFeeSat: 180,
    });
    expect(readBtcLightningTerms(null, "toLightning")).toBeNull();
    expect(
      readBtcLightningTerms({ submarine: {}, reverse: {}, chain: {} }, "toBitcoin"),
    ).toBeNull();
  });

  it("estimates the maker's cut and enforces its limits", () => {
    const terms = readBtcLightningTerms(PAIRS, "toBitcoin")!;
    expect(makerFeeSat(50_000, terms)).toBe(250 + 180);
    expect(estimateReverseReceiveSat(50_000, terms)).toBe(49_570);
    expect(amountProblem(9_999, terms)).toEqual({ kind: "min", limitSat: terms.minSat });
    expect(amountProblem(300_000, terms)).toEqual({ kind: "max", limitSat: terms.maxSat });
    expect(amountProblem(50_000, terms)).toBeNull();
  });

  it("recognises BOLT11 invoices on the networks the maker serves", () => {
    expect(looksLikeBolt11("lntbs500u1p...")).toBe(true);
    expect(looksLikeBolt11("lightning:lnbc1u1p...")).toBe(true);
    expect(looksLikeBolt11("tb1qaddress")).toBe(false);
    expect(normalizeInvoice("  lightning:lntbs1x  ")).toBe("lntbs1x");
  });
});

describe("Bitcoin → Lightning progress", () => {
  it("walks lockup → confirmation → payment", () => {
    expect(submarineSteps(summary(), "transaction.mempool").map((s) => s.status)).toEqual([
      "done",
      "active",
      "pending",
    ]);
    expect(submarineSteps(summary(), "transaction.confirmed").map((s) => s.status)).toEqual([
      "done",
      "done",
      "active",
    ]);
    expect(submarineSteps(summary(), "invoice.paid").map((s) => s.status)).toEqual([
      "done",
      "done",
      "done",
    ]);
    expect(swapPhase(summary(), "transaction.claimed")).toBe("done");
  });

  it("turns a maker failure into a refund step", () => {
    const failed = summary({ status: "invoice.failedToPay", refundable: true });
    const steps = submarineSteps(failed);
    expect(steps.map((s) => s.id)).toEqual(["lockup", "confirm", "pay", "refund"]);
    expect(steps[2].status).toBe("failed");
    expect(swapPhase(failed)).toBe("failed");
    expect(swapStatusLabel(failed)).toBe("Refundable");
    const refunded = summary({ status: "invoice.failedToPay", refunded: true, refundTxid: "ff" });
    expect(submarineSteps(refunded).at(-1)?.status).toBe("done");
    expect(swapStatusLabel(refunded)).toBe("Refunded");
  });
});

describe("an expired funding never seen on chain", () => {
  const unsent = summary({
    pairId: "USDT-RGB/BTC",
    funded: true,
    fundingUnresolved: true,
    fundedTxid: undefined,
    fundingNotSeen: true,
    status: "swap.expired",
  });

  it("shows it as probably not sent, with no refund", () => {
    const steps = submarineSteps(unsent);
    expect(steps.map((s) => [s.id, s.label, s.status])).toEqual([
      ["lockup", "USDT probably not sent", "failed"],
    ]);
    expect(swapPhase(unsent)).toBe("failed");
    expect(swapStatusLabel(unsent)).toBe("Probably not sent");
  });

  it("leaves Activity's swap section", () => {
    expect(selectMakerSwapsForActivity([unsent])).toEqual({ attention: [], recent: [] });
  });
});

describe("Lightning → Bitcoin progress", () => {
  const reverse = (over: Partial<MakerV2SwapSummary> = {}) =>
    summary({ kind: "reverse", funded: false, fundedTxid: undefined, ...over });

  it("waits for the payment, then the lockup, then the claim", () => {
    expect(reverseSteps(reverse({ status: "swap.created" })).map((s) => s.status)).toEqual([
      "active",
      "pending",
      "pending",
    ]);
    expect(swapStatusLabel(reverse({ status: "swap.created" }))).toBe("Awaiting payment");
    expect(reverseSteps(reverse(), "transaction.mempool").map((s) => s.status)).toEqual([
      "done",
      "active",
      "pending",
    ]);
    expect(reverseSteps(reverse(), "transaction.confirmed").map((s) => s.status)).toEqual([
      "done",
      "done",
      "active",
    ]);
    const claimed = reverse({ claimed: true, claimTxid: "cc".repeat(32) });
    expect(swapStatusLabel(claimed)).toBe("Claim pending");
    const confirmed = reverse({ claimed: true, claimConfirmed: true });
    expect(reverseSteps(confirmed).map((s) => s.status)).toEqual(["done", "done", "done"]);
    expect(swapPhase(confirmed)).toBe("done");
  });

  it("follows the wallet's own chain check when the maker keeps an RGB lock at mempool", () => {
    // The maker never moves an RGB lock past `transaction.mempool`; the
    // wallet records the lock and its depth on each claim attempt.
    const seen = reverse({
      lockupTxid: "aa".repeat(32),
      lockupConfirmations: 1,
      lockupConfirmationsNeeded: 3,
    });
    expect(reverseSteps(seen, "swap.created").map((s) => s.status)).toEqual([
      "done",
      "active",
      "pending",
    ]);
    const deep = reverse({
      lockupTxid: "aa".repeat(32),
      lockupConfirmations: 3,
      lockupConfirmationsNeeded: 3,
    });
    expect(reverseSteps(deep, "transaction.mempool").map((s) => s.status)).toEqual([
      "done",
      "done",
      "active",
    ]);
  });

  it("calls a swap the maker gave up on expired, unless a claim is out", () => {
    expect(swapPhase(reverse({ status: "invoice.expired" }))).toBe("failed");
    expect(swapStatusLabel(reverse({ status: "invoice.expired" }))).toBe("Expired");
    expect(swapPhase(reverse({ status: "swap.expired", claimed: true }))).toBe("pending");
    expect(swapPhase(reverse({ lockupLost: true }))).toBe("failed");
  });
});

describe("Lightning → USDT-RGB terms", () => {
  const pairs = {
    submarine: {},
    chain: {},
    reverse: {
      BTC: {
        "USDT-RGB": {
          rate: 817.3,
          limits: { minimal: 50_000, maximal: 30_000_000 },
          fees: { percentage: 0.5, minerFees: { lockup: 2_500_000, claim: 200 } },
        },
      },
    },
  } as unknown as MakerV2Pairs;

  it("reads the rate and the USDT lockup fee", () => {
    expect(readUsdtRgbTerms(pairs)).toEqual({
      minSat: 50_000,
      maxSat: 30_000_000,
      feePercent: 0.5,
      unitsPerSat: 817.3,
      lockupFeeUnits: 2_500_000,
    });
    expect(readUsdtRgbTerms({ ...pairs, reverse: {} } as MakerV2Pairs)).toBeNull();
  });

  it("estimates the USDT a payment locks and formats six-decimal units", () => {
    const terms = readUsdtRgbTerms(pairs)!;
    // 50,000 sat × 817.3 = 40.865 USDT, less 0.5% and the 2.5 USDT lockup fee.
    expect(estimateUsdtReceiveUnits(50_000, terms)).toBe(38_160_675);
    expect(formatUsdt(38_160_675)).toBe("38.16 USDT");
  });

  it("names the route and the payout of a stored swap", () => {
    expect(swapRouteLabel({ pairId: "BTC/USDT-RGB", kind: "reverse" })).toBe("Lightning → USDT");
    expect(swapRouteLabel({ pairId: "BTC/BTC", kind: "reverse" })).toBe("Lightning → Bitcoin");
    expect(reversePayoutOf({ pairId: "BTC/USDT-RGB" })).toBe("USDT-RGB");
    expect(reversePayoutOf({ pairId: "BTC/L-BTC" })).toBe("L-BTC");
  });
});
