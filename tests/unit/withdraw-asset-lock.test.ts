import { describe, expect, it } from "vitest";
import {
  canDestinationReceiveLockedAsset,
  lockedAssetFormats,
  shouldReselectLockedAsset,
} from "@/lib/transfers/withdraw-asset-lock";

describe("withdraw asset lock", () => {
  it("lets an RGB asset go to RGB and Lightning invoices only", () => {
    for (const account of ["RGB", "RGB_L1"] as const) {
      expect(canDestinationReceiveLockedAsset(account, "rgb")).toBe(true);
      expect(canDestinationReceiveLockedAsset(account, "lightning")).toBe(true);
      expect(canDestinationReceiveLockedAsset(account, "bitcoin")).toBe(false);
      expect(canDestinationReceiveLockedAsset(account, "spark")).toBe(false);
      expect(canDestinationReceiveLockedAsset(account, "crosschain")).toBe(false);
    }
  });

  it("keeps Spark, Arkade and Liquid assets on their own network", () => {
    expect(canDestinationReceiveLockedAsset("SPARK", "spark")).toBe(true);
    expect(canDestinationReceiveLockedAsset("SPARK", "crosschain")).toBe(true);
    expect(canDestinationReceiveLockedAsset("SPARK", "lightning")).toBe(false);
    expect(canDestinationReceiveLockedAsset("ARKADE", "arkade")).toBe(true);
    expect(canDestinationReceiveLockedAsset("ARKADE", "bitcoin")).toBe(false);
    expect(canDestinationReceiveLockedAsset("LIQUID", "liquid")).toBe(true);
    expect(canDestinationReceiveLockedAsset("LIQUID", "crosschain")).toBe(false);
  });

  it("refuses everything for an unknown account", () => {
    expect(canDestinationReceiveLockedAsset(undefined, "rgb")).toBe(false);
    expect(lockedAssetFormats(undefined)).toBeNull();
  });

  it("re-selects the asset only where detection falls back to BTC", () => {
    expect(shouldReselectLockedAsset("spark")).toBe(true);
    expect(shouldReselectLockedAsset("arkade")).toBe(true);
    expect(shouldReselectLockedAsset("liquid")).toBe(true);
    expect(shouldReselectLockedAsset("rgb")).toBe(false);
    expect(shouldReselectLockedAsset("lightning")).toBe(false);
  });
});
