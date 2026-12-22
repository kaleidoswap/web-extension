import { describe, expect, it } from "vitest";

import { getPendingAssetLayers } from "@/components/dashboard/asset-list-model";
import { deriveWalletAccounts, type WalletAccounts } from "@/lib/wallet/accounts";
import type { ProtocolStatus } from "@/lib/wallet/state";

function accounts(protocols: {
  rgb?: ProtocolStatus;
  rgbL1?: ProtocolStatus;
  spark?: ProtocolStatus;
  arkade?: ProtocolStatus;
  liquid?: ProtocolStatus;
}): WalletAccounts {
  return deriveWalletAccounts({
    protocols: {
      rgb: protocols.rgb ?? "unconfigured",
      rgbL1: protocols.rgbL1 ?? "unconfigured",
      spark: protocols.spark ?? "unconfigured",
      arkade: protocols.arkade ?? "unconfigured",
      liquid: protocols.liquid ?? "unconfigured",
    },
  });
}

const ALL = { networkFilter: "all", protocolFilter: "all" } as const;

describe("getPendingAssetLayers", () => {
  it("keeps a slot for every connected or connecting account not loaded yet", () => {
    expect(
      getPendingAssetLayers({
        ...ALL,
        accounts: accounts({ rgbL1: "connected", spark: "connected", liquid: "connecting" }),
        activeRgbAccountId: "RGB_L1",
        loadedLayers: ["SPARK"],
      }),
    ).toEqual(["RGB_L1", "LIQUID"]);
  });

  it("is empty once every listed account has loaded", () => {
    expect(
      getPendingAssetLayers({
        ...ALL,
        accounts: accounts({ rgbL1: "connected", spark: "connected" }),
        activeRgbAccountId: "RGB_L1",
        loadedLayers: ["RGB_L1", "SPARK"],
      }),
    ).toEqual([]);
  });

  it("never waits on an account that failed or is not set up", () => {
    expect(
      getPendingAssetLayers({
        ...ALL,
        accounts: accounts({ rgbL1: "error", arkade: "unconfigured" }),
        activeRgbAccountId: "RGB_L1",
        loadedLayers: [],
      }),
    ).toEqual([]);
  });

  it("only considers the RGB backing the dashboard shows", () => {
    expect(
      getPendingAssetLayers({
        ...ALL,
        accounts: accounts({ rgb: "connected", rgbL1: "connected" }),
        activeRgbAccountId: "RGB",
        loadedLayers: [],
      }),
    ).toEqual(["RGB_LN"]);
  });

  it("ignores accounts the active filter hides", () => {
    const connected = accounts({ rgbL1: "connected", spark: "connected", liquid: "connected" });
    expect(
      getPendingAssetLayers({
        accounts: connected,
        activeRgbAccountId: "RGB_L1",
        loadedLayers: [],
        networkFilter: "spark",
        protocolFilter: "all",
      }),
    ).toEqual(["SPARK"]);
    expect(
      getPendingAssetLayers({
        accounts: connected,
        activeRgbAccountId: "RGB_L1",
        loadedLayers: [],
        networkFilter: "all",
        protocolFilter: "rgb",
      }),
    ).toEqual(["RGB_L1"]);
  });
});
