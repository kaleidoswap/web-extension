import { describe, expect, it } from "vitest";

import {
  decimalToBaseUnits,
  findAssetPrecision,
  formatDisplayAssetAmount,
  formatRawAmount,
  getAssetPrecisionForId,
  maxSendableRawAmount,
  parseDisplayAmount,
  sanitizeAmountInput,
} from "@/lib/assets/amounts";

import { formatAssetAmount, parseAssetAmount, validateNumberInput } from "@/components/deposit/amount-helpers";

describe("asset-amounts", () => {
  const assets = [
    { asset_id: "BTC", precision: 8 },
    { asset_id: "rgb:usdt", precision: 2 },
  ];

  it("uses zero precision for bitcoin ids", () => {
    expect(getAssetPrecisionForId(assets, "BTC")).toBe(0);
  });

  it("formats raw asset amounts using asset precision", () => {
    expect(formatRawAmount(12345, 2)).toBe("123.45");
  });

  it("parses display amounts back into raw integer units", () => {
    expect(parseDisplayAmount("123.45", 2)).toBe(12345);
  });

  it("preserves the last unit when formatting and parsing a large Max amount", () => {
    const raw = 9_007_199_254_740_991;
    expect(formatRawAmount(raw, 2)).toBe("90,071,992,547,409.91");
    expect(parseDisplayAmount("90,071,992,547,409.91", 2)).toBe(raw);
  });

  it("round-trips generated raw balances through send and receive at precisions 0–18", () => {
    // Fixed-seed 53-bit LCG. BigInt divisions are the oracle for displayed amounts.
    const mask = (1n << 53n) - 1n;
    let state = 0x5500n;
    for (let precision = 0; precision <= 18; precision++) {
      const scale = 10n ** BigInt(precision);
      const asset = { asset_id: "rgb:test", ticker: "TEST", precision };
      for (let i = 0; i < 64; i++) {
        state = (state * 6_364_136_223_846_793_005n + 1n) & mask;
        const raw = Number(state);
        const whole = (state / scale).toString();
        const fraction = (state % scale).toString().padStart(precision, "0");
        const exact = precision ? whole + "." + fraction : whole;
        const sendText = formatRawAmount(raw, precision);
        const receiveText = formatAssetAmount(raw, asset);
        expect(receiveText.replaceAll(",", "")).toBe(exact);
        expect(parseAssetAmount(exact, asset)).toBe(raw);
        expect(parseDisplayAmount(exact, precision)).toBe(raw);
        expect(parseDisplayAmount(sendText, precision)).toBe(raw);
        if (precision <= 8) expect(formatDisplayAssetAmount(raw, precision)).toBe(sendText);
      }
    }
  });

  it.each([
    ["9,007,199,254,740,992", 0],
    ["9007199254740993", 0],
    ["90,071,992,547,409.92", 2],
    ["90,071,992,547,409.91001", 2],
    ["0.009007199254740992", 18],
  ])("rejects overflow on both sides of a transfer: %s", (text, precision) => {
    const asset = { asset_id: "rgb:test", ticker: "TEST", precision };
    expect(parseDisplayAmount(text, precision)).toBeNaN();
    expect(parseAssetAmount(validateNumberInput(text, precision), asset)).toBeNaN();
  });

  it("rounds excess decimal places only within the range of exact raw units", () => {
    expect(parseDisplayAmount("90,071,992,547,409.9049", 2)).toBe(Number.MAX_SAFE_INTEGER - 1);
    expect(parseDisplayAmount("90,071,992,547,409.9050", 2)).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseDisplayAmount("90,071,992,547,409.9100", 2)).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseDisplayAmount("0.500", 0)).toBe(0); // Fractional sats are invalid in Send.
    expect(parseAssetAmount("0.500", { asset_id: "BTC", ticker: "BTC" })).toBe(1);
  });

  it("also preserves higher token precision in formatted send and receive amounts", () => {
    for (const precision of [19, 20, 24, 255]) {
      const raw = Number.MAX_SAFE_INTEGER;
      const text = formatRawAmount(raw, precision);
      expect(parseDisplayAmount(text, precision)).toBe(raw);
      expect(parseAssetAmount(text, {asset_id: "token", ticker: "T", precision})).toBe(raw);
    }
  });

  describe("formatDisplayAssetAmount", () => {
    it("keeps the zeros of whole amounts", () => {
      expect(formatDisplayAssetAmount(125_000_000, 5)).toBe("1,250");
      expect(formatDisplayAssetAmount(10_000_000, 5)).toBe("100");
      expect(formatDisplayAssetAmount(100_000_000, 5)).toBe("1,000");
    });

    it("drops only trailing fraction zeros", () => {
      expect(formatDisplayAssetAmount(125_050_000, 5)).toBe("1,250.5");
      expect(formatDisplayAssetAmount(100, 6)).toBe("0.0001");
    });

    it("caps the fraction at 8 digits and rounds precision-0 assets", () => {
      expect(formatDisplayAssetAmount(123_456_789_012, 10)).toBe("12.3456789");
      expect(formatDisplayAssetAmount(1250, 0)).toBe("1,250");
    });
  });

  describe("maxSendableRawAmount", () => {
    it("reserves the fee so amount+fee fits the balance (the Max bug)", () => {
      // 25,000 sats balance, ~335 sat fee → Max must fill 24,665, not 25,000.
      expect(maxSendableRawAmount(25_000, 335)).toBe(24_665);
    });

    it("sends the whole balance when no fee is reserved (LN/L2/asset amounts)", () => {
      expect(maxSendableRawAmount(25_000, 0)).toBe(25_000);
    });

    it("clamps to zero when the fee exceeds the balance", () => {
      expect(maxSendableRawAmount(200, 335)).toBe(0);
    });

    it("returns zero for an empty balance", () => {
      expect(maxSendableRawAmount(0, 335)).toBe(0);
    });

    it("floors fractional inputs to whole raw units", () => {
      expect(maxSendableRawAmount(24_665.9, 335.4)).toBe(24_330);
    });
  });

  describe("sanitizeAmountInput", () => {
    it("does not infer sats grouping from a missing or zero token precision", () => {
      const precision = getAssetPrecisionForId([], "token");
      expect(sanitizeAmountInput("12.345", precision)).toBe("12");
      expect(sanitizeAmountInput("12,345", precision)).toBe("12");
      expect(sanitizeAmountInput("150.505", 0)).toBe("150");
      expect(sanitizeAmountInput("1,2500", 0, true)).toBe("1,2500");
    });
    it("reads dots and commas as grouping in whole-unit amounts", () => {
      expect(sanitizeAmountInput("29,000", 0, true)).toBe("29,000");
      expect(sanitizeAmountInput("29.000", 0, true)).toBe("29,000");
      expect(sanitizeAmountInput("1.250.000 sats", 0, true)).toBe("1,250,000");
      expect(sanitizeAmountInput("29000", 0, true)).toBe("29,000");
      expect(parseDisplayAmount(sanitizeAmountInput("29.000", 0, true), 0)).toBe(29_000);
    });

    it.each(["1500.50", "1,5", "29,00", "29,0001", "1,2500"])(
      "blocks incomplete or ambiguous sats: %s",
      (input) => {
        expect(parseDisplayAmount(sanitizeAmountInput(input, 0, true), 0)).toBe(0);
      },
    );

    it("groups sats as they are typed", () => {
      let value = "";
      for (const char of "50000000") value = sanitizeAmountInput(value + char, 0, true, value);
      expect(value).toBe("50,000,000");
      expect(parseDisplayAmount(value, 0)).toBe(50_000_000);
      // One digit typed into or deleted from grouping the field placed.
      expect(sanitizeAmountInput("5,0000", 0, true, "5,000")).toBe("50,000");
      expect(sanitizeAmountInput("50,00", 0, true, "50,000")).toBe("5,000");
      expect(sanitizeAmountInput("5,1000", 0, true, "5,000")).toBe("51,000");
    });

    it("never regroups separators the user placed", () => {
      // "29,00" could be a backspace on "29,000" — only the previous value tells.
      expect(sanitizeAmountInput("29,00", 0, true, "")).toBe("29,00");
      expect(sanitizeAmountInput("29,00", 0, true, "5,000")).toBe("29,00");
      expect(parseDisplayAmount(sanitizeAmountInput("29,00", 0, true, ""), 0)).toBe(0);
      expect(sanitizeAmountInput("1,23,456", 0, true, "")).toBe("1,23,456");
      let value = "";
      for (const char of "1500.50") value = sanitizeAmountInput(value + char, 0, true, value);
      expect(parseDisplayAmount(value, 0)).toBe(0);
    });

    it("preserves every keystroke until grouping is complete", () => {
      let value = "";
      for (const char of "29,000") value = sanitizeAmountInput(value + char, 0, true);
      expect(value).toBe("29,000");
      expect(parseDisplayAmount(value, 0)).toBe(29000);
      expect(parseDisplayAmount(sanitizeAmountInput("1,23,456", 0, true), 0)).toBe(123456);
      expect(parseDisplayAmount("29,", 0)).toBe(0);
    });

    it("keeps one decimal point truncated to the asset precision", () => {
      expect(sanitizeAmountInput("0,5", 2)).toBe("0.5");
      expect(sanitizeAmountInput("1,234.56789", 2)).toBe("1234.56");
      expect(sanitizeAmountInput("1.2.3", 6)).toBe("1.23");
      expect(sanitizeAmountInput("1.", 8)).toBe("1.");
      expect(sanitizeAmountInput("abc", 8)).toBe("");
    });
  });

  describe("decimalToBaseUnits", () => {
    it("shifts an exact decimal by the precision without floats", () => {
      expect(decimalToBaseUnits("2", 8)).toBe(200_000_000);
      expect(decimalToBaseUnits("0.1", 8)).toBe(10_000_000);
      expect(decimalToBaseUnits("1.000001", 6)).toBe(1_000_001);
      expect(decimalToBaseUnits("0.00000001", 8)).toBe(1);
      expect(decimalToBaseUnits("1.5", 0)).toBeNull();
      expect(decimalToBaseUnits("42", 0)).toBe(42);
    });

    it("refuses more decimals than the asset has, and anything that is not a decimal", () => {
      expect(decimalToBaseUnits("0.000000001", 8)).toBeNull();
      expect(decimalToBaseUnits("1e-7", 8)).toBeNull();
      expect(decimalToBaseUnits("2junk", 8)).toBeNull();
      expect(decimalToBaseUnits("-1", 8)).toBeNull();
      expect(decimalToBaseUnits("", 8)).toBeNull();
      expect(decimalToBaseUnits("99999999999999999999", 8)).toBeNull();
    });
  });

  describe("findAssetPrecision", () => {
    it("returns null for an asset the wallet has no metadata for", () => {
      expect(findAssetPrecision(assets, "rgb:usdt")).toBe(2);
      expect(findAssetPrecision(assets, "BTC")).toBe(0);
      expect(findAssetPrecision(assets, "unknown")).toBeNull();
      expect(findAssetPrecision([{ asset_id: "x", precision: null }], "x")).toBeNull();
    });
  });
});
