import { describe, expect, test } from "vitest";
import { zbase32Encode, zbase32Decode } from "@/lib/wallet/zbase32";

describe("zbase32", () => {
  test("round-trips arbitrary byte sequences", () => {
    for (const length of [1, 2, 4, 7, 8, 16, 32, 65]) {
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) bytes[i] = (i * 37 + 11) & 0xff;
      const encoded = zbase32Encode(bytes);
      const decoded = zbase32Decode(encoded, length);
      expect(decoded).toEqual(bytes);
    }
  });

  test("empty input round-trips", () => {
    expect(zbase32Encode(new Uint8Array(0))).toBe("");
    expect(zbase32Decode("", 0)).toEqual(new Uint8Array(0));
  });

  test("rejects invalid characters", () => {
    expect(() => zbase32Decode("zzzz!zzzz", 6)).toThrow();
  });

  test("uses ybndrfg8ejkmcpqxot1uwisza345h769 alphabet", () => {
    // 0x00 0x00 → 'yy' (first two indices are 'y' and 'y')
    expect(zbase32Encode(new Uint8Array([0, 0]))).toMatch(/^y/);
  });
});
