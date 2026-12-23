import { describe, expect, it } from "vitest";

import {
  assertAssetLockupWithinBound,
  assertLiquidUsdtReverseLock,
  maxFeeBps,
  pairPartnerFeeBps,
  readAssetSubmarinePair,
} from "@/background/maker-v2-assets";
import { assertLockupWithinBound, assertReverseTerms } from "@/background/maker-v2";
import {
  estimateMakerRoute,
  partnerFeeText,
  readMakerTerms,
  type MakerRoute,
} from "@/components/swap/maker-routes";
import type { MakerV2Pairs } from "@/lib/runtime/background-api-protocol";

const PAIRS = {
  submarine: {
    BTC: {
      BTC: {
        rate: 1,
        limits: { minimal: 77_500, maximal: 2_000_000 },
        fees: { percentage: 5.3, partnerPercentage: 5, minerFees: 775 },
      },
    },
    "USDT-RGB": {
      BTC: {
        rate: 0.002198616998273948,
        limits: { minimal: 10_000_000, maximal: 988_828_887 },
        fees: { percentage: 5.65, partnerPercentage: 5, minerFees: 1_000 },
      },
    },
  },
  reverse: {
    BTC: {
      BTC: {
        rate: 1,
        limits: { minimal: 10_000, maximal: 289_483 },
        fees: { percentage: 5.4, partnerPercentage: 5, minerFees: { lockup: 1_700, claim: 200 } },
      },
      "USDT-RGB": {
        rate: 450,
        limits: { minimal: 50_000, maximal: 1_000_000 },
        fees: { percentage: 5.6, partnerPercentage: 5, minerFees: { lockup: 100_000, claim: 0 } },
      },
    },
  },
  chain: {},
} as unknown as MakerV2Pairs;

const HASH = "ab".repeat(32);
const btc = { account: "RGB_L1", ticker: "BTC" } as const;
const usdtRgb = { account: "RGB_L1", ticker: "USDT" } as const;
const lightning = { account: "RGB_LN", ticker: "BTC" } as const;

function estimate(route: MakerRoute, send: number, pairs = PAIRS) {
  return estimateMakerRoute(route, readMakerTerms(pairs, route), send)!;
}

describe("the fee bound with a declared partner fee", () => {
  // Measured on Mutinynet: 0.4% + 1,900 sat for the maker, 5% for the partner.
  const measured = {
    amountSats: 102_741,
    preimageHash: HASH,
    invoice: { satoshi: 102_741, paymentHash: HASH },
    onchainAmount: 95_294,
  };

  it("accepts the lockup once the pair declares the partner fee", () => {
    expect(() => assertReverseTerms({ ...measured, partnerFeeBps: 500 })).not.toThrow();
  });

  it("still refuses the same lockup when the pair declares none", () => {
    expect(() => assertReverseTerms(measured)).toThrow(/below the 95604 sat/);
  });

  it("refuses a lockup below what both fees explain", () => {
    expect(() =>
      assertReverseTerms({ ...measured, onchainAmount: 90_000, partnerFeeBps: 500 }),
    ).toThrow(/Refusing/);
  });

  it("caps the room a declared fee can add at the program's 10%", () => {
    expect(maxFeeBps()).toBe(500);
    expect(maxFeeBps(500)).toBe(1_000);
    expect(maxFeeBps(9_000)).toBe(1_500);
    expect(maxFeeBps(-100)).toBe(500);
    expect(maxFeeBps(Number.NaN)).toBe(500);
  });

  it("applies to BTC and asset submarines and to an L-USDT lock", () => {
    expect(() => assertLockupWithinBound(530_000, 500_000)).toThrow(/Refusing/);
    expect(() => assertLockupWithinBound(530_000, 500_000, 500)).not.toThrow();
    const asset = { expectedUnits: 530_000, invoiceSat: 500_000, satPerUnit: 1, ticker: "USDT" };
    expect(() => assertAssetLockupWithinBound(asset)).toThrow(/Refusing/);
    expect(() => assertAssetLockupWithinBound({ ...asset, partnerFeeBps: 500 })).not.toThrow();
    const lock = { onchainAmount: 470_000, amountSats: 500_000, unitsPerSat: 1 };
    expect(() => assertLiquidUsdtReverseLock(lock)).toThrow(/Refusing/);
    expect(() => assertLiquidUsdtReverseLock({ ...lock, partnerFeeBps: 500 })).not.toThrow();
  });

  it("reads the declared fee from the pair card", () => {
    expect(readAssetSubmarinePair(PAIRS.submarine, "USDT-RGB")?.partnerFeeBps).toBe(500);
    expect(pairPartnerFeeBps({ fees: { percentage: 0.4 } })).toBe(0);
    expect(pairPartnerFeeBps(undefined)).toBe(0);
  });
});

describe("the partner fee the review shows", () => {
  it("shows the amount and rate of a Lightning → BTC swap, inside the total fee", () => {
    const quote = estimate({ from: lightning, to: btc, kind: "reverse" }, 100_000);
    expect(quote.partnerFee).toEqual({ sat: 5_000, usdtUnits: 0, percents: [5] });
    expect(quote.feeSat).toBe(7_300);
    expect(partnerFeeText(quote)).toBe("5,000 sat · 5%");
  });

  it("counts both swaps of USDT on RGB → on-chain BTC", () => {
    const quote = estimate({ from: usdtRgb, to: btc, kind: "submarine" }, 50_000_000);
    expect(quote.partnerFee?.percents).toEqual([5, 5]);
    expect(quote.partnerFee?.sat).toBe(2 * Math.round(quote.invoiceSat * 0.05));
    expect(partnerFeeText(quote)).toMatch(/ sat · 5% \+ 5%$/);
    expect(quote.partnerFee!.sat).toBeLessThan(quote.feeSat);
  });

  it("splits on-chain BTC → USDT on RGB by the asset each swap charges", () => {
    const quote = estimate({ from: btc, to: usdtRgb, kind: "submarine" }, 200_000);
    expect(quote.partnerFee?.sat).toBeGreaterThan(0);
    expect(quote.partnerFee?.usdtUnits).toBeGreaterThan(0);
    expect(partnerFeeText(quote)).toMatch(/ USDT \+ [\d,]+ sat · 5% \+ 5%$/);
  });

  it("shows nothing when the maker declares no partner fee", () => {
    const pairs = JSON.parse(
      JSON.stringify(PAIRS, (key, value) => (key === "partnerPercentage" ? undefined : value)),
    ) as MakerV2Pairs;
    const quote = estimate({ from: lightning, to: btc, kind: "reverse" }, 100_000, pairs);
    expect(quote.partnerFee).toBeUndefined();
    expect(partnerFeeText(quote)).toBeNull();
  });
});
