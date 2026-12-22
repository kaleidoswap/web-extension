import { describe, expect, it } from "vitest";

import { assertLockupWithinBound, maxLockupFor } from "@/background/maker-v2";

/**
 * A submarine-swap client is the only party holding both halves: the invoice
 * it wants paid and the lockup the maker asks it to fund. Nothing else can
 * contradict a create response that quotes an amount the invoice does not
 * justify, and a refund only returns a lockup the maker failed — an over-sized
 * lockup the maker pays out is simply gone.
 *
 * The bound is enforced twice against these same functions — at create,
 * before anything fundable is persisted, and again immediately before the
 * send — so the properties below cover both call sites.
 */
describe("maker-v2 lockup bound", () => {
  it("allows the fee the maker actually adds to the lockup", () => {
    // The identity submarine path adds its fees to the lockup rather than
    // deducting them from the invoice, so a lockup slightly above the invoice
    // is the normal case, not an attack.
    expect(() => assertLockupWithinBound(50_500, 50_000)).not.toThrow();
    expect(() => assertLockupWithinBound(50_000, 50_000)).not.toThrow();
  });

  it("refuses a lockup the invoice cannot justify", () => {
    // The issue's scenario: a 50 000 sat invoice answered with a 5 000 000
    // sat lockup, which the panel would otherwise render as a bare number.
    expect(() => assertLockupWithinBound(5_000_000, 50_000)).toThrow(/refusing/i);
    // And the quieter version: a units bug is a factor of 1e8 on this pair,
    // but it fails for the same reason at any size.
    expect(() => assertLockupWithinBound(60_000, 50_000)).toThrow(/50000 sat invoice/);
  });

  it("caps a single swap while the refund path is unproven", () => {
    // A big invoice does not buy unbounded exposure: the module's contract is
    // that a stalled swap may not come back, so one swap's downside is capped.
    expect(maxLockupFor(10_000_000)).toBe(1_000_000);
    expect(() => assertLockupWithinBound(1_500_000, 10_000_000)).toThrow(/1000000 sat/);
  });

  it("fails closed on amounts it cannot reason about", () => {
    // An amountless invoice has nothing to bound against; refusing beats
    // funding on a number with no reference.
    expect(() => assertLockupWithinBound(50_000, 0)).toThrow(/no amount/);
    expect(() => assertLockupWithinBound(50_000, Number.NaN)).toThrow(/no amount/);
    expect(() => assertLockupWithinBound(0, 50_000)).toThrow(/no usable lockup/);
    expect(() => assertLockupWithinBound(Number.NaN, 50_000)).toThrow(/no usable lockup/);
  });
});
