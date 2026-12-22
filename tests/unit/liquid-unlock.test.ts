import { describe, expect, it, vi } from "vitest";

import { connectLiquidAfterUnlock } from "@/background/liquid-unlock";
import { disconnectProtocolWithStorage } from "@/background/protocol-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

describe("Liquid unlock restore", () => {
  it("restores Liquid with a working generation-scoped warning callback", async () => {
    let restoredConfig: Record<string, unknown> | undefined;
    const protocolManager = {
      connect: vi.fn(async (_protocol: string, config: Record<string, unknown>) => {
        restoredConfig = config;
      }),
    };

    await connectLiquidAfterUnlock({
      protocolManager: protocolManager as never,
      mnemonic: "test mnemonic",
      network: "testnet",
      esploraUrl: "https://waterfalls.example/liquidtestnet/api",
      waterfalls: true,
      allowDefaultEsploraFallback: true,
      checkOriginPermission: async () => true,
    });

    expect(restoredConfig).toMatchObject({
      protocol: "LIQUID",
      mnemonic: "test mnemonic",
      network: "testnet",
      waterfalls: true,
      allowDefaultEsploraFallback: true,
    });
    const onWarning = restoredConfig?.onWarning as (warning: unknown) => void;
    expect(onWarning).toBeTypeOf("function");

    onWarning({
      code: "LIQUID_WATERFALLS_FALLBACK",
      message: "untrusted message",
      details: { cause: "must not persist" },
    });
    await vi.waitFor(async () => {
      const stored = (await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING))[
        STORAGE_KEYS.LIQUID_SYNC_WARNING
      ];
      expect(stored).toMatchObject({
        code: "LIQUID_WATERFALLS_FALLBACK",
        message: "Liquid Waterfalls failed; using standard Esplora fallback.",
      });
      expect(stored.details).toBeUndefined();
    });
  });

  it("keeps disconnect queued until an initial restore refresh finishes", async () => {
    let finishRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    });
    const afterConnect = vi.fn(() => refreshGate);
    const protocolManager = {
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: vi.fn().mockReturnValue("LIQUID"),
    } as any;

    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: {
        liquid: { connected: true, network: "testnet" },
      },
    });

    const reconnecting = connectLiquidAfterUnlock({
      protocolManager,
      mnemonic: "test mnemonic",
      network: "testnet",
      esploraUrl: "https://waterfalls.example/liquidtestnet/api",
      waterfalls: true,
      allowDefaultEsploraFallback: true,
      checkOriginPermission: async () => true,
      requirePersistedConfiguration: true,
      afterConnect,
    });
    await vi.waitFor(() => expect(afterConnect).toHaveBeenCalledOnce());

    const disconnecting = disconnectProtocolWithStorage({
      protocolManager,
      protocol: "LIQUID",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(protocolManager.disconnect).not.toHaveBeenCalled();

    finishRefresh();
    await Promise.all([reconnecting, disconnecting]);

    expect(protocolManager.disconnect).toHaveBeenCalledWith("LIQUID");
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].liquid.connected).toBe(false);
  });

  it("skips a restore whose saved opt-in was cleared by a newer disconnect", async () => {
    const protocolManager = {
      connect: vi.fn().mockResolvedValue(undefined),
    } as any;
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: {
        liquid: { connected: false, network: "testnet" },
      },
    });

    await connectLiquidAfterUnlock({
      protocolManager,
      mnemonic: "stale snapshot mnemonic",
      network: "testnet",
      esploraUrl: "https://waterfalls.example/liquidtestnet/api",
      waterfalls: true,
      allowDefaultEsploraFallback: true,
      checkOriginPermission: async () => true,
      requirePersistedConfiguration: true,
    });

    expect(protocolManager.connect).not.toHaveBeenCalled();
  });
});
