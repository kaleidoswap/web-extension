import { describe, expect, it } from "vitest";

import {
  deriveDashboardConnectionStatus,
  getActiveDashboardRgbAccountId,
  getRgbBalanceCacheKey,
  getVisibleDashboardRgbAssets,
} from "@/lib/dashboard-network-summary";
import { deriveWalletAccounts } from "@/lib/wallet/accounts";
import type { UnifiedAssetView } from "@/types/wallet";

function rgbAsset(protocol: "RGB_LN" | "RGB_L1", assetId: string): UnifiedAssetView {
  const accountId = protocol === "RGB_L1" ? "RGB_L1" : "RGB";
  return {
    key: `${accountId}:${protocol}:${assetId}:onchain`,
    asset_id: assetId,
    ticker: protocol === "RGB_L1" ? "L1" : "RLN",
    name: protocol === "RGB_L1" ? "RGB L1 asset" : "stale RLN asset",
    protocol,
    layer: protocol,
    precision: 0,
    accountId,
    assetFamily: "RGB",
    isNativeBtc: false,
    balance: {
      total: 1,
      available: 1,
      pending: 0,
      locked: 0,
      settled: 1,
      future: 1,
      spendable: 1,
      offchain_outbound: 0,
      offchain_inbound: 0,
    },
    capabilities: {
      canSend: true,
      canReceive: true,
      canSwap: false,
      supportsLightning: protocol === "RGB_LN",
      supportsOnchain: true,
    },
  };
}

describe("dashboard RGB backing isolation", () => {
  it("selects RGB_L1 when it is connected even if a stale RLN configuration remains", () => {
    const accounts = deriveWalletAccounts({
      protocols: {
        spark: "connected",
        arkade: "connected",
        rgb: "unconfigured",
        rgbL1: "connected",
      },
      rgbConfigured: true,
      rgbL1Configured: true,
    });

    expect(getActiveDashboardRgbAccountId(accounts)).toBe("RGB_L1");
  });

  it("drops stale RGB_LN assets deterministically in RGB_L1-only mode", () => {
    const inventory = [rgbAsset("RGB_LN", "rgb:stale-rln"), rgbAsset("RGB_L1", "rgb:l1")];

    expect(
      getVisibleDashboardRgbAssets(inventory, "RGB_L1").map((asset) => asset.asset_id),
    ).toEqual(["rgb:l1"]);
  });

  it("uses backing-specific balance cache keys so an RLN balance cannot hydrate RGB_L1", () => {
    expect(getRgbBalanceCacheKey("RGB")).toBe("balance:onchain:RGB_LN");
    expect(getRgbBalanceCacheKey("RGB_L1")).toBe("balance:onchain:RGB_L1");
  });
});

describe("dashboard live connection status", () => {
  it("does not call configured RGB_LN connected without adapter and node readiness", () => {
    expect(
      deriveDashboardConnectionStatus({
        configured: true,
        adapterConnected: false,
        adapterStatus: "unconfigured",
        requiresNodeReadiness: true,
        nodeInfo: null,
        nodeInfoLoading: false,
        nodeInfoError: null,
        walletUnlocking: false,
      }),
    ).toBe("unavailable");

    expect(
      deriveDashboardConnectionStatus({
        configured: true,
        adapterConnected: true,
        adapterStatus: "connected",
        requiresNodeReadiness: true,
        nodeInfo: {},
        nodeInfoLoading: false,
        nodeInfoError: null,
        walletUnlocking: false,
      }),
    ).toBe("unavailable");
  });

  it("reports connecting while a configured adapter or node probe is still starting", () => {
    expect(
      deriveDashboardConnectionStatus({
        configured: true,
        adapterConnected: true,
        adapterStatus: "connected",
        requiresNodeReadiness: true,
        nodeInfo: null,
        nodeInfoLoading: true,
        nodeInfoError: null,
        walletUnlocking: false,
      }),
    ).toBe("connecting");
  });

  it("reports connected only after the live node probe identifies the RLN node", () => {
    expect(
      deriveDashboardConnectionStatus({
        configured: true,
        adapterConnected: true,
        adapterStatus: "connected",
        requiresNodeReadiness: true,
        nodeInfo: { pubkey: `02${"11".repeat(32)}`, network: "regtest" },
        nodeInfoLoading: false,
        nodeInfoError: null,
        walletUnlocking: false,
      }),
    ).toBe("connected");
  });
});
