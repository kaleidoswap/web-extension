import { beforeEach, describe, expect, it, vi } from "vitest";

import { initializeProtocolsFromStorage } from "@/background/accounts";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("Liquid cold-start auto-connect", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("restores explicit fallback consent and a generation-scoped warning callback", async () => {
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.PROTOCOLS]: {
        liquid: {
          connected: true,
          network: "testnet",
          esploraUrl: "https://waterfalls.example/liquidtestnet/api",
          waterfalls: true,
          allowDefaultEsploraFallback: true,
        },
      },
    });

    let restoredConfig: Record<string, unknown> | undefined;
    const protocolManager = {
      connect: vi.fn(async (_protocol: string, config: Record<string, unknown>) => {
        restoredConfig = config;
      }),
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
      expect.objectContaining({
        waterfalls: true,
        allowDefaultEsploraFallback: true,
        onWarning: expect.any(Function),
      }),
    );

    const onWarning = restoredConfig?.onWarning as (warning: unknown) => void;
    onWarning({ code: "LIQUID_WATERFALLS_FALLBACK" });
    await vi.waitFor(async () => {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING);
      expect(stored[STORAGE_KEYS.LIQUID_SYNC_WARNING]).toMatchObject({
        code: "LIQUID_WATERFALLS_FALLBACK",
      });
    });
  });

  it("does not infer default-Esplora consent when stored consent is absent", async () => {
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.PROTOCOLS]: {
        liquid: {
          connected: true,
          network: "testnet",
          esploraUrl: "https://waterfalls.example/liquidtestnet/api",
          waterfalls: true,
        },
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
      expect.objectContaining({ allowDefaultEsploraFallback: false }),
    );
  });

  it("preserves the saved Liquid opt-in when provider reconnect fails", async () => {
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.PROTOCOLS]: {
        liquid: {
          connected: true,
          network: "testnet",
          waterfalls: false,
          allowDefaultEsploraFallback: false,
        },
      },
    });
    const protocolManager = {
      connect: vi.fn().mockRejectedValue(new Error("provider unavailable")),
      getAdapter: vi.fn(),
      setActiveProtocol: vi.fn().mockResolvedValue(undefined),
    };

    await initializeProtocolsFromStorage({
      protocolManager: protocolManager as never,
      walletMnemonic: TEST_MNEMONIC,
    });

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].liquid.connected).toBe(true);
  });
});
