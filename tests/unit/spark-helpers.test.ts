import { describe, expect, it, vi } from "vitest";
import {
  isEmptyBalance,
  parseSdkExpiryMs,
  rawTokenIdFromBech32mTokenId,
  rawTokenIdFromBytes,
  tokenRefsMatch,
  txHashFromBytes,
  u8aToBigInt,
  u8aToHex,
  withTimeout,
} from "@/protocols/spark/helpers";

describe("withTimeout", () => {
  it("forwards the resolved value when the inner promise settles in time", async () => {
    await expect(
      withTimeout(Promise.resolve(42), 100, "label"),
    ).resolves.toBe(42);
  });

  it("forwards the rejection when the inner promise rejects in time", async () => {
    await expect(
      withTimeout(Promise.reject(new Error("inner fail")), 100, "label"),
    ).rejects.toThrow("inner fail");
  });

  it("rejects with a labelled timeout error when the inner promise stalls", async () => {
    vi.useFakeTimers();
    try {
      const pending = new Promise<number>(() => {
        /* never resolves */
      });
      const wrapped = withTimeout(pending, 50, "spark.getBalance");
      vi.advanceTimersByTime(60);
      await expect(wrapped).rejects.toThrow(
        "spark.getBalance timed out after 50ms",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("isEmptyBalance", () => {
  it("is true for the canonical zero-sats + empty-tokenBalances snapshot", () => {
    expect(isEmptyBalance({ balance: 0n, tokenBalances: new Map() })).toBe(true);
  });

  it("is true when balance is omitted (BigInt(undefined ?? 0) === 0n)", () => {
    expect(isEmptyBalance({ tokenBalances: new Map() })).toBe(true);
  });

  it("is true when tokenBalances is not a Map (treated as 0 tokens)", () => {
    // Defensive: SDK shape drift shouldn't bypass the empty check.
    expect(isEmptyBalance({ balance: 0n, tokenBalances: undefined })).toBe(true);
    expect(isEmptyBalance({ balance: 0n, tokenBalances: {} })).toBe(true);
  });

  it("is false when there are sats", () => {
    expect(isEmptyBalance({ balance: 1n, tokenBalances: new Map() })).toBe(false);
  });

  it("is false when there are token balances", () => {
    const tokens = new Map<string, unknown>([["btkn1xyz", 100n]]);
    expect(isEmptyBalance({ balance: 0n, tokenBalances: tokens })).toBe(false);
  });

  it("coerces non-bigint balance shapes safely", () => {
    // SDK occasionally returns number or string in transitional builds — the
    // helper should still classify zero correctly without throwing.
    expect(isEmptyBalance({ balance: 0, tokenBalances: new Map() })).toBe(true);
    expect(isEmptyBalance({ balance: "0", tokenBalances: new Map() })).toBe(
      true,
    );
    expect(isEmptyBalance({ balance: 5, tokenBalances: new Map() })).toBe(false);
  });
});

describe("u8aToHex", () => {
  it("returns lowercase hex with leading zeros preserved", () => {
    expect(u8aToHex(new Uint8Array([0, 1, 15, 16, 255]))).toBe("00010f10ff");
  });

  it("returns the empty string for an empty array", () => {
    expect(u8aToHex(new Uint8Array())).toBe("");
  });
});

describe("u8aToBigInt", () => {
  it("treats input as big-endian", () => {
    // 0x0001 = 1, 0x0100 = 256, 0xff = 255
    expect(u8aToBigInt(new Uint8Array([0, 1]))).toBe(1n);
    expect(u8aToBigInt(new Uint8Array([1, 0]))).toBe(256n);
    expect(u8aToBigInt(new Uint8Array([0xff]))).toBe(255n);
  });

  it("returns 0n for an empty array", () => {
    expect(u8aToBigInt(new Uint8Array())).toBe(0n);
  });

  it("handles 128-bit (16-byte) inputs without precision loss", () => {
    // Max uint128 = 2^128 - 1
    const all_ff = new Uint8Array(16).fill(0xff);
    expect(u8aToBigInt(all_ff)).toBe(2n ** 128n - 1n);
  });
});

describe("txHashFromBytes", () => {
  it("hex-encodes then normalizes — produces a lowercase hex string", () => {
    const bytes = new Uint8Array([0xab, 0xcd, 0xef, 0x12]);
    expect(txHashFromBytes(bytes)).toBe("abcdef12");
  });
});

describe("rawTokenIdFromBytes", () => {
  it("returns empty string when bytes are undefined", () => {
    expect(rawTokenIdFromBytes(undefined)).toBe("");
  });

  it("hex-encodes and normalizes the bytes", () => {
    expect(rawTokenIdFromBytes(new Uint8Array([0xab, 0xcd]))).toBe("abcd");
  });
});

describe("rawTokenIdFromBech32mTokenId", () => {
  it("returns empty string for falsy input", () => {
    expect(rawTokenIdFromBech32mTokenId(undefined)).toBe("");
    expect(rawTokenIdFromBech32mTokenId("")).toBe("");
  });

  it("returns empty string for unparseable input", () => {
    expect(rawTokenIdFromBech32mTokenId("not-bech32m")).toBe("");
    expect(rawTokenIdFromBech32mTokenId("0xdeadbeef")).toBe("");
  });

  it("decodes the project's canonical USDB token id back to raw hex", () => {
    // Canonical USDB mainnet token id from MEMORY.md
    const usdb = "btkn1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qztux87";
    const raw = rawTokenIdFromBech32mTokenId(usdb);
    expect(raw).toMatch(/^[0-9a-f]{64}$/);
    // Round-trip via the canonical form — the same id should decode to the
    // same raw hex on every call.
    expect(rawTokenIdFromBech32mTokenId(usdb)).toBe(raw);
  });
});

describe("tokenRefsMatch", () => {
  it("returns false when either side is falsy / blank", () => {
    expect(tokenRefsMatch(undefined, "btkn1abc")).toBe(false);
    expect(tokenRefsMatch("btkn1abc", undefined)).toBe(false);
    expect(tokenRefsMatch("", "btkn1abc")).toBe(false);
    expect(tokenRefsMatch("  ", "btkn1abc")).toBe(false);
  });

  it("matches identical strings directly (no decoding needed)", () => {
    expect(tokenRefsMatch("btkn1xyz", "btkn1xyz")).toBe(true);
  });

  it("trims whitespace before comparison", () => {
    expect(tokenRefsMatch("  btkn1xyz  ", "btkn1xyz")).toBe(true);
  });

  it("matches bech32m token id against its raw hex form", () => {
    const usdb = "btkn1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qztux87";
    const raw = rawTokenIdFromBech32mTokenId(usdb);
    expect(tokenRefsMatch(usdb, raw)).toBe(true);
    expect(tokenRefsMatch(raw, usdb)).toBe(true);
  });

  it("returns false for two different bech32m ids", () => {
    expect(
      tokenRefsMatch(
        "btkn1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qztux87",
        "btkn1zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzznm6vmx",
      ),
    ).toBe(false);
  });
});

describe("parseSdkExpiryMs", () => {
  it("returns undefined for falsy values", () => {
    expect(parseSdkExpiryMs(undefined)).toBeUndefined();
    expect(parseSdkExpiryMs(null)).toBeUndefined();
    expect(parseSdkExpiryMs(0)).toBeUndefined();
    expect(parseSdkExpiryMs("")).toBeUndefined();
  });

  it("returns the ms timestamp from a Date instance", () => {
    const d = new Date(1_700_000_000_000);
    expect(parseSdkExpiryMs(d)).toBe(1_700_000_000_000);
  });

  it("returns undefined for an Invalid Date", () => {
    expect(parseSdkExpiryMs(new Date("nonsense"))).toBeUndefined();
  });

  it("returns finite numbers unchanged", () => {
    expect(parseSdkExpiryMs(1_700_000_000_000)).toBe(1_700_000_000_000);
  });

  it("returns undefined for Infinity / NaN numbers", () => {
    expect(parseSdkExpiryMs(Infinity)).toBeUndefined();
    expect(parseSdkExpiryMs(-Infinity)).toBeUndefined();
    expect(parseSdkExpiryMs(NaN)).toBeUndefined();
  });

  it("parses ISO-8601 strings", () => {
    expect(parseSdkExpiryMs("2023-11-14T22:13:20.000Z")).toBe(1_700_000_000_000);
  });

  it("returns undefined for unparseable strings", () => {
    expect(parseSdkExpiryMs("nope")).toBeUndefined();
  });

  it("returns undefined for non-Date/number/string shapes", () => {
    expect(parseSdkExpiryMs({ ts: 123 })).toBeUndefined();
    expect(parseSdkExpiryMs([1, 2])).toBeUndefined();
    expect(parseSdkExpiryMs(true)).toBeUndefined();
  });
});
