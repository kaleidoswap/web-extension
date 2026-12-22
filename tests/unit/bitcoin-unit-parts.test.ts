import { describe, expect, it } from "vitest";

import { formatBitcoin, formatFiat, stripUnitLabel, unitLabel } from "@/lib/assets/bitcoin-units";

// The asset-detail Bitcoin hero renders the amount and its unit as separate
// elements. Splitting them with a regex over the formatted string duplicated the
// currency in fiat mode ("$57.43" beside a "USD" chip), because there the label
// is a code while the string carries a symbol. These cases pin every unit.

const BTC_PRICE = 100_000;

describe("stripUnitLabel", () => {
  it("removes the sats suffix", () => {
    const formatted = formatBitcoin(1_234_567, "sats");
    expect(formatted).toContain("sats");
    expect(stripUnitLabel(formatted, "sats")).toBe("1,234,567");
  });

  it("removes the BTC suffix", () => {
    const formatted = formatBitcoin(25_000, "BTC");
    expect(stripUnitLabel(formatted, "BTC")).toBe("0.00025");
  });

  it("removes the mBTC suffix", () => {
    const formatted = formatBitcoin(1_000_000, "mBTC");
    expect(stripUnitLabel(formatted, "mBTC")).toBe("10.00");
  });

  it("removes the ₿ prefix for btcOnly", () => {
    // BIP-177 renders ₿ ahead of the number, not after it.
    expect(stripUnitLabel(formatBitcoin(1_234, "btcOnly"), "btcOnly")).toBe("1,234");
    expect(stripUnitLabel(formatBitcoin(5_000, "btcOnly"), "btcOnly")).toBe("5K");
  });

  it("removes the currency symbol in fiat mode — the case a regex strip missed", () => {
    const formatted = formatFiat(100_000, BTC_PRICE, "USD");
    expect(formatted).toContain("$");
    const amount = stripUnitLabel(formatted, "fiat", "USD");
    // Neither the symbol nor the code may survive next to a "USD" chip.
    expect(amount).not.toContain("$");
    expect(amount).not.toContain("USD");
    expect(amount).toBe("100.00");
  });

  it("keeps the approximate marker on small fiat values", () => {
    // formatSmallFiat prefixes "~" below $0.005; 1 sat at $100k is $0.001.
    const formatted = formatFiat(1, BTC_PRICE, "USD");
    const amount = stripUnitLabel(formatted, "fiat", "USD");
    expect(formatted.startsWith("~")).toBe(true);
    expect(amount.startsWith("~")).toBe(true);
    expect(amount).not.toContain("$");
  });

  it("handles a non-USD currency", () => {
    const formatted = formatFiat(100_000, BTC_PRICE, "EUR");
    const amount = stripUnitLabel(formatted, "fiat", "EUR");
    expect(amount).not.toContain("€");
    expect(amount).not.toContain("EUR");
  });

  it("falls back to stripping the code when the currency is unknown to Intl", () => {
    // formatFiat's catch path emits `${currency} ${value}`.
    expect(stripUnitLabel("XYZ 12.34", "fiat", "XYZ")).toBe("12.34");
  });

  it("leaves a string alone when it does not carry its label", () => {
    expect(stripUnitLabel("1,234", "sats")).toBe("1,234");
  });

  it("never leaves the unit label in the amount, for any unit", () => {
    // Guard against a new unit being added without a matching branch.
    for (const unit of ["sats", "BTC", "mBTC", "btcOnly"] as const) {
      const amount = stripUnitLabel(formatBitcoin(1_234_567, unit), unit);
      expect(amount, `unit ${unit}`).not.toContain(unitLabel(unit));
    }
  });
});
