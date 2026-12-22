import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { connectRgbFamilyAfterUnlock, initializeProtocolsFromStorage } from "@/background/accounts";
import {
  connectProtocolWithStorage,
  migrateLegacyRgbCredentialsOnUnlock,
  updateProtocolNetworkWithStorage,
} from "@/background/protocol-storage";
import { loadDecryptedJwt, loadDecryptedNwcUri } from "@/lib/wallet/credential-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { sanitizeStoredProtocolConfigs } from "@/lib/wallet/networks";
import { clearStorage, mockStorageGet, mockStorageSet, seedStorage } from "./setup";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const LEGACY_NODE_TOKEN = "legacy-node-token";
const NWC_URI =
  "nostr+walletconnect://b889ff5b1513b641e2a139f661a661364979c5beee91842f8f0ef42ab558e9d4?relay=wss%3A%2F%2Frelay.example&secret=71a8c14c1628aa9c14a3c4a02b3d2a7b9f1c0e5d6a7b8c9d0e1f2a3b4c5d6e7f";
const CRYPTO_TIMEOUT = 30_000;

const defaultStorageGet = mockStorageGet.getMockImplementation();
const defaultStorageSet = mockStorageSet.getMockImplementation();

function makeProtocolManager(connected = false) {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    setActiveProtocol: vi.fn().mockResolvedValue(undefined),
    getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
    getAdapter: vi.fn().mockReturnValue({ isConnected: () => connected }),
  } as any;
}

function seedLegacyHttpConfig() {
  seedStorage({
    [STORAGE_KEYS.RGB_MODE]: "rln",
    [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
    [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
    [STORAGE_KEYS.PROTOCOLS]: {
      rgb: {
        connected: false,
        transport: "http",
        nodeUrl: "http://localhost:3001",
        apiKey: LEGACY_NODE_TOKEN,
        jwt: LEGACY_NODE_TOKEN,
        nwcUri: "stale-nwc-copy",
        mnemonic: "stale-mnemonic-copy",
      },
    },
  });
}

beforeEach(() => {
  clearStorage();
  mockStorageGet.mockImplementation(defaultStorageGet!);
  mockStorageSet.mockImplementation(defaultStorageSet!);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("legacy protocols.rgb credential migration", () => {
  it("does not expose legacy plaintext credentials through sanitized reconnect config", () => {
    const protocols = sanitizeStoredProtocolConfigs({
      rgb: {
        apiKey: LEGACY_NODE_TOKEN,
        jwt: "jwt-copy",
        nwcUri: NWC_URI,
        mnemonic: TEST_MNEMONIC,
      },
    });

    expect(protocols.rgb).not.toHaveProperty("apiKey");
    expect(protocols.rgb).not.toHaveProperty("jwt");
    expect(protocols.rgb).not.toHaveProperty("nwcUri");
    expect(protocols.rgb).not.toHaveProperty("mnemonic");
  });

  it(
    "migrates and verifies raw HTTP and NWC credentials before removing unlock plaintext",
    async () => {
      seedStorage({
        [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
        [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
        [STORAGE_KEYS.PROTOCOLS]: {
          rgb: {
            connected: true,
            transport: "http",
            nodeUrl: "http://localhost:3001",
            apiKey: LEGACY_NODE_TOKEN,
            jwt: LEGACY_NODE_TOKEN,
            nwcUri: NWC_URI,
            mnemonic: "stale-plaintext-mnemonic",
          },
        },
      });

      await migrateLegacyRgbCredentialsOnUnlock(TEST_MNEMONIC);

      expect(await loadDecryptedJwt(TEST_MNEMONIC)).toBe(LEGACY_NODE_TOKEN);
      expect(await loadDecryptedNwcUri(TEST_MNEMONIC)).toBe(NWC_URI);
      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.PROTOCOLS,
        STORAGE_KEYS.SAVED_JWT_NODE_URL,
      ]);
      expect(stored[STORAGE_KEYS.SAVED_JWT_NODE_URL]).toBe("http://localhost:3001");
      expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("apiKey");
      expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("jwt");
      expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("nwcUri");
      expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("mnemonic");
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "preserves the raw recovery source and does not reconnect when unlock migration fails",
    async () => {
      seedLegacyHttpConfig();
      const before = await chrome.storage.local.get(null);
      const protocolManager = makeProtocolManager();
      mockStorageSet.mockImplementation(async (items: Record<string, unknown>) => {
        if (STORAGE_KEYS.SAVED_JWT_ENCRYPTED in items) {
          throw new Error("unlock migration storage unavailable");
        }
        return defaultStorageSet!(items);
      });

      await expect(
        connectRgbFamilyAfterUnlock({ protocolManager, mnemonic: TEST_MNEMONIC }),
      ).rejects.toThrow("unlock migration storage unavailable");

      expect(await chrome.storage.local.get(null)).toEqual(before);
      expect(protocolManager.connect).not.toHaveBeenCalled();
    },
    CRYPTO_TIMEOUT,
  );

  it("keeps locked cold start fail-closed without consuming legacy plaintext", async () => {
    seedLegacyHttpConfig();
    seedStorage({ [STORAGE_KEYS.FIRST_TIME_SETUP]: true });
    const before = await chrome.storage.local.get(null);
    const protocolManager = makeProtocolManager();

    await initializeProtocolsFromStorage({ protocolManager, walletMnemonic: null });

    expect(protocolManager.connect).not.toHaveBeenCalled();
    expect(await chrome.storage.local.get(null)).toEqual(before);
  });

  it(
    "migrates raw credentials before cold-start reconnect with a restored unlocked session",
    async () => {
      seedLegacyHttpConfig();
      seedStorage({
        [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
        [STORAGE_KEYS.PROTOCOLS]: {
          rgb: {
            connected: true,
            transport: "http",
            nodeUrl: "http://localhost:3001",
            apiKey: LEGACY_NODE_TOKEN,
            jwt: LEGACY_NODE_TOKEN,
          },
        },
      });
      const protocolManager = makeProtocolManager();

      await initializeProtocolsFromStorage({
        protocolManager,
        walletMnemonic: TEST_MNEMONIC,
      });

      expect(protocolManager.connect).toHaveBeenCalledWith(
        "RGB_LN",
        expect.objectContaining({ jwt: LEGACY_NODE_TOKEN }),
      );
      expect(await loadDecryptedJwt(TEST_MNEMONIC)).toBe(LEGACY_NODE_TOKEN);
      const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
      expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("apiKey");
      expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("jwt");
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "migrates a legacy protocols.rgb node token before purging every plaintext copy",
    async () => {
      seedLegacyHttpConfig();
      const protocolManager = makeProtocolManager();

      await connectProtocolWithStorage({
        protocolManager,
        protocol: "RGB_LN",
        config: {
          transport: "http",
          nodeUrl: "http://localhost:3001",
        },
        defaultMakerUrl: "https://maker.example",
        getMnemonic: async () => TEST_MNEMONIC,
      });

      expect(protocolManager.connect).toHaveBeenCalledWith(
        "RGB_LN",
        expect.objectContaining({ jwt: LEGACY_NODE_TOKEN }),
      );
      expect(protocolManager.connect.mock.calls[0][1]).not.toHaveProperty("apiKey");
      expect(await loadDecryptedJwt(TEST_MNEMONIC)).toBe(LEGACY_NODE_TOKEN);

      const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
      expect(stored.protocols.rgb.connected).toBe(true);
      expect(stored.protocols.rgb).not.toHaveProperty("apiKey");
      expect(stored.protocols.rgb).not.toHaveProperty("jwt");
      expect(stored.protocols.rgb).not.toHaveProperty("nwcUri");
      expect(stored.protocols.rgb).not.toHaveProperty("mnemonic");
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "migrates the legacy node token before a network-change reconnect",
    async () => {
      seedLegacyHttpConfig();
      const protocolManager = makeProtocolManager(true);

      await updateProtocolNetworkWithStorage({
        protocolManager,
        protocol: "RGB_LN",
        network: "testnet",
        walletMnemonic: TEST_MNEMONIC,
        getSessionMnemonic: async () => null,
        defaultMakerUrl: "https://maker.example",
        defaultArkadeServerUrl: "https://ark.example",
      });

      expect(await loadDecryptedJwt(TEST_MNEMONIC)).toBe(LEGACY_NODE_TOKEN);
      expect(protocolManager.connect).toHaveBeenCalledWith(
        "RGB_LN",
        expect.objectContaining({ jwt: LEGACY_NODE_TOKEN, network: "testnet" }),
      );
      expect(protocolManager.connect.mock.calls[0][1]).not.toHaveProperty("apiKey");

      const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
      expect(stored.protocols.rgb).not.toHaveProperty("apiKey");
      expect(stored.protocols.rgb).not.toHaveProperty("jwt");
      expect(stored.protocols.rgb).not.toHaveProperty("nwcUri");
      expect(stored.protocols.rgb).not.toHaveProperty("mnemonic");
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "leaves no plaintext NWC URI after encrypted write and readback verification",
    async () => {
      seedStorage({
        [STORAGE_KEYS.PROTOCOLS]: {
          rgb: {
            connected: false,
            apiKey: "stale-http-token",
            jwt: "stale-http-jwt",
            nwcUri: "stale-nwc-uri",
            mnemonic: "stale-mnemonic",
          },
        },
      });
      const protocolManager = makeProtocolManager();

      await connectProtocolWithStorage({
        protocolManager,
        protocol: "RGB_LN",
        config: { transport: "nwc", nwcUri: NWC_URI },
        defaultMakerUrl: "https://maker.example",
        getMnemonic: async () => TEST_MNEMONIC,
      });

      expect(await loadDecryptedNwcUri(TEST_MNEMONIC)).toBe(NWC_URI);
      const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
      expect(stored.protocols.rgb.connected).toBe(true);
      expect(stored.protocols.rgb).not.toHaveProperty("apiKey");
      expect(stored.protocols.rgb).not.toHaveProperty("jwt");
      expect(stored.protocols.rgb).not.toHaveProperty("nwcUri");
      expect(stored.protocols.rgb).not.toHaveProperty("mnemonic");
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "fails closed and preserves the legacy source when encrypted storage fails",
    async () => {
      seedLegacyHttpConfig();
      seedStorage({ [STORAGE_KEYS.RGB_MODE]: "l1" });
      const before = await chrome.storage.local.get(null);
      const protocolManager = makeProtocolManager();
      const onRgbConfiguredChange = vi.fn();

      mockStorageSet.mockImplementation(async (items: Record<string, unknown>) => {
        if (STORAGE_KEYS.SAVED_JWT_ENCRYPTED in items) {
          throw new Error("encrypted storage unavailable");
        }
        return defaultStorageSet!(items);
      });

      await expect(
        connectProtocolWithStorage({
          protocolManager,
          protocol: "RGB_LN",
          config: {
            transport: "http",
            nodeUrl: "http://localhost:3001",
            apiKey: LEGACY_NODE_TOKEN,
          },
          defaultMakerUrl: "https://maker.example",
          getMnemonic: async () => TEST_MNEMONIC,
          onRgbConfiguredChange,
        }),
      ).rejects.toThrow("encrypted storage unavailable");

      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.RGB_MODE,
        STORAGE_KEYS.PROTOCOLS,
      ]);
      expect(stored[STORAGE_KEYS.RGB_MODE]).toBe("l1");
      expect(stored.protocols.rgb.connected).toBe(false);
      expect(stored.protocols.rgb.apiKey).toBe(LEGACY_NODE_TOKEN);
      expect(stored.protocols.rgb.jwt).toBe(LEGACY_NODE_TOKEN);
      expect(stored.protocols.rgb.nwcUri).toBe("stale-nwc-copy");
      expect(stored.protocols.rgb.mnemonic).toBe("stale-mnemonic-copy");
      expect(await chrome.storage.local.get(null)).toEqual(before);
      expect(protocolManager.disconnect).toHaveBeenCalledWith("RGB_LN");
      expect(onRgbConfiguredChange).not.toHaveBeenCalled();
    },
    CRYPTO_TIMEOUT,
  );

  it(
    "fails closed and preserves the legacy source when encrypted readback does not match",
    async () => {
      seedLegacyHttpConfig();
      seedStorage({ [STORAGE_KEYS.RGB_MODE]: "l1" });
      const before = await chrome.storage.local.get(null);
      const protocolManager = makeProtocolManager();
      let corruptNextEncryptedRead = false;

      mockStorageSet.mockImplementation(async (items: Record<string, unknown>) => {
        const result = await defaultStorageSet!(items);
        if (STORAGE_KEYS.SAVED_JWT_ENCRYPTED in items) corruptNextEncryptedRead = true;
        return result;
      });
      mockStorageGet.mockImplementation(async (keys: string | string[] | null) => {
        const result = await defaultStorageGet!(keys);
        if (
          corruptNextEncryptedRead &&
          Array.isArray(keys) &&
          keys.includes(STORAGE_KEYS.SAVED_JWT_ENCRYPTED)
        ) {
          corruptNextEncryptedRead = false;
          return { ...result, [STORAGE_KEYS.SAVED_JWT_ENCRYPTED]: "not-valid-json" };
        }
        return result;
      });

      await expect(
        connectProtocolWithStorage({
          protocolManager,
          protocol: "RGB_LN",
          config: {
            transport: "http",
            nodeUrl: "http://localhost:3001",
            apiKey: LEGACY_NODE_TOKEN,
          },
          defaultMakerUrl: "https://maker.example",
          getMnemonic: async () => TEST_MNEMONIC,
        }),
      ).rejects.toThrow(/credential verification/i);

      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.RGB_MODE,
        STORAGE_KEYS.PROTOCOLS,
      ]);
      expect(stored[STORAGE_KEYS.RGB_MODE]).toBe("l1");
      expect(stored.protocols.rgb.connected).toBe(false);
      expect(stored.protocols.rgb.apiKey).toBe(LEGACY_NODE_TOKEN);
      expect(await chrome.storage.local.get(null)).toEqual(before);
      expect(protocolManager.disconnect).toHaveBeenCalledWith("RGB_LN");
    },
    CRYPTO_TIMEOUT,
  );
});
