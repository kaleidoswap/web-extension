import { describe, expect, it } from "vitest";
import { getDashboardAssetDisplayName } from "@/lib/assets/dashboard-display";

describe("getDashboardAssetDisplayName", () => {
  it.each([
    ["USDT over Liquid", "USDT", "USDT"],
    ["Tether USD over Liquid Network", "USDT", "Tether USD"],
    ["USDC via Spark", "USDC", "USDC"],
    ["Test Asset on RGB-L1", "TST", "Test Asset"],
  ])("removes a trailing network qualifier from %s", (name, ticker, expected) => {
    expect(getDashboardAssetDisplayName(name, ticker)).toBe(expected);
  });

  it("preserves ordinary asset names", () => {
    expect(getDashboardAssetDisplayName("Test Asset", "TST")).toBe("Test Asset");
  });

  it("falls back to the ticker when the name is empty or only a network qualifier", () => {
    expect(getDashboardAssetDisplayName("", "USDT")).toBe("USDT");
    expect(getDashboardAssetDisplayName("over Liquid", "USDT")).toBe("USDT");
  });
});
