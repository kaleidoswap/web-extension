import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  connectProtocolWithStorage,
  disconnectProtocolWithStorage,
} from "@/background/protocol-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { BARK_ESPLORA_URLS, BARK_SERVER_URLS } from "@/lib/config";
import { clearStorage } from "./setup";

// The disconnect path stops the lifecycle alarm; the shared chrome stub has
// no alarms surface.
const alarms = { get: vi.fn(), create: vi.fn(), clear: vi.fn() };
(globalThis as unknown as { chrome: { alarms: typeof alarms } }).chrome.alarms = alarms;

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function makeProtocolManager() {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    setActiveProtocol: vi.fn(),
    getActiveProtocol: vi.fn().mockReturnValue("BARK"),
  } as never as Parameters<typeof connectProtocolWithStorage>[0]["protocolManager"] & {
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  };
}

describe("connectProtocolWithStorage — bark", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("fills in Second's endpoints and marks the account connected", async () => {
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "BARK",
      config: { network: "signet" },
      defaultMakerUrl: "https://maker.example",
      getMnemonic: async () => TEST_MNEMONIC,
    });

    const engineConfig = protocolManager.connect.mock.calls[0][1] as Record<string, unknown>;
    expect(engineConfig.arkServerUrl).toBe(BARK_SERVER_URLS.signet);
    expect(engineConfig.esploraUrl).toBe(BARK_ESPLORA_URLS.signet);
    expect(engineConfig.mnemonic).toBe(TEST_MNEMONIC);
    // Wallet.open does not check the mnemonic against the stored database, so
    // the name has to carry the network.
    expect(engineConfig.dbName).toBe("bark-signet");

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const bark = stored[STORAGE_KEYS.PROTOCOLS].bark;
    expect(bark.connected).toBe(true);
    expect(bark.network).toBe("signet");
    // The seed is injected per connect, never written down.
    expect(bark.mnemonic).toBeUndefined();
  });

  it("refuses to open a mainnet wallet while the account is signet-only", async () => {
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "BARK",
      config: { network: "mainnet" },
      defaultMakerUrl: "https://maker.example",
      getMnemonic: async () => TEST_MNEMONIC,
    });

    const engineConfig = protocolManager.connect.mock.calls[0][1] as Record<string, unknown>;
    expect(engineConfig.network).toBe("signet");
    expect(engineConfig.arkServerUrl).toBe(BARK_SERVER_URLS.signet);

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].bark.network).toBe("signet");
  });

  it("fails loudly without a seed instead of opening an empty wallet", async () => {
    const protocolManager = makeProtocolManager();

    await expect(
      connectProtocolWithStorage({
        protocolManager,
        protocol: "BARK",
        config: { network: "signet" },
        defaultMakerUrl: "https://maker.example",
        getMnemonic: async () => null,
      }),
    ).rejects.toThrow(/mnemonic/i);
    expect(protocolManager.connect).not.toHaveBeenCalled();
  });

  it("clears the connected flag on disconnect", async () => {
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "BARK",
      config: { network: "signet" },
      defaultMakerUrl: "https://maker.example",
      getMnemonic: async () => TEST_MNEMONIC,
    });
    await disconnectProtocolWithStorage({ protocolManager, protocol: "BARK" });

    // The wallet is gone; nothing should keep waking the worker for it.
    expect(alarms.clear).toHaveBeenCalledWith("barkLifecycle");

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].bark.connected).toBe(false);
    expect(protocolManager.disconnect).toHaveBeenCalledWith("BARK");
  });
});
