import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearStorage } from "./setup";

/**
 * Wallets created before the move to Mutinynet carry `signet.arkade.sh`,
 * often beside a defaulted `mainnet` label. Read literally that pair routed
 * a test wallet to the mainnet server and the mainnet Intents solver. These
 * pin the three layers that now refuse to: the network inference, the
 * one-shot storage migration, and the solver resolution.
 */

import {
  ARKADE_SERVER_URLS,
  inferArkadeNetwork,
  isLegacyTestArkadeServerUrl,
  isTestNetworkArkadeServerUrl,
  resolveArkadeConnectTarget,
} from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { runStorageMigrations } from "@/lib/runtime/storage-migrations";
import { migrateLegacyArkadeServer } from "@/lib/runtime/migrate-legacy-arkade-server";
import {
  currentArkadeNetwork,
  resolveEffectiveProvider,
  resolveSolvers,
} from "@/background/arkade-intents";

const LEGACY = "https://signet.arkade.sh";
const base = { enabled: true, relays: ["wss://nostr.arkade.sh"], solverPubkey: "a".repeat(64) };

describe("Arkade test-network detection", () => {
  it("treats the legacy signet server as a test network", () => {
    expect(isLegacyTestArkadeServerUrl(LEGACY)).toBe(true);
    expect(isLegacyTestArkadeServerUrl(`${LEGACY}/`)).toBe(true);
    expect(isTestNetworkArkadeServerUrl(LEGACY)).toBe(true);
    expect(isTestNetworkArkadeServerUrl(ARKADE_SERVER_URLS.signet)).toBe(true);
    expect(isTestNetworkArkadeServerUrl("https://ark.signet.example.org")).toBe(true);
  });

  it("does not mistake mainnet or look-alike hosts for a test network", () => {
    expect(isTestNetworkArkadeServerUrl(ARKADE_SERVER_URLS.mainnet)).toBe(false);
    expect(isTestNetworkArkadeServerUrl("https://notsignet.example.com")).toBe(false);
    expect(isTestNetworkArkadeServerUrl("")).toBe(false);
    expect(isTestNetworkArkadeServerUrl(undefined)).toBe(false);
  });

  it("lets a test-network URL outrank a defaulted mainnet label", () => {
    expect(inferArkadeNetwork("mainnet", LEGACY)).toBe("signet");
    expect(inferArkadeNetwork(undefined, undefined, LEGACY)).toBe("signet");
    expect(inferArkadeNetwork("signet", ARKADE_SERVER_URLS.mainnet)).toBe("signet");
    expect(inferArkadeNetwork("mainnet", ARKADE_SERVER_URLS.mainnet)).toBe("mainnet");
    expect(inferArkadeNetwork(undefined)).toBe("mainnet");
  });

  it("connects a legacy wallet to the Mutinynet server, not mainnet", () => {
    expect(resolveArkadeConnectTarget("mainnet", LEGACY)).toEqual({
      network: "signet",
      arkServerUrl: ARKADE_SERVER_URLS.signet,
    });
    expect(resolveArkadeConnectTarget("mainnet", undefined, ARKADE_SERVER_URLS.mainnet)).toEqual({
      network: "mainnet",
      arkServerUrl: ARKADE_SERVER_URLS.mainnet,
    });
  });
});

describe("legacy signet Arkade server migration", () => {
  beforeEach(() => clearStorage());
  afterEach(() => clearStorage());

  it("rewrites signet.arkade.sh to Mutinynet and pins the network to signet", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.ARKADE_SERVER_URL]: LEGACY,
      [STORAGE_KEYS.PROTOCOLS]: {
        arkade: { network: "mainnet", arkServerUrl: LEGACY, connected: true },
        spark: { network: "mainnet" },
      },
    });
    await migrateLegacyArkadeServer();
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.ARKADE_SERVER_URL,
      STORAGE_KEYS.PROTOCOLS,
    ]);
    expect(stored[STORAGE_KEYS.ARKADE_SERVER_URL]).toBe(ARKADE_SERVER_URLS.signet);
    const protocols = stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>;
    expect(protocols.arkade).toMatchObject({
      network: "signet",
      arkServerUrl: ARKADE_SERVER_URLS.signet,
      connected: true,
    });
    // Other accounts are untouched.
    expect(protocols.spark).toEqual({ network: "mainnet" });
  });

  it("leaves mainnet wallets alone", async () => {
    const protocols = { arkade: { network: "mainnet", arkServerUrl: ARKADE_SERVER_URLS.mainnet } };
    await chrome.storage.local.set({
      [STORAGE_KEYS.ARKADE_SERVER_URL]: ARKADE_SERVER_URLS.mainnet,
      [STORAGE_KEYS.PROTOCOLS]: protocols,
    });
    await migrateLegacyArkadeServer();
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.ARKADE_SERVER_URL,
      STORAGE_KEYS.PROTOCOLS,
    ]);
    expect(stored[STORAGE_KEYS.ARKADE_SERVER_URL]).toBe(ARKADE_SERVER_URLS.mainnet);
    expect(stored[STORAGE_KEYS.PROTOCOLS]).toEqual(protocols);
  });

  it("is idempotent", async () => {
    await chrome.storage.local.set({ [STORAGE_KEYS.ARKADE_SERVER_URL]: LEGACY });
    await migrateLegacyArkadeServer();
    await migrateLegacyArkadeServer();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.ARKADE_SERVER_URL);
    expect(stored[STORAGE_KEYS.ARKADE_SERVER_URL]).toBe(ARKADE_SERVER_URLS.signet);
  });

  it("runs on startup for an existing wallet at the previous schema", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.STORAGE_SCHEMA_VERSION]: 2,
      [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: JSON.stringify({ iv: "x", ciphertext: "y" }),
      [STORAGE_KEYS.ARKADE_SERVER_URL]: LEGACY,
      [STORAGE_KEYS.PROTOCOLS]: { arkade: { network: "mainnet" } },
    });
    await runStorageMigrations();
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.ARKADE_SERVER_URL,
      STORAGE_KEYS.PROTOCOLS,
    ]);
    expect(stored[STORAGE_KEYS.ARKADE_SERVER_URL]).toBe(ARKADE_SERVER_URLS.signet);
    expect(
      (stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>).arkade.network,
    ).toBe("signet");
  });
});

describe("Intents solver follows the wallet's network", () => {
  beforeEach(() => clearStorage());
  afterEach(() => clearStorage());

  it("routes a legacy signet server to our signet solver, never Ark Labs mainnet", () => {
    expect(resolveSolvers(LEGACY, base).map((s) => s.id)).toEqual(["kaleidoswap"]);
    expect(resolveEffectiveProvider({ network: "mainnet", arkServerUrl: LEGACY }, base)).toBe(
      "kaleidoswap",
    );
  });

  it("uses the network label when the server URL is unknown", () => {
    expect(resolveSolvers({ network: "signet" }, base).map((s) => s.id)).toEqual(["kaleidoswap"]);
    expect(resolveSolvers({ network: "mainnet" }, base).map((s) => s.id)).toEqual(["arkade-labs"]);
  });

  it("reads a cold wallet's network from storage instead of defaulting to mainnet", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.ARKADE_SERVER_URL]: LEGACY,
      [STORAGE_KEYS.PROTOCOLS]: { arkade: { network: "mainnet" } },
    });
    const where = await currentArkadeNetwork();
    expect(where.network).toBe("signet");
    expect(resolveEffectiveProvider(where, base)).toBe("kaleidoswap");
  });
});
