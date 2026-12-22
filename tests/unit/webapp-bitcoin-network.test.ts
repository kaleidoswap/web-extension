/**
 * getActiveBitcoinNetwork stored-config fallback.
 *
 * When no adapter is connected (wallet just unlocked via the connect prompt,
 * adapters still lazy, or the service worker restarted), `window.bitcoin`
 * account derivation used to fall back to undefined — treated as MAINNET
 * downstream. A regtest/signet wallet would silently hand mainnet-derived
 * addresses to a dApp. The fallback now reads the persisted per-protocol
 * config (STORAGE_KEYS.PROTOCOLS) before giving up, so derivation follows the
 * network the user actually configured.
 *
 * BITCOINWALLET_CONNECT is the probe: it runs before the connected-adapter
 * gate (it IS the approval step) and returns both accounts and the resolved
 * network. Address prefixes are the observable: mainnet P2WPKH = bc1…,
 * regtest = bcrt1….
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createBackgroundMessageHandlers } from "@/background/messages";
import { approveWebAppOrigin } from "@/background/permission-store";
import { setWalletMnemonic } from "@/background/session";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";

const g = globalThis as unknown as { chrome: Record<string, any> };
g.chrome.windows = {
  create: vi.fn().mockResolvedValue({ id: 1 }),
  remove: vi.fn().mockResolvedValue(undefined),
  onRemoved: { addListener: vi.fn() },
};
g.chrome.runtime = {
  ...(g.chrome.runtime || {}),
  getURL: vi.fn((p: string) => `chrome-extension://test-extension-id/${p}`),
};

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const ORIGIN = "https://dapp.example";

function makeHandlers(opts?: { connectedNetwork?: string }) {
  // Mirrors the real manager: getActiveAdapter always returns the registered
  // (lazy) adapter; connection state is reported via isConnected().
  const connected = Boolean(opts?.connectedNetwork);
  const adapter = {
    protocolName: "SPARK",
    isConnected: () => connected,
    getConnectionInfo: async () => {
      if (!connected) throw new Error("not connected");
      return { network: opts?.connectedNetwork };
    },
  };
  const protocolManager = {
    getAdapter: () => adapter,
    getActiveAdapter: () => adapter,
    getActiveProtocol: () => "SPARK",
    getSupportedProtocols: () => ["SPARK"],
  } as any;
  return createBackgroundMessageHandlers({
    protocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => MNEMONIC,
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
}

async function connectResult(
  handlers: ReturnType<typeof makeHandlers>,
): Promise<{ accounts: string[]; network: string }> {
  return (await handlers.handleWebAppRequest({
    type: "BITCOINWALLET_CONNECT",
    params: {},
    origin: ORIGIN,
    domain: "dapp.example",
  })) as { accounts: string[]; network: string };
}

describe("getActiveBitcoinNetwork stored-config fallback", () => {
  beforeEach(async () => {
    await clearStorage();
    setWalletMnemonic(MNEMONIC);
    await approveWebAppOrigin(ORIGIN);
  });

  it("derives regtest addresses from stored config when no adapter is connected", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { spark: { network: "regtest", connected: false } },
    });
    const result = await connectResult(makeHandlers());
    expect(result.network).toBe("regtest");
    expect(result.accounts[0]).toMatch(/^bcrt1/);
  });

  it("prefers the active protocol's stored network over other entries", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: {
        spark: { network: "regtest" },
        liquid: { network: "mainnet" },
      },
    });
    const result = await connectResult(makeHandlers());
    expect(result.network).toBe("regtest");
  });

  it("sanitizes an unsupported stored network to the protocol's safe alias", async () => {
    // SPARK supports regtest+mainnet; "signet" folds to regtest.
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { spark: { network: "signet" } },
    });
    const result = await connectResult(makeHandlers());
    expect(result.network).toBe("regtest");
  });

  it("keeps the mainnet default when nothing is stored", async () => {
    const result = await connectResult(makeHandlers());
    expect(result.network).toBe("mainnet");
    expect(result.accounts[0]).toMatch(/^bc1/);
  });

  it("still prefers a live adapter's network over stored config", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { spark: { network: "mainnet" } },
    });
    const result = await connectResult(makeHandlers({ connectedNetwork: "regtest" }));
    expect(result.network).toBe("regtest");
    expect(result.accounts[0]).toMatch(/^bcrt1/);
  });
});
