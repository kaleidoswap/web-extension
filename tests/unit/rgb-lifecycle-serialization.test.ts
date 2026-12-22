import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  connectRgbFamilyAfterUnlock,
  ensureRgbConnected,
  initializeProtocolsFromStorage,
} from "@/background/accounts";
import {
  clearRgbConfigWithStorage,
  connectProtocolWithStorage,
  disconnectProtocolWithStorage,
  updateProtocolNetworkWithStorage,
} from "@/background/protocol-storage";
import { getDappWalletAuthority } from "@/background/dapp-authority";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("RGB lifecycle serialization", () => {
  beforeEach(() => {
    clearStorage();
  });

  it("leaves the last-enqueued RGB connect installed when two requests overlap", async () => {
    const firstConnect = deferred();
    const firstEntered = deferred();
    const secondEntered = deferred();
    let installedNodeUrl = "";
    const connect = vi.fn(async (_protocol: string, config: Record<string, unknown>) => {
      if (config.nodeUrl === "http://localhost:3001") {
        firstEntered.resolve();
        await firstConnect.promise;
      } else {
        secondEntered.resolve();
      }
      installedNodeUrl = String(config.nodeUrl);
    });
    const protocolManager = {
      connect,
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as any;

    const first = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3001", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });
    await firstEntered.promise;

    const second = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3002", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });

    const secondEnteredBeforeRelease = await Promise.race([
      secondEntered.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);
    expect(secondEnteredBeforeRelease).toBe(false);

    firstConnect.resolve();
    await Promise.all([first, second]);

    expect(installedNodeUrl).toBe("http://localhost:3002");
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SAVED_NODE_URL,
      STORAGE_KEYS.PROTOCOLS,
    ]);
    expect(stored[STORAGE_KEYS.SAVED_NODE_URL]).toBe("http://localhost:3002");
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb.nodeUrl).toBe("http://localhost:3002");
  });

  it("does not let a blocked connect reinstall RGB_LN after a later disconnect", async () => {
    const connectGate = deferred();
    const connectEntered = deferred();
    const disconnectEntered = deferred();
    let installed = false;
    const protocolManager = {
      connect: vi.fn(async () => {
        connectEntered.resolve();
        await connectGate.promise;
        installed = true;
      }),
      disconnect: vi.fn(async (protocol: string) => {
        if (protocol === "RGB_LN") {
          disconnectEntered.resolve();
          installed = false;
        }
      }),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => installed }),
    } as any;

    const connect = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3001", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });
    await connectEntered.promise;

    const disconnect = disconnectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
    });
    const disconnectEnteredBeforeRelease = await Promise.race([
      disconnectEntered.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);
    expect(disconnectEnteredBeforeRelease).toBe(false);

    connectGate.resolve();
    await Promise.all([connect, disconnect]);

    expect(installed).toBe(false);
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SAVED_NODE_URL,
      STORAGE_KEYS.PROTOCOLS,
    ]);
    expect(stored[STORAGE_KEYS.SAVED_NODE_URL]).toBe("");
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb.connected).toBe(false);
  });

  it("runs an enqueued RGB clear only after an overlapping connect settles", async () => {
    const connectGate = deferred();
    const connectEntered = deferred();
    const clearDisconnectEntered = deferred();
    const protocolManager = {
      connect: vi.fn(async () => {
        connectEntered.resolve();
        await connectGate.promise;
      }),
      disconnect: vi.fn(async (protocol: string) => {
        if (protocol === "RGB_LN") clearDisconnectEntered.resolve();
      }),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      setActiveProtocol: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as any;

    const connect = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3001", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });
    await connectEntered.promise;

    const clear = clearRgbConfigWithStorage({ protocolManager });
    const clearEnteredBeforeRelease = await Promise.race([
      clearDisconnectEntered.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);
    expect(clearEnteredBeforeRelease).toBe(false);

    connectGate.resolve();
    await Promise.all([connect, clear]);

    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SAVED_NODE_URL,
      STORAGE_KEYS.SAVED_RGB_TRANSPORT,
      STORAGE_KEYS.PROTOCOLS,
    ]);
    expect(stored[STORAGE_KEYS.SAVED_NODE_URL]).toBe("");
    expect(stored[STORAGE_KEYS.SAVED_RGB_TRANSPORT]).toBeUndefined();
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb.connected).toBe(false);
  });

  it("invalidates dApp authority before switching away from RGB during clear", async () => {
    seedStorage({ [STORAGE_KEYS.ACTIVE_PROTOCOL]: "RGB_LN" });
    const authority = getDappWalletAuthority();
    const protocolManager = {
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: () => "RGB_LN",
      getAdapter: (protocol: string) => ({ isConnected: () => protocol === "SPARK" }),
      setActiveProtocol: vi.fn(async () => {
        expect(authority.aborted).toBe(true);
      }),
    } as unknown as Parameters<typeof clearRgbConfigWithStorage>[0]["protocolManager"];
    await expect(clearRgbConfigWithStorage({ protocolManager })).resolves.toMatchObject({
      activeProtocol: "SPARK",
    });
    expect(protocolManager.setActiveProtocol).toHaveBeenCalledWith("SPARK");
  });

  it("queues an RGB network reconnect behind an overlapping manual connect", async () => {
    const connectGate = deferred();
    const firstConnectEntered = deferred();
    const networkDisconnectEntered = deferred();
    let connectCount = 0;
    const protocolManager = {
      connect: vi.fn(async () => {
        connectCount += 1;
        if (connectCount === 1) {
          firstConnectEntered.resolve();
          await connectGate.promise;
        }
      }),
      disconnect: vi.fn(async (protocol: string) => {
        if (protocol === "RGB_LN") networkDisconnectEntered.resolve();
      }),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => true }),
    } as any;

    const connect = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3001", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });
    await firstConnectEntered.promise;

    const networkUpdate = updateProtocolNetworkWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      network: "testnet",
      walletMnemonic: MNEMONIC,
      getSessionMnemonic: async () => null,
      defaultMakerUrl: "",
      defaultArkadeServerUrl: "https://ark.example",
    });
    const networkEnteredBeforeRelease = await Promise.race([
      networkDisconnectEntered.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);
    expect(networkEnteredBeforeRelease).toBe(false);

    connectGate.resolve();
    await Promise.all([connect, networkUpdate]);

    expect(connectCount).toBe(2);
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb.network).toBe("testnet");
  });

  it("queues a route-triggered lazy RGB reconnect behind an overlapping connect", async () => {
    const connectGate = deferred();
    const firstConnectEntered = deferred();
    const lazyConnectEntered = deferred();
    let connectCount = 0;
    seedStorage({
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3001" },
      },
    });
    const protocolManager = {
      connect: vi.fn(async () => {
        connectCount += 1;
        if (connectCount === 1) {
          firstConnectEntered.resolve();
          await connectGate.promise;
        } else {
          lazyConnectEntered.resolve();
        }
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as any;

    const connect = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3002", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });
    await firstConnectEntered.promise;

    const lazyReconnect = ensureRgbConnected({
      protocolManager,
      walletMnemonic: MNEMONIC,
      getSessionMnemonic: async () => null,
    });
    const lazyEnteredBeforeRelease = await Promise.race([
      lazyConnectEntered.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);
    expect(lazyEnteredBeforeRelease).toBe(false);

    connectGate.resolve();
    await Promise.all([connect, lazyReconnect]);
    expect(connectCount).toBe(2);
  });

  it("queues cold-start RGB restore and re-reads the last committed node config", async () => {
    const connectGate = deferred();
    const firstConnectEntered = deferred();
    const restoreConnectEntered = deferred();
    const connectedNodeUrls: string[] = [];
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3001" },
      },
    });
    const protocolManager = {
      connect: vi.fn(async (_protocol: string, config: Record<string, unknown>) => {
        connectedNodeUrls.push(String(config.nodeUrl));
        if (connectedNodeUrls.length === 1) {
          firstConnectEntered.resolve();
          await connectGate.promise;
        } else {
          restoreConnectEntered.resolve();
        }
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      setActiveProtocol: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as any;

    const manualConnect = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3002", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });
    await firstConnectEntered.promise;

    const coldStart = initializeProtocolsFromStorage({ protocolManager, walletMnemonic: MNEMONIC });
    const restoreEnteredBeforeRelease = await Promise.race([
      restoreConnectEntered.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);
    expect(restoreEnteredBeforeRelease).toBe(false);

    connectGate.resolve();
    await Promise.all([manualConnect, coldStart]);
    expect(connectedNodeUrls).toEqual(["http://localhost:3002", "http://localhost:3002"]);
  });

  it("does not reconnect a cold-start RLN restore after NWC becomes selected", async () => {
    const connectGate = deferred();
    const manualEntered = deferred();
    const connectedProtocols: string[] = [];
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: "rln",
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "http",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]: "encrypted-fixture",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]: "salt-fixture",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3001" },
      },
    });
    const protocolManager = {
      connect: vi.fn(async (protocol: string) => {
        connectedProtocols.push(protocol);
        if (connectedProtocols.length === 1) {
          manualEntered.resolve();
          await connectGate.promise;
        }
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      setActiveProtocol: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as any;

    const manualConnect = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3001", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });
    await manualEntered.promise;

    const coldStart = initializeProtocolsFromStorage({ protocolManager, walletMnemonic: MNEMONIC });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await chrome.storage.local.set({ [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: "nwc" });
    connectGate.resolve();
    await Promise.all([manualConnect, coldStart]);

    expect(connectedProtocols).toEqual(["RGB_LN"]);
  });

  it("does not install stale RGB_L1 after an overlapping switch to RGB_LN", async () => {
    const rlnConnectGate = deferred();
    const rlnConnectEntered = deferred();
    const staleL1ConnectEntered = deferred();
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.RGB_MODE]: "l1",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: false },
        rgbL1: {
          connected: true,
          network: "regtest",
          indexerUrl: "tcp://localhost:50001",
          transportEndpoints: ["rpc://localhost:3000/json-rpc"],
        },
      },
    });
    const protocolManager = {
      connect: vi.fn(async (protocol: string) => {
        if (protocol === "RGB_LN") {
          rlnConnectEntered.resolve();
          await rlnConnectGate.promise;
        } else if (protocol === "RGB_L1") {
          staleL1ConnectEntered.resolve();
        }
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_L1"),
      setActiveProtocol: vi.fn().mockResolvedValue(undefined),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false, refreshBalances: vi.fn() }),
    } as any;

    const switchToRln = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3001", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });
    await rlnConnectEntered.promise;

    const coldStart = initializeProtocolsFromStorage({ protocolManager, walletMnemonic: MNEMONIC });
    const l1EnteredBeforeRelease = await Promise.race([
      staleL1ConnectEntered.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);
    expect(l1EnteredBeforeRelease).toBe(false);

    rlnConnectGate.resolve();
    await Promise.all([switchToRln, coldStart]);
    expect(protocolManager.connect.mock.calls.map(([protocol]: [string]) => protocol)).toEqual([
      "RGB_LN",
    ]);
  });

  it("queues unlock-time RGB reconnect behind an overlapping manual connect", async () => {
    const connectGate = deferred();
    const manualEntered = deferred();
    const unlockEntered = deferred();
    const connectedNodeUrls: string[] = [];
    const protocolManager = {
      connect: vi.fn(async (protocol: string, config: Record<string, unknown>) => {
        if (protocol !== "RGB_LN") return;
        connectedNodeUrls.push(String(config.nodeUrl));
        if (connectedNodeUrls.length === 1) {
          manualEntered.resolve();
          await connectGate.promise;
        } else {
          unlockEntered.resolve();
        }
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      getActiveProtocol: vi.fn().mockReturnValue("RGB_LN"),
      getAdapter: vi.fn().mockReturnValue({ isConnected: () => false }),
    } as any;

    const manualConnect = connectProtocolWithStorage({
      protocolManager,
      protocol: "RGB_LN",
      config: { transport: "http", nodeUrl: "http://localhost:3002", jwt: "" },
      defaultMakerUrl: "",
      getMnemonic: async () => MNEMONIC,
    });
    await manualEntered.promise;

    const unlockReconnect = connectRgbFamilyAfterUnlock({
      protocolManager,
      mnemonic: MNEMONIC,
    });
    const unlockEnteredBeforeRelease = await Promise.race([
      unlockEntered.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);
    expect(unlockEnteredBeforeRelease).toBe(false);

    connectGate.resolve();
    await Promise.all([manualConnect, unlockReconnect]);
    expect(connectedNodeUrls).toEqual(["http://localhost:3002", "http://localhost:3002"]);
  });
});
