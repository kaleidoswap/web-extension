import { describe, it, expect } from "vitest";
import {
  formatWithdrawSourceAmount,
  pickSparkTxHash,
  resolveWithdrawDepositAmount,
  toSafeSparkSendAmount,
  toWithdrawRawAmount,
  walletBalanceToRawString,
} from "@/hooks/use-crosschain-withdraw";
import {
  formatSmallUnits,
  fromFixedDecimalUnits,
  toFixedDecimalUnits,
  isValidEvmAddress,
  describePollFailure,
  describeOrchestraFee,
  routeHops,
  MAX_QUOTE_REFRESHES,
  quoteRefreshDelayMs,
} from "@/lib/bridge/orchestra-ui";
import {
  ORCHESTRA_AUTH_ERROR_CODE,
  ORCHESTRA_ORIGIN_ERROR_CODE,
} from "@/protocols/spark/orchestra-client";

const FIRST_UNSAFE_INTEGER = "9007199254740993";

describe("cross-chain Withdraw wallet balance boundary", () => {
  it.each([
    [1, "1"],
    [123.999, "123"],
    [0.999, "0"],
    [1e21, "1000000000000000000000"],
  ] as const)("canonicalizes finite positive wallet balance %s", (balance, expected) => {
    expect(walletBalanceToRawString(balance)).toBe(expected);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "maps invalid wallet balance %s to zero",
    (balance) => {
      expect(walletBalanceToRawString(balance)).toBe("0");
    },
  );

  it.each(["", "1e+21", "1.5", "-1", "NaN"])(
    "degrades malformed external source amount %s safely",
    (raw) => {
      expect(formatWithdrawSourceAmount(raw, "BTC", "sats")).toBe("Amount unavailable");
      expect(formatWithdrawSourceAmount(raw, "USDB", "sats")).toBe("Amount unavailable");
    },
  );

  it("still formats exact unsafe integer strings without rounding", () => {
    expect(formatWithdrawSourceAmount(FIRST_UNSAFE_INTEGER, "BTC", "sats")).toBe(
      "9,007,199,254,740,993 sats",
    );
    expect(formatWithdrawSourceAmount(FIRST_UNSAFE_INTEGER, "USDB", "sats")).toBe(
      "9,007,199,254.740993 USDB",
    );
  });
});

describe("cross-chain Withdraw raw amount precision", () => {
  it("keeps an unsafe integer exact from decimal input through string-capable quote paths", () => {
    expect(toWithdrawRawAmount(FIRST_UNSAFE_INTEGER, 0)).toBe(FIRST_UNSAFE_INTEGER);
    expect(toWithdrawRawAmount("9007199254.740993", 6)).toBe(FIRST_UNSAFE_INTEGER);

    expect(resolveWithdrawDepositAmount({ amountIn: FIRST_UNSAFE_INTEGER }, "send", "1")).toBe(
      FIRST_UNSAFE_INTEGER,
    );
    expect(
      resolveWithdrawDepositAmount(
        { amountIn: "1", requiredAmountIn: FIRST_UNSAFE_INTEGER },
        "receive",
        "1",
      ),
    ).toBe(FIRST_UNSAFE_INTEGER);
  });

  it.each(["USDB", "BTC"])(
    "rejects %s before its number-only Spark send boundary",
    (sourceAsset) => {
      expect(() => toSafeSparkSendAmount(FIRST_UNSAFE_INTEGER, sourceAsset)).toThrow(
        `This ${sourceAsset} withdrawal amount is too large for the Spark wallet. Enter a smaller amount.`,
      );
    },
  );

  it("leaves normal BTC/USDB amounts unchanged at the Spark boundary", () => {
    expect(toSafeSparkSendAmount("5000", "BTC")).toBe(5000);
    expect(toSafeSparkSendAmount("10000000", "USDB")).toBe(10_000_000);
    expect(toSafeSparkSendAmount(String(Number.MAX_SAFE_INTEGER), "USDB")).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });
});

describe("formatSmallUnits", () => {
  it("preserves every fractional digit for ETH, SOL, and custom decimal scales", () => {
    expect(formatSmallUnits("999822653105250", 18)).toBe("0.00099982265310525");
    expect(formatSmallUnits("123456789", 9)).toBe("0.123456789");
    expect(formatSmallUnits("123456789012", 12)).toBe("0.123456789012");
  });

  it("formats raw integers above Number.MAX_SAFE_INTEGER exactly", () => {
    expect(formatSmallUnits("900719925474099312345678", 6)).toBe("900,719,925,474,099,312.345678");
  });

  it("keeps thousands separators and trims fractional trailing zeros at 6 and 8 decimals", () => {
    expect(formatSmallUnits("1234567890", 6)).toBe("1,234.56789");
    expect(formatSmallUnits("123456780000", 8)).toBe("1,234.5678");
  });

  it.each(["1e+22", "0.019"])("degrades malformed raw amount %s safely", (raw) => {
    expect(formatSmallUnits(raw, 6)).toBe("Amount unavailable");
  });

  it.each([-1, 1.5])("degrades invalid decimal scale %s safely", (decimals) => {
    expect(formatSmallUnits("1234567890", decimals)).toBe("Amount unavailable");
  });

  it("formats signed integer amounts exactly", () => {
    expect(formatSmallUnits("-1234567890", 6)).toBe("-1,234.56789");
  });
});

describe("pickSparkTxHash", () => {
  it("extracts txId from SparkAdapter.sendAsset (the USDB/token path)", () => {
    // Regression: sendAsset returns { txId } (capital I). If this isn't matched
    // the USDB withdraw sends funds and then throws before submitting the order,
    // orphaning the transfer.
    expect(pickSparkTxHash({ txId: "abc123" })).toBe("abc123");
  });

  it("extracts paymentHash from the BTC lightning path", () => {
    expect(pickSparkTxHash({ paymentHash: "ph-1" })).toBe("ph-1");
  });

  it("supports the other historical field names", () => {
    expect(pickSparkTxHash({ txHash: "h" })).toBe("h");
    expect(pickSparkTxHash({ txid: "l" })).toBe("l");
    expect(pickSparkTxHash({ transferId: "t" })).toBe("t");
    expect(pickSparkTxHash({ id: "i" })).toBe("i");
  });

  it("returns empty string when no id field is present or value is non-string", () => {
    expect(pickSparkTxHash({})).toBe("");
    expect(pickSparkTxHash(null)).toBe("");
    expect(pickSparkTxHash(undefined)).toBe("");
    expect(pickSparkTxHash({ txId: 123 })).toBe("");
  });
});

describe("fromFixedDecimalUnits (Max-button safe inverse)", () => {
  it("round-trips with toFixedDecimalUnits for USDB (6) and BTC (8) decimals", () => {
    for (const decimals of [6, 8, 18, 0]) {
      for (const raw of ["0", "1", "1000", "123456789", "1000000000000000000"]) {
        const human = fromFixedDecimalUnits(raw, decimals);
        expect(toFixedDecimalUnits(human, decimals)).toBe(raw === "0" ? "0" : raw);
      }
    }
  });

  it("never emits scientific notation for tiny balances (1 sat)", () => {
    const human = fromFixedDecimalUnits("1", 8);
    expect(human).toBe("0.00000001");
    expect(human).not.toMatch(/e/i);
    // ...and it feeds straight back to exactly 1 smallest unit.
    expect(toFixedDecimalUnits(human, 8)).toBe("1");
  });

  it("strips trailing-zero fraction and leading zeros", () => {
    expect(fromFixedDecimalUnits("1500000", 6)).toBe("1.5");
    expect(fromFixedDecimalUnits("2000000", 6)).toBe("2");
  });
});

describe("isValidEvmAddress (EIP-55)", () => {
  it("accepts all-lowercase and all-uppercase (no checksum to verify)", () => {
    expect(isValidEvmAddress("0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed")).toBe(true);
    expect(isValidEvmAddress("0x5AAEB6053F3E94C9B9A09F33669435E7EF1BEAED")).toBe(true);
  });

  it("accepts a correct mixed-case checksum and rejects a wrong one", () => {
    expect(isValidEvmAddress("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed")).toBe(true);
    expect(isValidEvmAddress("0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed")).toBe(false);
  });

  it("rejects malformed input", () => {
    expect(isValidEvmAddress("0x1234")).toBe(false);
    expect(isValidEvmAddress("nope")).toBe(false);
  });
});

describe("describePollFailure", () => {
  it("names the missing-Origin rejection as a tracking problem, not a failed transfer", () => {
    // The order itself is usually fine — only our ability to read its status is
    // broken — so the copy must not imply the money is stuck.
    expect(describePollFailure(`${ORCHESTRA_ORIGIN_ERROR_CODE}: whatever the API said`)).toBe(
      "tracking unavailable",
    );
  });

  it("distinguishes a rejected key from a dead connection", () => {
    expect(describePollFailure(`${ORCHESTRA_AUTH_ERROR_CODE}: nope`)).toBe(
      "service rejected the request",
    );
    expect(describePollFailure("TypeError: Failed to fetch")).toBe("no connection");
  });

  it("falls back to a generic phrase for unrecognised errors", () => {
    expect(
      describePollFailure("Orchestra API GET /v1/orchestration/status failed (500): boom"),
    ).toBe("status service unreachable");
  });
});

describe("describeOrchestraFee", () => {
  it("computes the share from the real amounts, not the API's floor-capped feeBps", () => {
    // Live case that exposed the bug: bridging 2 USDT, the fee bottoms out at a
    // flat 0.01 USDC. The API still reports 10 bps, but the user pays 0.5%.
    const out = describeOrchestraFee(
      { feeAmount: "10000", totalFeeAmount: "10000", feeAsset: "USDC", feeBps: 10 },
      { sourceAmountRaw: "2000000", sourceAsset: "USDT", destAsset: "BTC" },
    );
    expect(out?.text).toBe("0.01 USDC (~0.5%)");
    // The fee isn't charged in the asset being sent — say so.
    expect(out?.note).toBe("charged in USDC on the routing leg");
  });

  it("matches the nominal rate once the amount clears the floor", () => {
    const out = describeOrchestraFee(
      { totalFeeAmount: "99842", feeAsset: "USDC", feeBps: 10 },
      { sourceAmountRaw: "100000000", sourceAsset: "USDT", destAsset: "BTC" },
    );
    expect(out?.text).toBe("0.099842 USDC (~0.1%)");
  });

  it("measures against the receive leg when that is what shares the fee asset", () => {
    // Spark BTC → USDC: the source is BTC, so only the destination is comparable.
    // estimatedOut is post-fee, so the share is of the gross (out + fee).
    const out = describeOrchestraFee(
      { totalFeeAmount: "96828", feeAsset: "USDC", feeBps: 14 },
      {
        sourceAmountRaw: "100000",
        sourceAsset: "BTC",
        destAmountRaw: "64710000",
        destAsset: "USDC",
      },
    );
    expect(out?.text).toBe("0.096828 USDC (0.15%)");
    expect(out?.note).toBe("charged in USDC on the routing leg");
  });

  it("drops the % when no leg is comparable, and the note when the fee is in the sent asset", () => {
    const incomparable = describeOrchestraFee(
      { totalFeeAmount: "1500", feeAsset: "BTC", feeBps: 10 },
      { sourceAmountRaw: "5000000", sourceAsset: "USDT", destAsset: "USDC" },
    );
    // A sats fee can't honestly be expressed as a share of a USDT amount.
    expect(incomparable?.text).toBe("1,500 sats");

    const sameAsset = describeOrchestraFee(
      { totalFeeAmount: "5000", feeAsset: "USDT", feeBps: 10 },
      { sourceAmountRaw: "5000000", sourceAsset: "USDT" },
    );
    expect(sameAsset?.text).toBe("0.005 USDT (0.1%)");
    expect(sameAsset?.note).toBeUndefined();
  });

  it("prefers totalFeeAmount, falls back to the rate, and hides a fee-less payload", () => {
    expect(
      describeOrchestraFee({ feeAmount: "10000", totalFeeAmount: "25000", feeAsset: "USDC" })?.text,
    ).toBe("0.025 USDC");
    expect(describeOrchestraFee({ feeBps: 25 })?.text).toBe("0.25%");
    expect(describeOrchestraFee({ totalFeeAmount: "0", feeAsset: "USDC" })).toBeNull();
    expect(describeOrchestraFee(null)).toBeNull();
  });
});

describe("routeHops", () => {
  it("reads the hop array that /estimate and /quote return", () => {
    expect(routeHops(["USDT", "USDC", "USDB", "BTC"])).toEqual(["USDT", "USDC", "USDB", "BTC"]);
  });

  it("falls back to the endpoints of a /routes route object", () => {
    expect(routeHops({ sourceAsset: "BTC", destinationAsset: "USDC" })).toEqual(["BTC", "USDC"]);
  });

  it("returns nothing usable for junk", () => {
    expect(routeHops(undefined)).toEqual([]);
    expect(routeHops({})).toEqual([]);
    expect(routeHops([null, "USDC", ""])).toEqual(["USDC"]);
  });
});

describe("quoteRefreshDelayMs", () => {
  it("backs off after each failure, then stops", () => {
    const delays = Array.from({ length: MAX_QUOTE_REFRESHES + 1 }, (_, n) =>
      quoteRefreshDelayMs(n),
    );
    expect(delays).toEqual([0, 2_000, 4_000, 8_000, 16_000, null]);
  });
});
