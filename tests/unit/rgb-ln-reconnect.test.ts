import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/wallet/credential-store", () => ({
  loadDecryptedJwt: vi.fn().mockResolvedValue("node-jwt"),
  loadDecryptedJwtForNode: vi.fn().mockResolvedValue("node-jwt"),
  loadDecryptedNwcUri: vi.fn().mockResolvedValue(null),
  prepareEncryptedCredential: vi.fn().mockResolvedValue({
    encryptedJson: "encrypted-node-jwt",
    salt: "test-salt",
  }),
}));

import { initializeProtocolsFromStorage } from "@/background/accounts";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

describe("RGB_LN auto-reconnect on startup", () => {
  const mnemonic =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  beforeEach(() => {
    clearStorage();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function seedRlnWallet() {
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: true,
          nodeUrl: "http://localhost:3001",
          apiKey: "maker-key",
        },
        rgbL1: { connected: true, network: "signet" },
      },
    });
  }

  it("reconnects RGB_LN with the wallet mnemonic and does not fall back to RGB_L1", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/networkinfo")
          ? new Response(JSON.stringify({ network: "Regtest" }))
          : new Response(JSON.stringify({ network: "SignetCustom", assets: [] })),
      ),
    );
    seedRlnWallet();
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      setActiveProtocol: vi.fn(),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as any;

    await initializeProtocolsFromStorage({
      protocolManager,
      walletMnemonic: mnemonic,
    });

    expect(connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({
        protocol: "RGB_LN",
        mnemonic,
        transport: "http",
        nodeUrl: "http://localhost:3001",
        makerUrl: "",
        makerUrlExplicit: false,
        jwt: "node-jwt",
      }),
    );
    const reconnectConfig = connect.mock.calls.find(([protocol]) => protocol === "RGB_LN")?.[1];
    expect(reconnectConfig).not.toHaveProperty("apiKey");
    const connectedProtocols = connect.mock.calls.map((c) => c[0]);
    expect(connectedProtocols).not.toContain("RGB_L1");
  });

  it("does NOT reconnect RGB_LN when the wallet switched to RGB-L1 mode", async () => {
    // protocols.rgb.connected can linger true after a switch; the rgbMode gate
    // is what enforces mutual exclusivity on restore.
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.RGB_MODE]: "l1",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: true,
          nodeUrl: "http://localhost:3001",
          apiKey: "maker-key",
        },
        rgbL1: { connected: true, network: "signet" },
      },
    });
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      setActiveProtocol: vi.fn(),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true, refreshBalances: vi.fn() }),
    } as any;

    await initializeProtocolsFromStorage({ protocolManager, walletMnemonic: mnemonic });

    const connectedProtocols = connect.mock.calls.map((c) => c[0]);
    expect(connectedProtocols).not.toContain("RGB_LN");
    expect(connectedProtocols).toContain("RGB_L1");
  });

  it("skips RGB_LN auto-connect when the wallet is locked (no mnemonic)", async () => {
    seedRlnWallet();
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      setActiveProtocol: vi.fn(),
      getAdapter: vi.fn(),
    } as any;

    await initializeProtocolsFromStorage({
      protocolManager,
      walletMnemonic: null,
    });

    expect(connect).not.toHaveBeenCalled();
  });
});
