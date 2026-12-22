/**
 * RLN maker teardown across an in-session RGB_LN → RGB_L1 switch, and across an
 * explicit RGB_LN disconnect.
 *
 * Sibling to rln-maker-lifecycle.test.ts, which covers the CLEAR_RLN_CONFIG
 * teardown and the storage-rehydration guard in `ensureMakerClient`. This file
 * covers the remaining hole: the *live* maker singleton.
 *
 * `ensureMakerClient` (routes.ts) only guards the rehydrate-from-storage branch
 * — it consults RGB_MODE / rgb.connected exclusively when the manager is NOT
 * initialized. So a maker client that is already live in this service worker
 * bypasses the guard entirely and keeps serving the RLN session the user just
 * switched away from.
 *
 * The maker singleton is not owned by the adapter: routes.ts can call
 * `kaleidoClientManager.initialize()` directly after an MV3 wake, and the lazy
 * RGB_LN adapter no-ops its `disconnect()` when its chunk was never loaded
 * (LazyProtocolAdapters.ts) — which is exactly the state that direct-initialize
 * path leaves behind. The RGB_L1 connect swallows the disconnect result
 * (`.catch(() => {})`), so the switch must reset the maker itself rather than
 * relying on a disconnect that can reject or silently do nothing.
 *
 * The same holds for the explicit `disconnectProtocolWithStorage("RGB_LN")`
 * path (DISCONNECT_PROTOCOL / Settings → disconnect node): it hands the teardown
 * to the same adapter disconnect, then persists a disconnected `protocols.rgb`.
 * A no-op disconnect leaves a live maker that outlives that persisted state, and
 * a rejecting one aborts before storage is even written — neither may leave the
 * maker serving the session being torn down.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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
      return { maker: { listPairs: listPairsMock }, rln: {} };
    },
    hasNode: () => false,
    getConfig: () => fakeManager.config,
    updateConfig: vi.fn(),
  },
}));

import {
  connectProtocolWithStorage,
  disconnectProtocolWithStorage,
} from "@/background/protocol-storage";
import { handleRouteMessage } from "@/background/routes";
import type { MiddlewareDeps } from "@/background/middleware";
import { CapabilityError } from "@/protocols/types/base";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

const STALE_MAKER_URL = "http://stale-maker.example";
const NODE_URL = "http://localhost:3001";
// Only injected into the adapter config — never persisted, never validated here.
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/**
 * A worker mid-RLN-session: the maker REST client is live in memory and the
 * RGB_LN lazy adapter never loaded, so its `disconnect()` cannot tear the maker
 * down (here: it rejects; in production it can also silently return).
 */
function seedLiveRlnSession() {
  seedStorage({
    [STORAGE_KEYS.RGB_MODE]: "rln",
    [STORAGE_KEYS.SAVED_MAKER_URL]: STALE_MAKER_URL,
    [STORAGE_KEYS.SAVED_NODE_URL]: NODE_URL,
    [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
    [STORAGE_KEYS.PROTOCOLS]: {
      rgb: {
        connected: true,
        transport: "http",
        nodeUrl: NODE_URL,
        makerUrl: STALE_MAKER_URL,
        makerUrlExplicit: true,
      },
      // The maker-rs v2 venue serves this network.
      rgbL1: { network: "mutinynet" },
    },
  });
  fakeManager.initialized = true;
  fakeManager.config = { baseUrl: STALE_MAKER_URL };
}

function makeSwitchManager() {
  const l1Adapter = { isConnected: (): boolean => true, refreshBalances: vi.fn() };
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(async (protocol: string) => {
      if (protocol === "RGB_LN") throw new Error("RGB_LN adapter chunk unavailable");
    }),
    getAdapter: vi.fn((protocol: string) =>
      protocol === "RGB_L1" ? l1Adapter : { isConnected: (): boolean => false },
    ),
    getActiveProtocol: vi.fn().mockReturnValue(null),
    setActiveProtocol: vi.fn().mockResolvedValue(undefined),
  } as any;
}

/**
 * Ask the maker routes for trading pairs. `ensureAdapterConnected` resolves
 * because the RGB_LN reconnect is a no-op once the wallet is no longer an RLN
 * wallet — the maker singleton is the only thing that can still answer here.
 */
function getTradingPairs() {
  const deps = {
    protocolManager: { getAdapter: vi.fn(() => ({ isConnected: (): boolean => true })) },
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  } as unknown as MiddlewareDeps;

  return handleRouteMessage({
    action: "GET_TRADING_PAIRS",
    data: {},
    deps,
  });
}

/** Switch this worker from the RLN node to the node-less RGB-L1 wallet. */
async function switchToRgbL1(protocolManager: ReturnType<typeof makeSwitchManager>) {
  return connectProtocolWithStorage({
    protocolManager,
    protocol: "RGB_L1",
    config: {
      mnemonic: MNEMONIC,
      // Electrum endpoint — no http(s) origin, so no host permission to grant.
      indexerUrl: "tcp://localhost:50001",
      transportEndpoints: ["rpc://localhost:3000/json-rpc"],
      network: "regtest",
    },
    defaultMakerUrl: "",
  });
}

beforeEach(() => {
  clearStorage();
  fakeManager.initialized = false;
  fakeManager.config = null;
  listPairsMock.mockClear();
});

describe("RGB_LN → RGB_L1 switch — live maker teardown", () => {
  it("resets the in-memory maker client even when the RGB_LN disconnect rejects", async () => {
    seedLiveRlnSession();
    const protocolManager = makeSwitchManager();

    const result = await switchToRgbL1(protocolManager);

    expect(result.success).toBe(true);
    expect(protocolManager.disconnect).toHaveBeenCalledWith("RGB_LN");

    // The switch is recorded: RGB-L1 is the active RGB backing now.
    const stored = await chrome.storage.local.get([STORAGE_KEYS.RGB_MODE, STORAGE_KEYS.PROTOCOLS]);
    expect(stored[STORAGE_KEYS.RGB_MODE]).toBe("l1");
    const protocols = stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>;
    expect(protocols.rgbL1.connected).toBe(true);
    expect(protocols.rgb.connected).toBe(false);

    // ...so no maker client may survive bound to the RLN session we just left.
    expect(fakeManager.initialized).toBe(false);
    expect(fakeManager.config).toBeNull();
  });

  it("stops the maker routes from serving the stale maker after the switch", async () => {
    seedLiveRlnSession();
    await switchToRgbL1(makeSwitchManager());

    const pairs = getTradingPairs();

    await expect(pairs).rejects.toThrow(CapabilityError);
    await expect(pairs).rejects.toThrow("No maker is configured");
    expect(listPairsMock).not.toHaveBeenCalled();
  });
});

describe("disconnectProtocolWithStorage(RGB_LN) — live maker teardown", () => {
  it("resets the in-memory maker client even when the RGB_LN disconnect rejects", async () => {
    seedLiveRlnSession();
    const protocolManager = {
      disconnect: vi.fn().mockRejectedValue(new Error("RGB_LN adapter chunk unavailable")),
    } as any;

    // The failed teardown still surfaces to the caller — but it must not leave a
    // maker behind, because nothing else in this worker will reset it.
    await expect(
      disconnectProtocolWithStorage({ protocolManager, protocol: "RGB_LN" }),
    ).rejects.toThrow("RGB_LN adapter chunk unavailable");

    expect(fakeManager.initialized).toBe(false);
    expect(fakeManager.config).toBeNull();
  });

  it("stops the maker routes from serving the stale maker after a no-op disconnect", async () => {
    seedLiveRlnSession();
    // The lazy RGB_LN adapter never loaded its chunk, so its disconnect resolves
    // without ever touching the maker client that routes.ts initialized.
    const protocolManager = {
      disconnect: vi.fn().mockResolvedValue(undefined),
    } as any;

    const result = await disconnectProtocolWithStorage({ protocolManager, protocol: "RGB_LN" });

    expect(result.success).toBe(true);
    expect(protocolManager.disconnect).toHaveBeenCalledWith("RGB_LN");

    // Storage records the disconnect...
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const protocols = stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>;
    expect(protocols.rgb.connected).toBe(false);

    // ...so the routes must stop serving the maker, not merely stop rehydrating
    // one from storage (a live singleton skips that guard entirely).
    const pairs = getTradingPairs();
    await expect(pairs).rejects.toThrow(CapabilityError);
    await expect(pairs).rejects.toThrow("RGB Lightning disabled");
    expect(listPairsMock).not.toHaveBeenCalled();

    expect(fakeManager.initialized).toBe(false);
    expect(fakeManager.config).toBeNull();
  });
});
