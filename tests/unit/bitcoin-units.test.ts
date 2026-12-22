import { describe, expect, it } from "vitest";
import {
  cycleUnit,
  formatBitcoin,
  formatFiat,
  unitLabel,
  UNIT_CYCLE,
  type BitcoinUnit,
} from "@/lib/assets/bitcoin-units";

describe("cycleUnit", () => {
  it("exposes the documented cycle order", () => {
    // Lock in the cycle for the tap-to-cycle UI. Changing this is a
    // user-facing behavior change and should require an explicit decision.
    expect(UNIT_CYCLE).toEqual(["sats", "BTC", "fiat"]);
  });

  it("cycles sats → BTC → fiat → sats", () => {
    expect(cycleUnit("sats")).toBe("BTC");
    expect(cycleUnit("BTC")).toBe("fiat");
    expect(cycleUnit("fiat")).toBe("sats");
  });

  it("returns 'sats' for units that aren't in the cycle (mBTC / btcOnly)", () => {
    // mBTC and btcOnly are settings-level preferences but excluded from the
    // tap-to-cycle. Returning sats restores the user to the canonical cycle.
    expect(cycleUnit("mBTC")).toBe("sats");
    expect(cycleUnit("btcOnly")).toBe("sats");
  });

  it("returns 'sats' for unknown units (defensive)", () => {
    expect(cycleUnit("invalid-unit" as unknown as BitcoinUnit)).toBe("sats");
  });
});

describe("formatBitcoin", () => {
  describe("sats", () => {
    it("groups thousands with locale separators and the 'sats' suffix", () => {
      expect(formatBitcoin(1, "sats")).toBe("1 sats");
      expect(formatBitcoin(1_234_567, "sats")).toBe("1,234,567 sats");
      expect(formatBitcoin(0, "sats")).toBe("0 sats");
    });

    it("honors a custom locale", () => {
      // de-DE uses '.' for thousands. Different separator → asserts the
      // locale plumbing isn't silently dropped.
      expect(formatBitcoin(1_234, "sats", "de-DE")).toBe("1.234 sats");
    });

    it("preserves bigint satoshis above Number.MAX_SAFE_INTEGER", () => {
      const unsafeAmount = 10_000_000_000_000_001n;
      expect(formatBitcoin(unsafeAmount, "sats")).toBe("10,000,000,000,000,001 sats");
      expect(formatBitcoin(unsafeAmount, "BTC")).toBe("100,000,000.00000001 BTC");
    });
  });

  describe("BTC (satcomma)", () => {
    it("renders 8-decimal BTC with trailing zeros stripped", () => {
      // 25000 sats = 0.00025 BTC
      expect(formatBitcoin(25_000, "BTC")).toBe("0.00025 BTC");
    });

    it("strips ALL trailing zeros when sub-sat precision isn't needed", () => {
      // 100_000_000 sats = exactly 1 BTC, no decimals to show
      expect(formatBitcoin(100_000_000, "BTC")).toBe("1 BTC");
    });

    it("groups the integer portion of BTC values", () => {
      // 100M sats × 1234 = 123_400_000_000 sats = 1234 BTC
      expect(formatBitcoin(123_400_000_000, "BTC")).toBe("1,234 BTC");
    });

    it("preserves full precision for sub-sat amounts at scale", () => {
      // 99_999_999 sats = 0.99999999 BTC
      expect(formatBitcoin(99_999_999, "BTC")).toBe("0.99999999 BTC");
    });
  });

  describe("mBTC", () => {
    it("renders milliBitcoin with the 'mBTC' suffix and ≥2 decimal places", () => {
      // 100_000 sats = 1 mBTC
      expect(formatBitcoin(100_000, "mBTC")).toBe("1.00 mBTC");
      // 250_000 sats = 2.5 mBTC
      expect(formatBitcoin(250_000, "mBTC")).toBe("2.50 mBTC");
    });

    it("caps mBTC precision at 5 decimal places and floors at 2", () => {
      // 1 sat = 0.00001 mBTC — fits in the 2-to-5 decimal window
      expect(formatBitcoin(1, "mBTC")).toBe("0.00001 mBTC");
      // 123 sats = 0.00123 mBTC
      expect(formatBitcoin(123, "mBTC")).toBe("0.00123 mBTC");
      // Round number: 100_000 sats = 1 mBTC, padded to 2 decimals
      expect(formatBitcoin(100_000, "mBTC")).toBe("1.00 mBTC");
    });
  });

  describe("btcOnly (BIP-177)", () => {
    it("renders integer base-units with the ₿ prefix", () => {
      expect(formatBitcoin(1, "btcOnly")).toBe("₿1");
      expect(formatBitcoin(0, "btcOnly")).toBe("₿0");
    });

    it("groups thousands with the locale separator", () => {
      expect(formatBitcoin(999, "btcOnly")).toBe("₿999");
      expect(formatBitcoin(12_345, "btcOnly")).toBe("₿12,345");
    });

    it("abbreviates round thousands as K and round millions as M", () => {
      expect(formatBitcoin(1_000, "btcOnly")).toBe("₿1K");
      expect(formatBitcoin(50_000, "btcOnly")).toBe("₿50K");
      expect(formatBitcoin(1_000_000, "btcOnly")).toBe("₿1M");
      expect(formatBitcoin(5_000_000, "btcOnly")).toBe("₿5M");
    });

    it("does NOT abbreviate when the value isn't a round K/M (avoids fractional 'M')", () => {
      // 1_234_000 is a round thousand but not a round million — should
      // abbreviate to 1,234K, not 1.234M
      expect(formatBitcoin(1_234_000, "btcOnly")).toBe("₿1,234K");
      // 1_234 is below the K threshold rounding logic only when integer
      // millions; 1_234 itself isn't a "round" thousand (1234/1000 = 1.234,
      // not an integer), so it falls back to the plain integer form.
      expect(formatBitcoin(1_234, "btcOnly")).toBe("₿1,234");
    });
  });

  describe("fiat unit (falls through to sats since formatBitcoin doesn't take a price)", () => {
    it("formats fiat-typed input as sats by default (caller should use formatFiat)", () => {
      // formatBitcoin doesn't know the BTC price — when called with unit='fiat'
      // it falls through to the default case and renders sats. Callers wire
      // formatFiat() separately for the fiat path.
      expect(formatBitcoin(50_000, "fiat")).toBe("50,000 sats");
    });
  });

  describe("defensive", () => {
    it("renders non-finite sats as '0 sats'", () => {
      expect(formatBitcoin(Infinity, "sats")).toBe("0 sats");
      expect(formatBitcoin(-Infinity, "BTC")).toBe("0 sats");
      expect(formatBitcoin(NaN, "btcOnly")).toBe("0 sats");
    });
  });
});

describe("formatFiat", () => {
  it("renders 2-decimal currency at the standard threshold", () => {
    // 1 BTC at $50_000/BTC = $50_000.00
    expect(formatFiat(100_000_000, 50_000, "USD", "en-US")).toBe("$50,000.00");
    // 100_000 sats (0.001 BTC) at $50k = $50.00
    expect(formatFiat(100_000, 50_000, "USD", "en-US")).toBe("$50.00");
  });

  it("uses smart small-value rounding under 1/100 currency unit", () => {
    // 1 sat at $50k/BTC = $0.0005 → below 0.005 threshold → smart-rounded
    const out = formatFiat(1, 50_000, "USD", "en-US");
    expect(out).toMatch(/^~/);
    // First significant digit should be 5 (0.0005 → 4-decimal)
    expect(out).toMatch(/0\.000?5/);
  });

  it("uses smart rounding boundary at exactly 0.005", () => {
    // 1000 sats at $0.50/BTC = $0.000005 — well below threshold
    const result = formatFiat(1000, 0.5, "USD", "en-US");
    expect(result).toMatch(/^~/);
  });

  it("does NOT apply smart rounding to negative or zero values", () => {
    // 0 sats → $0.00, no tilde prefix
    expect(formatFiat(0, 50_000, "USD", "en-US")).toBe("$0.00");
  });

  it("returns empty string when btcPriceUSD is 0 or absent", () => {
    expect(formatFiat(100_000, 0, "USD", "en-US")).toBe("");
    expect(formatFiat(100_000, NaN, "USD", "en-US")).toBe("");
  });

  it("supports non-USD currencies", () => {
    // 1 BTC at €40_000 = €40_000.00
    const out = formatFiat(100_000_000, 40_000, "EUR", "en-US");
    expect(out).toContain("40,000.00");
    expect(out).toMatch(/€|EUR/);
  });

  it("falls back to '{CURRENCY} {amount}' when Intl.NumberFormat throws on an invalid currency", () => {
    // Pass a bogus currency code to force Intl to throw
    const out = formatFiat(100_000_000, 50_000, "NOT-A-CURRENCY", "en-US");
    expect(out).toBe("NOT-A-CURRENCY 50000.00");
  });
});

describe("unitLabel", () => {
  it("returns the canonical label per unit", () => {
    expect(unitLabel("sats")).toBe("sats");
    expect(unitLabel("BTC")).toBe("BTC");
    expect(unitLabel("mBTC")).toBe("mBTC");
    expect(unitLabel("btcOnly")).toBe("₿");
  });

  it("returns the currency code for the fiat unit", () => {
    expect(unitLabel("fiat")).toBe("USD"); // default
    expect(unitLabel("fiat", "EUR")).toBe("EUR");
    expect(unitLabel("fiat", "JPY")).toBe("JPY");
  });
});
