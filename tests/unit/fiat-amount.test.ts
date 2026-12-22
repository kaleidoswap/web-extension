import { describe, expect, it } from "vitest";

import {
  btcToSats,
  fiatToSats,
  formatFiatBalance,
  sanitizeFiatInput,
  sanitizeBtcInput,
  satsToBtcInput,
  satsToFiatInput,
} from "@/lib/assets/fiat-amount";

const PRICE = 100_000; // 1 BTC = 100,000 units of the display currency

describe("fiat-amount", () => {
  describe("sanitizeFiatInput", () => {
    it("drops everything that is not a digit or a decimal point", () => {
      expect(sanitizeFiatInput("$12.50 usd")).toBe("12.50");
    });

    it("folds a second decimal point instead of dropping the tail", () => {
      expect(sanitizeFiatInput("12.5.7")).toBe("12.57");
    });

    it("clamps the fraction to cents", () => {
      expect(sanitizeFiatInput("12.5678")).toBe("12.56");
    });

    it("keeps a trailing point so the user can keep typing", () => {
      expect(sanitizeFiatInput("12.")).toBe("12.");
    });
  });

  describe("fiatToSats", () => {
    it("converts at the given BTC price", () => {
      expect(fiatToSats("1", PRICE)).toBe(1_000);
      expect(fiatToSats("12.50", PRICE)).toBe(12_500);
    });

    it("rounds to the nearest satoshi", () => {
      // 1 / 65,432 BTC is 1528.24... sats.
      expect(fiatToSats("1.00", 65_432)).toBe(1_528);
    });

    it("returns 0 without a price, so the amount guards still fire", () => {
      expect(fiatToSats("12.50", 0)).toBe(0);
    });

    it("returns 0 for partial or negative input", () => {
      expect(fiatToSats("", PRICE)).toBe(0);
      expect(fiatToSats(".", PRICE)).toBe(0);
      expect(fiatToSats("-5", PRICE)).toBe(0);
    });
  });

  describe("satsToFiatInput", () => {
    it("round-trips through fiatToSats", () => {
      const text = satsToFiatInput(12_500, PRICE);
      expect(text).toBe("12.50");
      expect(fiatToSats(text, PRICE)).toBe(12_500);
    });

    it("emits no grouping separators, which the parser would have to strip", () => {
      expect(satsToFiatInput(1_234_567_890, PRICE)).toBe("1234567.89");
    });

    it("is empty for a zero amount so the field shows its placeholder", () => {
      expect(satsToFiatInput(0, PRICE)).toBe("");
      expect(satsToFiatInput(12_500, 0)).toBe("");
    });
  });

  describe("formatFiatBalance", () => {
    it("groups the available balance and always shows cents", () => {
      expect(formatFiatBalance(1_234_567_890, PRICE)).toBe("1,234,567.89");
      expect(formatFiatBalance(100_000, PRICE)).toBe("100.00");
    });

    it("reads 0.00 rather than blank when there is nothing to spend", () => {
      expect(formatFiatBalance(0, PRICE)).toBe("0.00");
      expect(formatFiatBalance(100_000, 0)).toBe("0.00");
    });
  });
});

describe("BTC amount entry", () => {
  it("converts typed BTC to whole sats without float drift", () => {
    expect(btcToSats("0.1")).toBe(10_000_000);
    expect(btcToSats("0.00012345")).toBe(12_345);
    expect(btcToSats("1.5")).toBe(150_000_000);
    expect(btcToSats("0,0003")).toBe(30_000);
    expect(btcToSats(".5")).toBe(50_000_000);
    expect(btcToSats("")).toBe(0);
  });

  it("keeps at most eight decimals and one separator", () => {
    expect(sanitizeBtcInput("0.123456789")).toBe("0.12345678");
    expect(sanitizeBtcInput("1.2.3")).toBe("1.23");
    expect(sanitizeBtcInput("abc0.5")).toBe("0.5");
  });

  it("shows sats as BTC without trailing zeros", () => {
    expect(satsToBtcInput(12_345)).toBe("0.00012345");
    expect(satsToBtcInput(150_000_000)).toBe("1.5");
    expect(satsToBtcInput(100_000_000)).toBe("1");
    expect(satsToBtcInput(0)).toBe("");
  });
});
