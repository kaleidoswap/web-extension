import { describe, expect, it } from "vitest";

import { getAssignmentAmount, getTransferAmount } from "@/protocols/rgb/assignment";

describe("RGB assignment amount helpers", () => {
  it("reads rgb-lib enum-shaped fungible assignments", () => {
    expect(getAssignmentAmount({ Fungible: 42 } as never)).toBe(42);
  });

  it("sums enum-shaped transfer assignments when requested_assignment is absent", () => {
    expect(
      getTransferAmount({
        assignments: [{ Fungible: 10 }, { Fungible: 15 }] as never,
      }),
    ).toBe(25);
  });

  it("counts a NonFungible assignment as one token in every shape", () => {
    expect(getAssignmentAmount("NonFungible")).toBe(1);
    expect(getAssignmentAmount({ type: "NonFungible" })).toBe(1);
    expect(getAssignmentAmount({ NonFungible: null })).toBe(1);
    expect(getTransferAmount({ assignments: [{ type: "NonFungible" }] as never })).toBe(1);
  });

  it("keeps the other shapes: typed, untyped value, and non-amount rights", () => {
    expect(getAssignmentAmount({ type: "Fungible", value: "7" })).toBe(7);
    expect(getAssignmentAmount({ value: 5 })).toBe(5);
    expect(getAssignmentAmount({ type: "ReplaceRight" })).toBe(0);
    expect(getAssignmentAmount({ type: "Any" })).toBe(0);
    expect(getAssignmentAmount(null)).toBe(0);
  });
});
