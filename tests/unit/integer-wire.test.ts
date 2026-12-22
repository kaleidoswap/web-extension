import { describe, expect, it } from "vitest";
import { bigintToSafeNumber, bigintToWireInteger } from "@/lib/runtime/integer-wire";

describe("integer wire encoding", () => {
  it("keeps safe integers numeric", () => {
    expect(bigintToWireInteger(42n)).toBe(42);
    expect(bigintToWireInteger(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("serializes unsafe integers as exact decimal strings", () => {
    const value = BigInt(Number.MAX_SAFE_INTEGER) + 2n;
    expect(bigintToWireInteger(value)).toBe("9007199254740993");
    expect(bigintToWireInteger(-value)).toBe("-9007199254740993");
  });

  it("rejects unsafe conversion for number-only models", () => {
    expect(bigintToSafeNumber(100n, "balance")).toBe(100);
    expect(() => bigintToSafeNumber(BigInt(Number.MAX_SAFE_INTEGER) + 1n, "balance")).toThrow(
      /safe integer range/,
    );
  });
});
