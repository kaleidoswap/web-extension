import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  connectProtocolWithStorage,
  updateProtocolNetworkWithStorage,
} from "@/background/protocol-storage";
import {
  connectRgbFamilyAfterUnlock,
  ensureRgbConnected,
  initializeProtocolsFromStorage,
} from "@/background/accounts";
import { saveEncryptedJwt } from "@/lib/wallet/credential-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("RGB node credential URL binding", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("does not reuse encrypted or legacy node-A credentials for a manual node-B connect", async () => {
    await saveEncryptedJwt("node-a-token", MNEMONIC, "http://localhost:3001");
    seedStorage({
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: true,
          transport: "http",
          nodeUrl: "http://localhost:3001",
          apiKey: "legacy-node-a-token",
          jwt: "legacy-node-a-token",
        },
      },
    });
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as any;

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3002" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });

    const config = connect.mock.calls[0][1] as Record<string, unknown>;
    expect(config.jwt).toBeUndefined();
    expect(config).not.toHaveProperty("apiKey");
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SAVED_NODE_URL,
      STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
      STORAGE_KEYS.SAVED_JWT_SALT,
      STORAGE_KEYS.SAVED_JWT_NODE_URL,
      STORAGE_KEYS.PROTOCOLS,
    ]);
    expect(stored[STORAGE_KEYS.SAVED_NODE_URL]).toBe("http://localhost:3002");
    expect(stored[STORAGE_KEYS.SAVED_JWT_ENCRYPTED]).toBeUndefined();
    expect(stored[STORAGE_KEYS.SAVED_JWT_SALT]).toBeUndefined();
    expect(stored[STORAGE_KEYS.SAVED_JWT_NODE_URL]).toBeUndefined();
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("apiKey");
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb).not.toHaveProperty("jwt");
  }, 30_000);

  it("does not reuse a node-A token during cold-start restore of node B", async () => {
    await saveEncryptedJwt("node-a-token", MNEMONIC, "http://localhost:3001");
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3002",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3002" },
      },
    });
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      setActiveProtocol: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as any;

    await initializeProtocolsFromStorage({ protocolManager, walletMnemonic: MNEMONIC });

    expect(connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({ nodeUrl: "http://localhost:3002", jwt: undefined }),
    );
  }, 30_000);

  it("does not reuse a node-A token during a network reconnect of node B", async () => {
    await saveEncryptedJwt("node-a-token", MNEMONIC, "http://localhost:3001");
    seedStorage({
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3002",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3002" },
      },
    });
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      disconnect: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as any;

    await updateProtocolNetworkWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      network: "testnet",
      walletMnemonic: MNEMONIC,
      getSessionMnemonic: async () => null,
      defaultMakerUrl: "",
      defaultArkadeServerUrl: "https://ark.example",
    });

    expect(connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({ nodeUrl: "http://localhost:3002", jwt: undefined }),
    );
  }, 30_000);

  it("treats an explicit empty token as a request to clear the selected node credential", async () => {
    await saveEncryptedJwt("node-token", MNEMONIC, "http://localhost:3001");
    seedStorage({
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3001" },
      },
    });
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as any;

    await connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3001", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });

    expect(connect.mock.calls[0][1].jwt).toBeUndefined();
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SAVED_JWT_ENCRYPTED,
      STORAGE_KEYS.SAVED_JWT_SALT,
      STORAGE_KEYS.SAVED_JWT_NODE_URL,
    ]);
    expect(stored[STORAGE_KEYS.SAVED_JWT_ENCRYPTED]).toBeUndefined();
    expect(stored[STORAGE_KEYS.SAVED_JWT_SALT]).toBeUndefined();
    expect(stored[STORAGE_KEYS.SAVED_JWT_NODE_URL]).toBeUndefined();
  }, 30_000);

  it("does not reuse a node-A token during lazy reconnect of node B", async () => {
    await saveEncryptedJwt("node-a-token", MNEMONIC, "http://localhost:3001");
    seedStorage({
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3002",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3002" },
      },
    });
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as any;

    await ensureRgbConnected({
      protocolManager,
      walletMnemonic: MNEMONIC,
      getSessionMnemonic: async () => null,
    });

    expect(connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({ nodeUrl: "http://localhost:3002", jwt: undefined }),
    );
  }, 30_000);

  it("does not reuse a node-A token during unlock reconnect of node B", async () => {
    await saveEncryptedJwt("node-a-token", MNEMONIC, "http://localhost:3001");
    seedStorage({
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3002",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3002" },
      },
    });
    const connect = vi.fn().mockResolvedValue(undefined);
    const protocolManager = {
      connect,
      disconnect: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as any;

    await connectRgbFamilyAfterUnlock({ protocolManager, mnemonic: MNEMONIC });

    expect(connect).toHaveBeenCalledWith(
      "RGB_LN",
      expect.objectContaining({ nodeUrl: "http://localhost:3002", jwt: undefined }),
    );
  }, 30_000);
});
