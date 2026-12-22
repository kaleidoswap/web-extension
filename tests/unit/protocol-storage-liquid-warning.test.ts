import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  connectProtocolWithStorage,
  disconnectProtocolWithStorage,
} from "@/background/protocol-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function makeProtocolManager() {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    setActiveProtocol: vi.fn(),
    getActiveProtocol: vi.fn().mockReturnValue("LIQUID"),
  } as any;
}

describe("connectProtocolWithStorage — Liquid fallback warning", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("forwards a warning callback to wallet-engine, stores only sanitized warning data, and never persists the function", async () => {
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "LIQUID",
      config: {
        network: "testnet",
        esploraUrl: "https://waterfalls.example/liquidtestnet/api",
        waterfalls: true,
        allowDefaultEsploraFallback: false,
      },
      defaultMakerUrl: "https://maker.example",
      getMnemonic: async () => TEST_MNEMONIC,
    });

    const engineConfig = protocolManager.connect.mock.calls[0][1] as Record<string, unknown>;
    expect(engineConfig.onWarning).toEqual(expect.any(Function));
    expect(engineConfig.allowDefaultEsploraFallback).toBe(false);

    const protocolsBeforeWarning = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(protocolsBeforeWarning[STORAGE_KEYS.PROTOCOLS].liquid.onWarning).toBeUndefined();

    const onWarning = engineConfig.onWarning as (warning: unknown) => void;
    onWarning({
      code: "LIQUID_WATERFALLS_FALLBACK",
      message: "Liquid Waterfalls failed; using standard Esplora fallback.",
      details: { cause: "descriptor or endpoint response must not be persisted" },
    });
    await vi.waitFor(async () => {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING);
      expect(stored[STORAGE_KEYS.LIQUID_SYNC_WARNING]).toMatchObject({
        code: "LIQUID_WATERFALLS_FALLBACK",
        message: "Liquid Waterfalls failed; using standard Esplora fallback.",
      });
      expect(stored[STORAGE_KEYS.LIQUID_SYNC_WARNING].details).toBeUndefined();
    });
  });

  it("serializes a disconnect behind an in-flight Liquid connect", async () => {
    let finishConnect!: () => void;
    const connectGate = new Promise<void>((resolve) => {
      finishConnect = resolve;
    });
    const protocolManager = {
      connect: vi.fn(() => connectGate),
      disconnect: vi.fn().mockResolvedValue(undefined),
      setActiveProtocol: vi.fn(),
      getActiveProtocol: vi.fn().mockReturnValue("LIQUID"),
    } as any;

    const onLiquidConfiguredChange = vi.fn();
    const connecting = connectProtocolWithStorage({
      protocolManager,
      protocol: "LIQUID",
      config: {
        network: "testnet",
        esploraUrl: "https://waterfalls.example/liquidtestnet/api",
        waterfalls: true,
        allowDefaultEsploraFallback: true,
      },
      defaultMakerUrl: "https://maker.example",
      getMnemonic: async () => TEST_MNEMONIC,
      onLiquidConfiguredChange,
    });

    await vi.waitFor(() => expect(protocolManager.connect).toHaveBeenCalledOnce());
    const disconnecting = disconnectProtocolWithStorage({
      protocolManager,
      protocol: "LIQUID",
      onLiquidConfiguredChange,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(protocolManager.disconnect).not.toHaveBeenCalled();

    finishConnect();
    await Promise.all([connecting, disconnecting]);

    expect(protocolManager.disconnect).toHaveBeenCalledWith("LIQUID");
    expect(onLiquidConfiguredChange.mock.calls.map(([configured]) => configured)).toEqual([
      true,
      false,
    ]);
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].liquid.connected).toBe(false);
  });
});
