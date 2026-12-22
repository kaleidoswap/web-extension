/**
 * UPDATE_PROTOCOL_NETWORK changes one account's network in place. Each
 * account it handles has its own branch; an account it does not handle is
 * refused up front, never routed through another account's reconnect.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { updateProtocolNetworkWithStorage } from "@/background/protocol-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { clearStorage, seedStorage } from "./setup";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function manager(connected = true) {
  const connect = vi.fn().mockResolvedValue(undefined);
  const disconnect = vi.fn().mockResolvedValue(undefined);
  const protocolManager = {
    connect,
    disconnect,
    getAdapter: vi.fn().mockReturnValue({ isConnected: () => connected }),
  };
  return { protocolManager, connect, disconnect };
}

function update(protocolManager: unknown, protocol: string, network: string) {
  return updateProtocolNetworkWithStorage({
    protocolManager: protocolManager as never,
    protocol: protocol as never,
    network: network as never,
    walletMnemonic: MNEMONIC,
    getSessionMnemonic: async () => null,
    defaultMakerUrl: "",
    defaultArkadeServerUrl: "https://ark.example",
  });
}

beforeEach(() => {
  clearStorage();
  seedStorage({
    [STORAGE_KEYS.PROTOCOLS]: {
      liquid: { connected: true, network: "testnet", esploraUrl: "https://liquid.example" },
      arkade: { connected: true, network: "signet", arkServerUrl: "https://ark.example" },
      spark: { connected: true, network: "regtest" },
    },
  });
});

describe("updateProtocolNetworkWithStorage", () => {
  it("refuses an account it has no branch for, without touching its connection or config", async () => {
    for (const protocol of ["LIQUID", "RGB_L1", "BARK"]) {
      const { protocolManager, connect, disconnect } = manager();
      await expect(update(protocolManager, protocol, "mainnet")).rejects.toThrow(/own settings/);
      expect(disconnect).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
    }
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect((stored[STORAGE_KEYS.PROTOCOLS] as { liquid: { network: string } }).liquid.network).toBe(
      "testnet",
    );
  });

  it("reconnects Arkade with its own config on an Arkade update", async () => {
    const { protocolManager, connect, disconnect } = manager();
    await update(protocolManager, "ARKADE", "mainnet");
    expect(disconnect).toHaveBeenCalledWith("ARKADE");
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith(
      "ARKADE",
      expect.objectContaining({ protocol: "ARKADE", network: "mainnet", mnemonic: MNEMONIC }),
    );
  });

  it("reconnects Spark with its own config, never Arkade's", async () => {
    const { protocolManager, connect, disconnect } = manager();
    await update(protocolManager, "SPARK", "mainnet");
    expect(disconnect).toHaveBeenCalledWith("SPARK");
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith("SPARK", {
      protocol: "SPARK",
      mnemonic: MNEMONIC,
      network: "mainnet",
    });
  });

  it("only stores the network when the account is not connected", async () => {
    const { protocolManager, connect, disconnect } = manager(false);
    await update(protocolManager, "SPARK", "mainnet");
    expect(disconnect).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect((stored[STORAGE_KEYS.PROTOCOLS] as { spark: { network: string } }).spark.network).toBe(
      "mainnet",
    );
  });
});
