/**
 * RLN maker-lifecycle tests.
 *
 * Covers the two corrective gaps around the KaleidoClient maker singleton and
 * its persisted maker URL:
 *
 *  1. CLEAR_RLN_CONFIG (`clearRgbConfigWithStorage`) must fully tear the maker
 *     down: remove SAVED_MAKER_URL, drop the persisted protocols.rgb
 *     makerUrl/makerUrlExplicit fields, and reset the in-memory maker client
 *     singleton — even when the RGB_LN protocol disconnect rejects.
 *
 *  2. The swap routes (`ensureMakerClient` in routes.ts) must not reinitialize
 *     a stale maker from storage after the wallet switched RGB_LN → RGB_L1 or
 *     had its RLN config cleared. The stored maker URL is only valid residue
 *     while the wallet is still an RLN wallet (RGB_MODE "rln" + rgb.connected).
 *
 * The kaleido client manager is mocked with a stateful fake so the tests can
 * observe initialize/reset without constructing a real KaleidoClient.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";

// ---- Stateful fake kaleidoClientManager --------------------------------------
const fakeManager = {
  initialized: false as boolean,
  config: null as { baseUrl: string } | null,
};
const listPairsMock = vi.fn().mockResolvedValue([{ from_asset: "btc", to_asset: "usdt" }]);

vi.mock("@/protocols/rgb/client-manager", () => ({
  kaleidoClientManager: {
    isInitialized: () => fakeManager.initialized,
    initialize: (config: { baseUrl: string }) => {
      fakeManager.initialized = true;
      fakeManager.config = config;
    },
    reset: () => {
      fakeManager.initialized = false;
      fakeManager.config = null;
    },
    getClient: () => {
      if (!fakeManager.initialized) throw new Error("KaleidoClient not initialized");
      return {
        maker: {
          listPairs: listPairsMock,
          listAssets: vi.fn().mockResolvedValue({ network: "signet" }),
        },
        rln: { getNetworkInfo: vi.fn().mockResolvedValue({ network: "signet" }) },
      };
    },
    hasNode: () => false,
    getConfig: () => fakeManager.config,
    updateConfig: vi.fn(),
  },
}));

import { clearRgbConfigWithStorage } from "@/background/protocol-storage";
import { handleRouteMessage } from "@/background/routes";
import type { MiddlewareDeps } from "@/background/middleware";
import { CapabilityError } from "@/protocols/types/base";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { createConnectionSlice } from "@/store/slices/connection.slice";
import type { WalletStore } from "@/store/slices/types";
import { clearStorage, seedStorage } from "./setup";

const STALE_MAKER_URL = "http://stale-maker.example";
const HISTORY_ROW = {
  nodeUrl: "https://node.example",
  alias: "Test node",
  timestamp: 42,
};
const LEGACY_HISTORY_ROW = { ...HISTORY_ROW, jwt: "legacy-credential-fixture" };

function makeRouteDeps(): {
  deps: MiddlewareDeps;
  ensureAdapterConnected: ReturnType<typeof vi.fn>;
} {
  const ensureAdapterConnected = vi.fn().mockResolvedValue(undefined);
  const protocolManager = {
    getAdapter: vi.fn(() => ({ isConnected: () => true })),
  } as any;
  return { deps: { protocolManager, ensureAdapterConnected }, ensureAdapterConnected };
}

async function getTradingPairs(deps: MiddlewareDeps) {
  return handleRouteMessage({
    action: "GET_TRADING_PAIRS",
    data: {},
    deps,
  });
}

beforeEach(() => {
  clearStorage();
  fakeManager.initialized = false;
  fakeManager.config = null;
  listPairsMock.mockClear();
});

describe("clearRgbConfigWithStorage — maker teardown (CLEAR_RLN_CONFIG)", () => {
  it("removes SAVED_MAKER_URL, persisted maker fields, and resets the maker singleton even when disconnect rejects", async () => {
    const protocolManager = {
      // The adapter disconnect blowing up must not abort the maker teardown.
      disconnect: vi.fn().mockRejectedValue(new Error("adapter exploded")),
      getAdapter: vi.fn(() => ({ isConnected: () => false })),
      getActiveProtocol: vi.fn().mockReturnValue(null),
      setActiveProtocol: vi.fn(),
    } as any;

    seedStorage({
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: true,
          transport: "http",
          nodeUrl: "http://localhost:3001",
          makerUrl: STALE_MAKER_URL,
          makerUrlExplicit: true,
        },
      },
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.SAVED_MAKER_URL]: STALE_MAKER_URL,
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.RLN_CONNECTION_HISTORY]: [LEGACY_HISTORY_ROW],
    });
    // A live maker client from the session being cleared.
    fakeManager.initialized = true;
    fakeManager.config = { baseUrl: STALE_MAKER_URL };

    const result = await clearRgbConfigWithStorage({ protocolManager });

    expect(result.success).toBe(true);

    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SAVED_MAKER_URL,
      STORAGE_KEYS.PROTOCOLS,
      STORAGE_KEYS.RLN_CONNECTION_HISTORY,
    ]);
    expect(stored[STORAGE_KEYS.SAVED_MAKER_URL]).toBeUndefined();
    expect(stored[STORAGE_KEYS.RLN_CONNECTION_HISTORY]).toEqual([HISTORY_ROW]);
    const rgb = (stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>).rgb;
    expect(rgb.connected).toBe(false);
    expect(rgb).not.toHaveProperty("makerUrl");
    expect(rgb).not.toHaveProperty("makerUrlExplicit");

    expect(fakeManager.initialized).toBe(false);
    expect(fakeManager.config).toBeNull();
  });
});

describe("RLN connection history migration", () => {
  it("rewrites history on load and stores metadata only for new connections", async () => {
    seedStorage({ [STORAGE_KEYS.RLN_CONNECTION_HISTORY]: [LEGACY_HISTORY_ROW] });
    const store = create<WalletStore>()((...args) => createConnectionSlice(...args) as WalletStore);

    await store.getState().loadConnectionHistory();
    await expect(chrome.storage.local.get(STORAGE_KEYS.RLN_CONNECTION_HISTORY)).resolves.toEqual({
      [STORAGE_KEYS.RLN_CONNECTION_HISTORY]: [HISTORY_ROW],
    });
    expect(store.getState().connectionHistory).toEqual([HISTORY_ROW]);

    const newEntry = { nodeUrl: "https://new-node.example", timestamp: 43 };
    const olderCallerEntry = { ...newEntry, jwt: "ignored-credential-fixture" };
    store.getState().addConnectionHistory(olderCallerEntry);
    await expect(chrome.storage.local.get(STORAGE_KEYS.RLN_CONNECTION_HISTORY)).resolves.toEqual({
      [STORAGE_KEYS.RLN_CONNECTION_HISTORY]: [newEntry, HISTORY_ROW],
    });
  });
});

// The default maker-v2 venue remains available after the RLN session ends.
// The RGB maker must still refuse to serve a stale RLN session.
describe("routes ensureMakerClient — no stale maker from storage", () => {
  it("refuses to reinitialize the maker after an RGB_LN → RGB_L1 switch", async () => {
    // Residue from the previous RLN session: the maker URL is still persisted,
    // but the wallet is now a node-less RGB-L1 wallet.
    seedStorage({
      [STORAGE_KEYS.RGB_MODE]: "l1",
      [STORAGE_KEYS.SAVED_MAKER_URL]: STALE_MAKER_URL,
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: false, makerUrl: STALE_MAKER_URL, makerUrlExplicit: true },
        // The maker-rs v2 venue serves this network.
        rgbL1: { network: "mutinynet" },
      },
    });
    const { deps } = makeRouteDeps();

    await expect(getTradingPairs(deps)).rejects.toThrow(CapabilityError);
    await expect(getTradingPairs(deps)).rejects.toThrow("RGB Lightning disabled");
    expect(fakeManager.initialized).toBe(false);
    expect(listPairsMock).not.toHaveBeenCalled();
  });

  it("refuses to reinitialize the maker after the RLN config was cleared", async () => {
    // A wallet cleared by an older build can still carry a stale SAVED_MAKER_URL;
    // rgb.connected=false is the signal that no RLN session owns it anymore.
    seedStorage({
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_MAKER_URL]: STALE_MAKER_URL,
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: false, makerUrl: STALE_MAKER_URL, makerUrlExplicit: true },
        // The maker-rs v2 venue serves this network.
        rgbL1: { network: "mutinynet" },
      },
    });
    const { deps } = makeRouteDeps();

    await expect(getTradingPairs(deps)).rejects.toThrow("RGB Lightning disabled");
    expect(fakeManager.initialized).toBe(false);
    expect(listPairsMock).not.toHaveBeenCalled();
  });

  it("still rehydrates the maker from storage for a live RLN wallet (MV3 restart)", async () => {
    seedStorage({
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_MAKER_URL]: STALE_MAKER_URL,
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, makerUrl: STALE_MAKER_URL, makerUrlExplicit: true },
      },
    });
    const { deps } = makeRouteDeps();

    const pairs = await getTradingPairs(deps);

    expect(fakeManager.initialized).toBe(true);
    expect(fakeManager.config).toEqual({ baseUrl: STALE_MAKER_URL });
    expect(listPairsMock).toHaveBeenCalledTimes(1);
    expect(pairs).toEqual([{ from_asset: "btc", to_asset: "usdt" }]);
  });
});
