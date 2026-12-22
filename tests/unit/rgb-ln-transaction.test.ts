import { beforeEach, describe, expect, it, vi } from "vitest";

import { connectProtocolWithStorage } from "@/background/protocol-storage";
import { saveEncryptedJwt } from "@/lib/wallet/credential-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, mockStorageRemove, mockStorageSet, seedStorage } from "./setup";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const defaultStorageSet = mockStorageSet.getMockImplementation();
const defaultStorageRemove = mockStorageRemove.getMockImplementation();

describe("RGB_LN transactional persistence", () => {
  beforeEach(() => {
    clearStorage();
    mockStorageSet.mockImplementation(defaultStorageSet!);
    mockStorageRemove.mockImplementation(defaultStorageRemove!);
  });

  it("restores exact storage and a previously connected RGB_L1 runtime when persistence fails", async () => {
    seedStorage({
      [STORAGE_KEYS.RGB_MODE]: "l1",
      [STORAGE_KEYS.SAVED_NODE_URL]: "https://old-node.example",
      [STORAGE_KEYS.SAVED_MAKER_URL]: "https://old-maker.example",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.SAVED_JWT_ENCRYPTED]: "old-encrypted-payload",
      [STORAGE_KEYS.SAVED_JWT_SALT]: "old-salt",
      [STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED]: "old-nwc-payload",
      [STORAGE_KEYS.SAVED_NWC_URI_SALT]: "old-nwc-salt",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: false,
          transport: "http",
          nodeUrl: "https://old-node.example",
          makerUrl: "https://old-maker.example",
          makerUrlExplicit: true,
        },
        rgbL1: {
          connected: true,
          network: "regtest",
          indexerUrl: "tcp://localhost:50001",
          transportEndpoints: ["rpc://localhost:3000/json-rpc"],
        },
      },
    });
    const before = await chrome.storage.local.get(null);
    let rgbLnConnected = false;
    let rgbL1Connected = true;
    const connect = vi.fn(async (protocol: string) => {
      if (protocol === "RGB_LN") rgbLnConnected = true;
      if (protocol === "RGB_L1") rgbL1Connected = true;
    });
    const protocolManager = {
      connect,
      disconnect: vi.fn(async (protocol: string) => {
        if (protocol === "RGB_LN") rgbLnConnected = false;
        if (protocol === "RGB_L1") rgbL1Connected = false;
      }),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_L1"),
      setActiveProtocol: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn((protocol: string) => ({
        isConnected: () => (protocol === "RGB_L1" ? rgbL1Connected : rgbLnConnected),
      })),
    } as any;
    let failed = false;
    mockStorageSet.mockImplementation(async (items: Record<string, unknown>) => {
      if (rgbLnConnected && !failed) {
        failed = true;
        throw new Error("injected post-connect storage failure");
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
          jwt: "new-node-token",
        },
        defaultMakerUrl: "",
        getMnemonic: async () => MNEMONIC,
      }),
    ).rejects.toThrow("injected post-connect storage failure");

    expect(await chrome.storage.local.get(null)).toEqual(before);
    expect(rgbLnConnected).toBe(false);
    expect(rgbL1Connected).toBe(true);
    expect(connect.mock.calls.map(([protocol]) => protocol)).toEqual(["RGB_LN", "RGB_L1"]);
  }, 30_000);

  it("reconnects the previous RLN node, token, and maker when obsolete-key cleanup fails", async () => {
    await saveEncryptedJwt("old-node-token", MNEMONIC);
    seedStorage({
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.SAVED_MAKER_URL]: "http://localhost:8000",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: {
          connected: true,
          transport: "http",
          nodeUrl: "http://localhost:3001",
          makerUrl: "http://localhost:8000",
          makerUrlExplicit: true,
        },
        rgbL1: { connected: false },
      },
    });
    const before = await chrome.storage.local.get(null);
    let installedConfig: Record<string, unknown> | null = {
      nodeUrl: "http://localhost:3001",
      jwt: "old-node-token",
      makerUrl: "http://localhost:8000",
    };
    const connect = vi.fn(async (_protocol: string, config: Record<string, unknown>) => {
      installedConfig = config;
    });
    const protocolManager = {
      connect,
      disconnect: vi.fn(async (protocol: string) => {
        if (protocol === "RGB_LN") installedConfig = null;
      }),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      setActiveProtocol: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn((protocol: string) => ({
        isConnected: () => protocol === "RGB_LN" && installedConfig !== null,
      })),
    } as any;
    let failed = false;
    mockStorageRemove.mockImplementation(async (keys: string | string[]) => {
      if (installedConfig?.nodeUrl === "http://localhost:3002" && !failed) {
        failed = true;
        throw new Error("injected obsolete-key cleanup failure");
      }
      return defaultStorageRemove!(keys);
    });

    await expect(
      connectProtocolWithStorage({
        protocolManager,
        protocol: "RGB_LN",
        config: {
          transport: "http",
          nodeUrl: "http://localhost:3002",
          jwt: "new-node-token",
        },
        defaultMakerUrl: "",
        getMnemonic: async () => MNEMONIC,
      }),
    ).rejects.toThrow("injected obsolete-key cleanup failure");

    expect(await chrome.storage.local.get(null)).toEqual(before);
    expect(installedConfig).toMatchObject({
      nodeUrl: "http://localhost:3001",
      jwt: "old-node-token",
      makerUrl: "http://localhost:8000",
    });
  }, 30_000);
});
