import { describe, expect, it } from "vitest";

import {
  requireRgbInvoiceAmount,
  resolveRgbInvoiceAmount,
  UnstatableRgbAmountError,
} from "@/lib/transfers/rgb-invoice-amount";

/**
 * The property under test: the figure shown for approval and the figure sent
 * must come from the same place. The old code read `amount` for the dialog and
 * `amount ?? assignment.value` for the send, so an invoice carrying its value
 * in `assignment` displayed 0 and moved the real number.
 */
describe("resolveRgbInvoiceAmount", () => {
  it("takes a flat amount when present", () => {
    expect(resolveRgbInvoiceAmount({ amount: 42 })).toBe(42);
  });

  it("falls back to the extension's normalized assignment shape", () => {
    expect(resolveRgbInvoiceAmount({ assignment: { type: "Fungible", value: 7 } })).toBe(7);
  });

  it("falls back to rgb-lib's raw assignment shape", () => {
    // `blindReceive` takes `{ "Fungible": 100 }`, so a decoded invoice can
    // present the value under `Fungible` with no `value` key at all.
    expect(resolveRgbInvoiceAmount({ assignment: { Fungible: 100 } })).toBe(100);
  });

  it("prefers the flat amount when both are present and agree", () => {
    expect(resolveRgbInvoiceAmount({ amount: 5, assignment: { value: 5 } })).toBe(5);
  });

  it("returns null for an any-amount invoice", () => {
    // rgb-lib's "Any" assignment: a valid invoice that fixes no amount.
    expect(resolveRgbInvoiceAmount({ assignment: "Any" })).toBeNull();
    expect(resolveRgbInvoiceAmount({})).toBeNull();
  });

  it("returns null for NonFungible, which carries no unit count", () => {
    expect(resolveRgbInvoiceAmount({ assignment: "NonFungible" })).toBeNull();
  });

  it("treats zero, negative and non-numeric as unstated rather than valid", () => {
    expect(resolveRgbInvoiceAmount({ amount: 0 })).toBeNull();
    expect(resolveRgbInvoiceAmount({ amount: -3 })).toBeNull();
    expect(resolveRgbInvoiceAmount({ amount: "abc" })).toBeNull();
    expect(resolveRgbInvoiceAmount({ amount: NaN })).toBeNull();
  });

  it("accepts a numeric string, since decoders have returned both", () => {
    expect(resolveRgbInvoiceAmount({ amount: "25" })).toBe(25);
  });

  it("skips an unusable amount and still finds the assignment value", () => {
    // The exact divergence that caused the bug: amount absent or zero, value
    // present. The old dialog rendered 0 here.
    expect(resolveRgbInvoiceAmount({ amount: 0, assignment: { value: 9 } })).toBe(9);
    expect(resolveRgbInvoiceAmount({ amount: undefined, assignment: { Fungible: 9 } })).toBe(9);
  });
});

describe("requireRgbInvoiceAmount", () => {
  it("returns the amount when the invoice states one", () => {
    expect(requireRgbInvoiceAmount({ assignment: { Fungible: 12 } })).toBe(12);
  });

  it("refuses an any-amount invoice rather than defaulting to zero", () => {
    // Failing closed is the point: a dialog showing 0 while the adapter
    // attaches its own default is worse than a refusal the site can handle.
    expect(() => requireRgbInvoiceAmount({ assignment: "Any" })).toThrow(UnstatableRgbAmountError);
    expect(() => requireRgbInvoiceAmount({})).toThrow(/explicit amount/);
  });

  it("names itself, so callers can tell a refusal from a decode failure", () => {
    try {
      requireRgbInvoiceAmount({});
      throw new Error("should have thrown");
    } catch (err) {
      expect((err as Error).name).toBe("UnstatableRgbAmountError");
    }
  });
});
