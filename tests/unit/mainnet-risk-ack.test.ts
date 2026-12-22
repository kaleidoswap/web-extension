import { describe, expect, it } from "vitest";
import { storedMainnetRiskAck } from "@/store/slices/preferences.slice";

describe("stored mainnet risk acknowledgement", () => {
  it("keeps an explicit acknowledgement", () => {
    expect(storedMainnetRiskAck(100, 200)).toBe(200);
  });

  it("asks again when the terms were accepted on test networks only", () => {
    expect(storedMainnetRiskAck(100, false)).toBeNull();
  });

  it("treats an acknowledgement from before the split as covering the risk", () => {
    expect(storedMainnetRiskAck(100, undefined)).toBe(100);
  });

  it("is unset on a fresh profile", () => {
    expect(storedMainnetRiskAck(null, undefined)).toBeNull();
  });
});
