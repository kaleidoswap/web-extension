import { beforeEach, describe, expect, it, vi } from "vitest";

import { initializeProtocolsFromStorage } from "@/background/accounts";
import { connectProtocolWithStorage } from "@/background/protocol-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function makeProtocolManager() {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    setActiveProtocol: vi.fn(),
    getActiveProtocol: vi.fn().mockReturnValue(null),
  } as any;
}

// Liquid mainnet is open to every wallet: a requested mainnet connect is
// honoured as asked, with no downgrade warning.
describe("Liquid mainnet connections", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("lets a fresh mainnet connect through unchanged, with no downgrade warning", async () => {
    const protocolManager = makeProtocolManager();

    const result = await connectProtocolWithStorage({
      protocolManager,
      protocol: "LIQUID",
      config: { network: "mainnet" },
      defaultMakerUrl: "https://maker.example",
      getMnemonic: async () => TEST_MNEMONIC,
    });

    expect(result.success).toBe(true);
    expect(protocolManager.connect).toHaveBeenCalledOnce();
    const engineConfig = protocolManager.connect.mock.calls[0][1] as Record<string, unknown>;
    expect(engineConfig.network).toBe("mainnet");

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const protocols = stored[STORAGE_KEYS.PROTOCOLS] as Record<string, { network?: string }>;
    expect(protocols.liquid?.network).toBe("mainnet");

    const warningStored = await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING);
    expect(warningStored[STORAGE_KEYS.LIQUID_SYNC_WARNING]).toBeUndefined();
  });

  it("lets a fresh testnet connect through unchanged, no warning", async () => {
    const protocolManager = makeProtocolManager();

    const result = await connectProtocolWithStorage({
      protocolManager,
      protocol: "LIQUID",
      config: { network: "testnet" },
      defaultMakerUrl: "https://maker.example",
      getMnemonic: async () => TEST_MNEMONIC,
    });

    expect(result.success).toBe(true);
    const engineConfig = protocolManager.connect.mock.calls[0][1] as Record<string, unknown>;
    expect(engineConfig.network).toBe("testnet");

    const warningStored = await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING);
    expect(warningStored[STORAGE_KEYS.LIQUID_SYNC_WARNING]).toBeUndefined();
  });

  it("lets a mainnet connect through unchanged when this wallet already had mainnet configured", async () => {
    seedStorage({
      [STORAGE_KEYS.PROTOCOLS]: {
        liquid: { connected: false, network: "mainnet" },
      },
    });
    const protocolManager = makeProtocolManager();

    const result = await connectProtocolWithStorage({
      protocolManager,
      protocol: "LIQUID",
      config: { network: "mainnet" },
      defaultMakerUrl: "https://maker.example",
      getMnemonic: async () => TEST_MNEMONIC,
    });

    expect(result.success).toBe(true);
    const engineConfig = protocolManager.connect.mock.calls[0][1] as Record<string, unknown>;
    expect(engineConfig.network).toBe("mainnet");

    const warningStored = await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING);
    expect(warningStored[STORAGE_KEYS.LIQUID_SYNC_WARNING]).toBeUndefined();
  });

  it("restores an existing mainnet account on cold start without being blocked", async () => {
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.PROTOCOLS]: {
        liquid: { connected: true, network: "mainnet" },
      },
    });

    const protocolManager = {
      connect: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn().mockReturnValue({
        isConnected: () => true,
        refreshBalances: vi.fn().mockResolvedValue(undefined),
      }),
      setActiveProtocol: vi.fn().mockResolvedValue(undefined),
    };

    await initializeProtocolsFromStorage({
      protocolManager: protocolManager as never,
      walletMnemonic: TEST_MNEMONIC,
    });

    expect(protocolManager.connect).toHaveBeenCalledWith(
      "LIQUID",
      expect.objectContaining({ network: "mainnet" }),
    );
  });
});
