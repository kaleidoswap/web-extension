import { describe, expect, it } from "vitest";

import { isWithdrawAmountEnterable } from "@/lib/transfers/withdraw-amount-entry";

const base = { decodedLnInvoice: null, decodedRgbInvoice: null } as const;

describe("isWithdrawAmountEnterable", () => {
  it("asks for an amount on every address that carries none", () => {
    for (const addressType of ["bitcoin", "spark", "arkade", "liquid"] as const) {
      expect(isWithdrawAmountEnterable({ ...base, addressType })).toBe(true);
    }
  });

  it("asks for an amount on LNURL and lightning-address destinations", () => {
    expect(isWithdrawAmountEnterable({ ...base, addressType: "lightning-address" })).toBe(true);
    expect(isWithdrawAmountEnterable({ ...base, addressType: "lnurl-pay" })).toBe(true);
  });

  it("hides the field when the invoice already fixes the amount", () => {
    expect(
      isWithdrawAmountEnterable({
        ...base,
        addressType: "lightning",
        decodedLnInvoice: {
          paymentHash: "h",
          amount: 1_000,
          expiresAt: 0,
          destination: "d",
        },
      }),
    ).toBe(false);
  });

  it("keeps the field for a zero-amount invoice", () => {
    expect(
      isWithdrawAmountEnterable({
        ...base,
        addressType: "lightning",
        decodedLnInvoice: { paymentHash: "h", expiresAt: 0, destination: "d" },
      }),
    ).toBe(true);
  });

  it("hides the field when an RGB invoice carries an assignment", () => {
    expect(
      isWithdrawAmountEnterable({
        ...base,
        addressType: "rgb",
        decodedRgbInvoice: { assignment: { type: "Fungible", value: 42 } },
      }),
    ).toBe(false);
    expect(
      isWithdrawAmountEnterable({ ...base, addressType: "rgb", decodedRgbInvoice: null }),
    ).toBe(true);
  });

  it("asks for nothing on an undecided destination", () => {
    expect(isWithdrawAmountEnterable({ ...base, addressType: "unknown" })).toBe(false);
    expect(isWithdrawAmountEnterable({ ...base, addressType: "invalid" })).toBe(false);
  });
});
