import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initializeProtocolsFromStorage } from "@/background/accounts";
import { connectProtocolWithStorage } from "@/background/protocol-storage";
import { saveEncryptedJwt } from "@/lib/wallet/credential-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

const DEFAULT_MAKER_URL = "https://api.signet.kaleidoswap.com";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// Argon2id key derivation is slow — give the JWT-encryption tests headroom.
const CRYPTO_TIMEOUT = 30_000;

function makeProtocolManager() {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    setActiveProtocol: vi.fn(),
    getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
  } as any;
}

beforeEach(() => {
  // Compatibility probing is covered separately. These storage tests must not
  // depend on whichever node/maker happens to be running on the developer host.
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("connectProtocolWithStorage — RGB maker URL", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("honors a user-supplied maker URL instead of the default", async () => {
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: {
        nodeUrl: "http://localhost:3001",
        makerUrl: "http://localhost:8000",
        apiKey: "jwt-token",
      },
      defaultMakerUrl: DEFAULT_MAKER_URL,
      getMnemonic: async () => TEST_MNEMONIC,
    });

    expect(protocolManager.connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({ makerUrl: "http://localhost:8000" }),
    );
  });

  it("keeps maker unset when the caller omits one", async () => {
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: {
        nodeUrl: "http://localhost:3001",
        apiKey: "jwt-token",
      },
      defaultMakerUrl: DEFAULT_MAKER_URL,
      getMnemonic: async () => TEST_MNEMONIC,
    });

    expect(protocolManager.connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({ makerUrl: "", makerUrlExplicit: false }),
    );
  });

  it("treats blank/whitespace-only maker URLs as unset", async () => {
    seedStorage({ [STORAGE_KEYS.SAVED_MAKER_URL]: "https://old-maker.example" });
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: {
        nodeUrl: "http://localhost:3001",
        makerUrl: "   ",
        apiKey: "jwt-token",
      },
      defaultMakerUrl: DEFAULT_MAKER_URL,
      getMnemonic: async () => TEST_MNEMONIC,
    });

    expect(protocolManager.connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({ makerUrl: "", makerUrlExplicit: false }),
    );
    const stored = await chrome.storage.local.get(STORAGE_KEYS.SAVED_MAKER_URL);
    expect(stored[STORAGE_KEYS.SAVED_MAKER_URL]).toBeUndefined();
  });

  it("persists the chosen maker URL into chrome.storage.local under protocols.rgb", async () => {
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: {
        nodeUrl: "http://localhost:3001",
        makerUrl: "http://localhost:8000",
        apiKey: "jwt-token",
      },
      defaultMakerUrl: DEFAULT_MAKER_URL,
      getMnemonic: async () => TEST_MNEMONIC,
    });

    const stored = await chrome.storage.local.get("protocols");
    expect(stored.protocols.rgb).toEqual(
      expect.objectContaining({ makerUrl: "http://localhost:8000", connected: true }),
    );
    expect(stored.protocols.rgb).not.toHaveProperty("jwt");
    expect(stored.protocols.rgb).not.toHaveProperty("apiKey");
  });

  it("purges legacy plaintext RGB credentials on reconnect", async () => {
    seedStorage({
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: true,
          nodeUrl: "http://localhost:3001",
          makerUrl: "http://localhost:8000",
          jwt: "legacy-jwt",
          apiKey: "legacy-api-key",
        },
      },
    });
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: {
        nodeUrl: "http://localhost:3001",
        makerUrl: "http://localhost:8000",
        jwt: "fresh-jwt",
      },
      defaultMakerUrl: DEFAULT_MAKER_URL,
      getMnemonic: async () => TEST_MNEMONIC,
    });

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("jwt");
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("apiKey");
  });

  it("keeps legacy node-only HTTP connects independent of the default maker", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/networkinfo")
          ? new Response(JSON.stringify({ network: "Regtest" }))
          : new Response(JSON.stringify({ network: "SignetCustom", assets: [] })),
      ),
    );
    const protocolManager = makeProtocolManager();

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3001" },
      defaultMakerUrl: DEFAULT_MAKER_URL,
      getMnemonic: async () => TEST_MNEMONIC,
    });

    expect(protocolManager.connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({
        nodeUrl: "http://localhost:3001",
        makerUrl: "",
        makerUrlExplicit: false,
      }),
    );
  });

  it("preserves RGB-L1 when a foreground RLN compatibility check fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/networkinfo")
          ? new Response(JSON.stringify({ network: "Regtest" }))
          : new Response(JSON.stringify({ network: "SignetCustom", assets: [] })),
      ),
    );
    seedStorage({ [STORAGE_KEYS.SAVED_MAKER_URL]: "https://working-maker.example" });
    const protocolManager = {
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
      setActiveProtocol: vi.fn(),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_L1"),
    } as any;
    seedStorage({ [STORAGE_KEYS.RGB_MODE]: "l1" });

    await expect(
      connectProtocolWithStorage({
        protocolManager,
        protocol: "RGB_LN",
        config: {
          transport: "http",
          nodeUrl: "http://localhost:3001",
          makerUrl: DEFAULT_MAKER_URL,
        },
        defaultMakerUrl: DEFAULT_MAKER_URL,
        getMnemonic: async () => TEST_MNEMONIC,
      }),
    ).rejects.toThrow("RLN node is on Regtest, but the maker is on SignetCustom");

    expect(protocolManager.disconnect).not.toHaveBeenCalled();
    expect(protocolManager.connect).not.toHaveBeenCalled();
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.RGB_MODE,
      STORAGE_KEYS.SAVED_MAKER_URL,
    ]);
    expect(stored[STORAGE_KEYS.RGB_MODE]).toBe("l1");
    expect(stored[STORAGE_KEYS.SAVED_MAKER_URL]).toBe("https://working-maker.example");
  });
});

describe("initializeProtocolsFromStorage — RGB cold-start auto-connect", () => {
  beforeEach(() => {
    clearStorage();
  });

  it(
    "overlays SAVED_MAKER_URL + decrypted JWT onto a stale protocols.rgb config",
    async () => {
      const connect = vi.fn().mockResolvedValue(undefined);
      const protocolManager = {
        connect,
        setActiveProtocol: vi.fn(),
        getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
      } as any;

      seedStorage({
        [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
        [STORAGE_KEYS.RGB_MODE]: "rln",
        [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
        [STORAGE_KEYS.SAVED_MAKER_URL]: "http://localhost:8000",
        [STORAGE_KEYS.PROTOCOLS]: {
          rgb: {
            // Simulates state from a buggier earlier build: the saved-URL keys
            // point at localhost, but protocols.rgb.* still has the old default.
            connected: true,
            nodeUrl: "http://localhost:3001",
            apiKey: "maker-key",
            makerUrl: DEFAULT_MAKER_URL,
          },
        },
      });
      // The JWT now lives in the encrypted credential store.
      await saveEncryptedJwt("jwt-fresh", TEST_MNEMONIC);

      await initializeProtocolsFromStorage({
        protocolManager,
        walletMnemonic: TEST_MNEMONIC,
      });

      expect(connect).toHaveBeenCalledWith(
        "RGB_LN",
        expect.objectContaining({
          protocol: "RGB_LN",
          nodeUrl: "http://localhost:3001",
          jwt: "jwt-fresh",
          makerUrl: "http://localhost:8000",
        }),
      );
    },
    CRYPTO_TIMEOUT,
  );

  it("migrates a plaintext protocols.rgb token before unlocked cold-start reconnect", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      setActiveProtocol: vi.fn(),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as any;

    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: true,
          nodeUrl: "http://localhost:3001",
          apiKey: "legacy-plaintext-token",
          jwt: "legacy-plaintext-token",
        },
      },
    });

    await initializeProtocolsFromStorage({
      protocolManager,
      walletMnemonic: TEST_MNEMONIC,
    });

    const reconnectConfig = connect.mock.calls.find(([protocol]) => protocol === "RGB_LN")?.[1];
    expect(reconnectConfig).not.toHaveProperty("apiKey");
    expect(reconnectConfig.jwt).toBe("legacy-plaintext-token");
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("apiKey");
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("jwt");
  });

  it("ignores an unmarked legacy maker URL when SAVED_MAKER_URL is unset", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      setActiveProtocol: vi.fn(),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as any;

    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: true,
          nodeUrl: "http://localhost:3001",
          makerUrl: "http://stored.example",
        },
      },
    });

    await initializeProtocolsFromStorage({ protocolManager, walletMnemonic: TEST_MNEMONIC });

    expect(connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({ makerUrl: "", makerUrlExplicit: false }),
    );
  });

  it("rejects a stored node/maker mismatch during cold-start auto-connect", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/networkinfo")
          ? new Response(JSON.stringify({ network: "Regtest" }))
          : new Response(JSON.stringify({ network: "SignetCustom", assets: [] })),
      ),
    );
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      setActiveProtocol: vi.fn(),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as any;

    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.SAVED_MAKER_URL]: DEFAULT_MAKER_URL,
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: true,
          nodeUrl: "http://localhost:3001",
          makerUrl: DEFAULT_MAKER_URL,
        },
      },
    });

    await initializeProtocolsFromStorage({ protocolManager, walletMnemonic: TEST_MNEMONIC });

    expect(connect).not.toHaveBeenCalled();
  });
});
