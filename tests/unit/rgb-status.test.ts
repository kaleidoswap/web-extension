import { describe, expect, it } from "vitest";
import { deriveWalletAccounts } from "@/lib/wallet/accounts";
import { DEFAULT_ACCOUNT_NETWORKS, type WalletAccountNetwork } from "@/lib/wallet/networks";
import { getRgbStatus } from "@/lib/wallet/rgb-status";

function accounts(network: WalletAccountNetwork, local: boolean, node: boolean) {
  return deriveWalletAccounts({
    protocols: {
      rgbL1: local ? "connected" : "unconfigured",
      rgb: node ? "connected" : "unconfigured",
      spark: "unconfigured",
      arkade: "unconfigured",
    },
    accountNetworks: {
      ...DEFAULT_ACCOUNT_NETWORKS,
      RGB_L1: { network, networkChangedAt: null },
      RGB: { network: "signet", networkChangedAt: null },
    },
  });
}

describe("RGB settings status", () => {
  it.each([
    ["signet", "Signet"],
    ["mutinynet", "Mutinynet"],
    ["testnet", "Testnet"],
    ["mainnet", "Mainnet"],
    ["regtest", "Regtest"],
  ] as const)("labels the active on-device network %s", (network, label) => {
    expect(getRgbStatus(accounts(network, true, false))).toMatchObject({
      networkLabel: label,
      headerLabel: `Connected · Node-less · ${label}`,
    });
  });

  it("uses the same active mode for the tile and header during reconnection", () => {
    const status = getRgbStatus(accounts("mainnet", true, true), { alias: "Test node" });
    expect(status.mode).toBe("node-less");
    expect(status.tileDescription).toBe(
      getRgbStatus(accounts("mainnet", true, false)).tileDescription,
    );
  });

  it("retains the legacy network label and alias for an external node", () => {
    const status = getRgbStatus(accounts("signet", false, true), { alias: "Test node" });
    expect(status.networkLabel).toBe("Mutinynet");
    expect(status.tileDescription).toContain("Test node");
  });
});
