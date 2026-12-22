import { log } from "@/lib/log";
import { toEngineProtocol } from "@/lib/wallet/routing";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { StoreSlice, ConnectionSlice, WalletStatePayload } from "./types";
import { migrateConnectionHistory } from "@/lib/wallet/connection-history";
import { deriveWalletAccounts } from "@/lib/wallet/accounts";
import {
  DEFAULT_ACCOUNT_NETWORKS,
  extractAccountNetworkMap,
  type WalletAccountNetworkMap,
} from "@/lib/wallet/networks";
import { getLightningSpendableBalanceSat } from "@/lib/wallet/node-info";
import { deriveConnectionStateFromWalletPayload } from "@/lib/runtime/connection-state";
import { invalidate as invalidateQueryCache } from "@/lib/runtime/query-cache";
import { resetAssetsCacheLatch } from "./assets.slice";
import { DEFAULT_PROTOCOL_STATUSES } from "@/lib/wallet/state";

// Single source of truth lives in lib/wallet/state.ts so diagnostics can read
// the account list without importing this slice.
const DEFAULT_PROTOCOLS = DEFAULT_PROTOCOL_STATUSES;

const DEFAULT_ACCOUNTS = deriveWalletAccounts({
  protocols: DEFAULT_PROTOCOLS,
  rgbConfigured: false,
  accountNetworks: DEFAULT_ACCOUNT_NETWORKS,
});

/**
 * Drop every cached read keyed to the RGB Lightning account. Both the internal
 * "RGB" id and the engine "RGB_LN" id are used as cache keys across the
 * codebase, so we clear both. Called on every RGB (re)connect path so a fresh
 * fetch never blends with a pre-disconnect balance (stale-while-revalidate
 * would otherwise double-count LN sats after NWC → disconnect → URL reconnect).
 */
function invalidateRgbCaches(): void {
  invalidateQueryCache("node-info:RGB");
  invalidateQueryCache("node-info:RGB_LN");
  invalidateQueryCache("balance:onchain:RGB");
  invalidateQueryCache("balance:onchain:RGB_LN");
  invalidateQueryCache("balance:onchain:RGB_L1");
  invalidateQueryCache("channels:RGB");
  invalidateQueryCache("assets:");
  resetAssetsCacheLatch();
}

export const createConnectionSlice: StoreSlice<ConnectionSlice> = (set, get) => ({
  makerUrl: "",
  nodeUrl: "",
  jwt: "",
  nodeInfo: null,
  isConnecting: false,
  connectionHistory: [],

  activeNetwork: "SPARK",
  primaryAccount: "SPARK",
  accounts: DEFAULT_ACCOUNTS,
  accountNetworks: DEFAULT_ACCOUNT_NETWORKS,
  connectedAccounts: [],
  walletReadiness: "locked",

  // Unified state machine
  walletStatus: "locked",
  protocols: DEFAULT_PROTOCOLS,
  startupHydrating: true,

  setMakerUrl: (url) => set({ makerUrl: url }),
  setNodeUrl: (url) => set({ nodeUrl: url }),
  setJwt: (jwt) => set({ jwt }),
  setNodeInfo: (info) => set({ nodeInfo: info }),
  setIsConnecting: (connecting) => set({ isConnecting: connecting }),
  setStartupHydrating: (startupHydrating) => set({ startupHydrating }),

  addConnectionHistory: ({ nodeUrl, timestamp, alias }) =>
    set((state) => {
      const history = [
        { nodeUrl, timestamp, ...(alias === undefined ? {} : { alias }) },
        ...state.connectionHistory.filter((c) => c.nodeUrl !== nodeUrl),
      ].slice(0, 10);
      // Persist node URL + alias + timestamp only — the JWT is wallet
      // credential material and is stored encrypted-at-rest by credential-store.ts.
      // Writing it here in plaintext to chrome.storage.local would defeat that.
      chromeStorage.set({ [STORAGE_KEYS.RLN_CONNECTION_HISTORY]: history }).catch((err) => {
        log.warn("Failed to persist connection history:", err);
      });
      return { connectionHistory: history };
    }),

  loadConnectionHistory: async () => {
    try {
      set({ connectionHistory: await migrateConnectionHistory() });
    } catch (error) {
      log.error("Failed to load connection history:", error);
    }
  },

  connectToMaker: async (makerUrl, nodeUrl, jwt, options) => {
    set({ isConnecting: true });

    try {
      // Remove trailing slash from URLs if present
      const cleanMakerUrl = makerUrl.replace(/\/$/, "");
      const cleanNodeUrl = nodeUrl?.replace(/\/$/, "");

      if (!cleanNodeUrl) {
        set({ isConnecting: false });
        return false;
      }

      // Drop any cached RGB reads from a prior session before we connect and
      // hydrate fresh — otherwise stale-while-revalidate blends the old balance
      // with the new one (e.g. NWC → disconnect → URL reconnect doubling).
      invalidateRgbCaches();

      // Connect via background script
      const result = await backgroundApi.connectProtocol("RGB_LN", {
        protocol: "RGB_LN",
        network: get().accountNetworks.RGB.network,
        transport: "http",
        makerUrl: cleanMakerUrl,
        nodeUrl: cleanNodeUrl,
        jwt: jwt || undefined,
        apiKey: jwt || undefined,
        switchExternalNode: options?.switchExternalNode,
      });
      if (result.state) {
        get().handleWalletStateChanged(result.state);
      }
      await get().loadAccountNetworks();

      set({
        makerUrl: cleanMakerUrl,
        nodeUrl: cleanNodeUrl || "",
        jwt: jwt || "",
        isConnecting: false,
      });

      // Try to load node info right away for display. Non-fatal — connection
      // already succeeded; this is just a best-effort UI hydration.
      try {
        const info = await backgroundApi.getNodeInfo("RGB_LN");
        set({ nodeInfo: info });
      } catch (err) {
        log.warn("[connection] post-connect getNodeInfo failed:", err);
      }

      // Save connection
      get().addConnectionHistory({
        nodeUrl: cleanNodeUrl || "",
        timestamp: Date.now(),
        alias: "Kaleidoswap Maker",
      });

      return true;
    } catch (error) {
      log.error("Connection failed:", error);
      set({ isConnecting: false });
      throw error;
    }
  },

  connectRgbL1: async (indexerUrl, opts) => {
    set({ isConnecting: true });
    try {
      const cleanIndexer = indexerUrl.trim().replace(/\/$/, "");
      if (!cleanIndexer) {
        set({ isConnecting: false });
        return false;
      }
      // Switching away from RLN must not carry its node/balance/assets cache
      // into the node-less backing.
      invalidateRgbCaches();
      // Node-less RGB-L1 (rgb-lib WASM). No node URL / JWT — keys are derived
      // from the mnemonic in the service worker; only the indexer/transport
      // endpoints are persisted.
      const result = await backgroundApi.connectProtocol("RGB_L1", {
        protocol: "RGB_L1",
        network: opts?.network ?? get().accountNetworks.RGB_L1.network,
        indexerUrl: cleanIndexer,
        transportEndpoints: opts?.transportEndpoints,
      });
      if (result.state) {
        get().handleWalletStateChanged(result.state);
      }
      await get().loadAccountNetworks();
      set({ isConnecting: false });
      return true;
    } catch (error) {
      log.error("RGB-L1 connection failed:", error);
      set({ isConnecting: false });
      // Re-throw so the UI can surface the real reason (rgb-lib indexer error,
      // CORS, etc.) instead of a generic "could not reach" message.
      throw error;
    }
  },

  connectLiquid: async (esploraUrl, opts) => {
    set({ isConnecting: true });
    try {
      const cleanEsplora = esploraUrl.trim().replace(/\/$/, "");
      if (!cleanEsplora) {
        set({ isConnecting: false });
        return false;
      }
      // Node-less Liquid (lwk WASM). No node URL / JWT — keys derive from the
      // mnemonic in the service worker; only the network + Esplora URL persist.
      const result = await backgroundApi.connectProtocol("LIQUID", {
        protocol: "LIQUID",
        network: opts?.network ?? get().accountNetworks.LIQUID.network,
        esploraUrl: cleanEsplora,
        // Quick sync: send the descriptor to a waterfalls server for a single-
        // request scan. Omit → the background resolves the default for the URL.
        ...(opts?.waterfalls === undefined ? {} : { waterfalls: opts.waterfalls }),
        ...(opts?.allowDefaultEsploraFallback === undefined
          ? {}
          : { allowDefaultEsploraFallback: opts.allowDefaultEsploraFallback }),
      });
      if (result.state) {
        get().handleWalletStateChanged(result.state);
      }
      await get().loadAccountNetworks();
      set({ isConnecting: false });
      return true;
    } catch (error) {
      log.error("Liquid connection failed:", error);
      set({ isConnecting: false });
      throw error;
    }
  },

  connectBark: async (opts) => {
    set({ isConnecting: true });
    try {
      const network = opts?.network ?? get().accountNetworks.BARK.network;
      const result = await backgroundApi.connectProtocol("BARK", {
        protocol: "BARK",
        network,
        // Omitted endpoints are resolved from config in the service worker, so
        // the popup never has to carry Second's URLs.
        ...(opts?.arkServerUrl ? { arkServerUrl: opts.arkServerUrl } : {}),
        ...(opts?.esploraUrl ? { esploraUrl: opts.esploraUrl } : {}),
      });
      if (result.state) {
        get().handleWalletStateChanged(result.state);
      }
      await get().loadAccountNetworks();
      set({ isConnecting: false });
      return true;
    } catch (error) {
      log.error("bark connection failed:", error);
      set({ isConnecting: false });
      throw error;
    }
  },

  connectRlnNwc: async (nwcUri, makerUrl, options) => {
    set({ isConnecting: true });
    try {
      const cleanMakerUrl = (makerUrl ?? "").replace(/\/$/, "");

      // Drop any cached RGB reads from a prior session before we connect and
      // hydrate fresh — otherwise stale-while-revalidate blends the old balance
      // with the new one (e.g. NWC → disconnect → URL reconnect doubling).
      invalidateRgbCaches();

      const result = await backgroundApi.connectProtocol("RGB_LN", {
        protocol: "RGB_LN",
        network: get().accountNetworks.RGB.network,
        transport: "nwc",
        nwcUri: nwcUri.trim(),
        makerUrl: cleanMakerUrl,
        switchExternalNode: options?.switchExternalNode,
      });
      if (result.state) {
        get().handleWalletStateChanged(result.state);
      }
      await get().loadAccountNetworks();

      set({
        makerUrl: cleanMakerUrl,
        // NWC has no HTTP node URL; clear the legacy fields so the UI doesn't
        // show a stale Direct connection.
        nodeUrl: "",
        jwt: "",
        isConnecting: false,
      });

      // Best-effort node-info hydration for display (non-fatal).
      try {
        const info = await backgroundApi.getNodeInfo("RGB_LN");
        set({ nodeInfo: info });
      } catch (err) {
        log.warn("[connection] post-connect (NWC) getNodeInfo failed:", err);
      }

      get().addConnectionHistory({
        nodeUrl: "nwc",
        timestamp: Date.now(),
        alias: "RLN over Nostr Wallet Connect",
      });

      return true;
    } catch (error) {
      log.error("NWC connection failed:", error);
      set({ isConnecting: false });
      throw error;
    }
  },

  setActiveNetwork: async (network) => {
    const result = await backgroundApi.setActiveProtocol(toEngineProtocol(network));
    if (result.state) {
      get().handleWalletStateChanged(result.state);
    }
  },

  loadAccountNetworks: async () => {
    try {
      const stored = await chromeStorage.get<Record<string, unknown>>(STORAGE_KEYS.PROTOCOLS);
      const accountNetworks = extractAccountNetworkMap(
        stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined,
      );
      const walletState: WalletStatePayload = {
        walletStatus: get().walletStatus,
        protocols: get().protocols,
        rgbConfigured: get().accounts.RGB.configured,
        rgbL1Configured: get().accounts.RGB_L1.configured,
        liquidConfigured: get().accounts.LIQUID.configured,
        barkConfigured: get().accounts.BARK.configured,
        sparkEnabled: get().accounts.SPARK.configured,
        arkadeEnabled: get().accounts.ARKADE.configured,
        activeProtocol: toEngineProtocol(get().activeNetwork),
      };

      set({
        ...deriveConnectionStateFromWalletPayload(walletState, accountNetworks),
      });
    } catch (error) {
      log.error("Failed to load account networks:", error);
    }
  },

  updateAccountNetwork: async (accountId, network) => {
    try {
      const result = await backgroundApi.updateProtocolNetwork(accountId, network);
      // Drop cached balances/info for this account — switching networks
      // (e.g. mainnet ↔ regtest) means the old numbers are wrong, not stale.
      invalidateQueryCache(`balance:onchain:${accountId === "RGB" ? "RGB_LN" : accountId}`);
      invalidateQueryCache(`node-info:${accountId}`);
      if (accountId === "RGB") invalidateQueryCache("channels:RGB");
      invalidateQueryCache("assets:");
      resetAssetsCacheLatch();

      if (result.state) {
        get().handleWalletStateChanged(result.state);
      }
      await get().loadAccountNetworks();
      return true;
    } catch (error) {
      log.error("Failed to update account network:", error);
      return false;
    }
  },

  disconnect: async (scope = "active") => {
    const state = get();

    // "all" disconnects every currently-connected protocol. "active" keeps the
    // legacy single-protocol behaviour targeting the active network. A specific
    // account id (e.g. "SPARK") disconnects just that account — used by the
    // per-account Disconnect button on each protocol settings page.
    const targets: Array<"SPARK" | "ARKADE" | "BARK" | "RGB" | "RGB_L1" | "LIQUID"> =
      scope === "all"
        ? (["SPARK", "ARKADE", "BARK", "RGB", "RGB_L1", "LIQUID"] as const).filter(
            (id) => state.accounts[id].connected,
          )
        : scope === "active"
          ? [state.activeNetwork]
          : [scope];

    const results = await Promise.allSettled(
      targets.map((id) => backgroundApi.disconnectProtocol(toEngineProtocol(id))),
    );

    if (targets.includes("RGB")) {
      set({
        makerUrl: "",
        nodeUrl: "",
        jwt: "",
      });
    }

    // Drop cached balances/info for every disconnected protocol so the dashboard
    // doesn't paint stale numbers after reconnect.
    for (const id of targets) {
      if (id === "RGB") {
        invalidateRgbCaches();
      } else {
        invalidateQueryCache(`balance:onchain:${id}`);
        invalidateQueryCache(`node-info:${id}`);
      }
    }
    invalidateQueryCache("assets:");
    resetAssetsCacheLatch();

    // Apply the latest wallet state broadcast we got back (the last settled,
    // fulfilled result reflects the final adapter set).
    for (let i = results.length - 1; i >= 0; i--) {
      const r = results[i];
      if (r.status === "fulfilled" && r.value?.state) {
        get().handleWalletStateChanged(r.value.state);
        break;
      }
    }
  },

  // Data loading
  loadWalletData: async () => {
    // Calling loadAssets from AssetsSlice and loadNodeInfo from ConnectionSlice
    await Promise.allSettled([get().loadNodeInfo(), get().loadAssets()]);
  },

  loadNodeInfo: async () => {
    const state = get();
    const anyConnected =
      state.accounts.RGB.connected ||
      state.accounts.RGB_L1.connected ||
      state.accounts.SPARK.connected ||
      state.accounts.ARKADE.connected;
    if (!anyConnected) return;
    // Node-less RGB-L1 has no Lightning node — there is no node info to fetch.
    if (state.activeNetwork === "RGB_L1") return;
    if (state.activeNetwork === "RGB" && !state.accounts.RGB.connected) return;
    if (state.activeNetwork === "SPARK" && !state.accounts.SPARK.connected) return;
    if (state.activeNetwork === "ARKADE" && !state.accounts.ARKADE.connected) return;

    try {
      // Pass the UI-selected protocol explicitly — the backend's active
      // protocol may not match the UI's `activeNetwork` (e.g. wallet unlock
      // defaults to SPARK while the user is on the RGB tab).
      const nodeInfo = await backgroundApi.getNodeInfo(toEngineProtocol(state.activeNetwork));
      // Also keep the legacy balance field in sync from node info
      const lightningBalance = getLightningSpendableBalanceSat(nodeInfo);

      set({ nodeInfo });
      get().setBalance(lightningBalance);
    } catch (error) {
      log.error("Failed to load node info:", error);
    }
  },

  handleWalletStateChanged: (walletState: WalletStatePayload) => {
    const nextState = deriveConnectionStateFromWalletPayload(
      walletState,
      get().accountNetworks as WalletAccountNetworkMap,
    );
    set({
      ...nextState,
    });

    if (nextState.connectedAccounts.length > 0 && walletState.walletStatus !== "unlocking") {
      void get().loadWalletData();
      return;
    }

    if (nextState.connectedAccounts.length === 0 && walletState.walletStatus !== "unlocking") {
      set({
        nodeInfo: null,
        balance: 0,
        payments: [],
        assets: [],
        assetInventory: [],
        assetInventoryLoading: false,
        assetInventoryError: null,
      });
    }
  },
});
