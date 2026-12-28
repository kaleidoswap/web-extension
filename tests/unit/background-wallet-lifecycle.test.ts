import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { setWalletMnemonic } from "@/background/session";
import { clearStorage, seedStorage } from "./setup";

const harness = vi.hoisted(() => {
  let resolveSparkConnect!: () => void;
  const sparkConnectGate = new Promise<void>((resolve) => {
    resolveSparkConnect = resolve;
  });
  const connected = new Set<string>();
  let activeProtocol: string | null = null;

  const protocolManager = {
    registerAdapter: vi.fn(),
    getSupportedProtocols: vi.fn(() => ["RGB_LN", "RGB_L1", "SPARK", "ARKADE", "LIQUID"]),
    connect: vi.fn(async (protocol: string, _config?: unknown) => {
      if (protocol === "SPARK") await sparkConnectGate;
      if (protocol === "ARKADE") throw new Error("delayed lifecycle retry");
      connected.add(protocol);
    }),
    disconnect: vi.fn(async (protocol: string) => {
      connected.delete(protocol);
    }),
    disconnectAll: vi.fn(async () => {
      connected.clear();
      activeProtocol = null;
    }),
    getAdapter: vi.fn((protocol: string) => ({
      isConnected: () => connected.has(protocol),
    })),
    getActiveProtocol: vi.fn(() => activeProtocol),
    setActiveProtocol: vi.fn(async (protocol: string) => {
      activeProtocol = protocol;
    }),
  };

  return {
    protocolManager,
    resolveSparkConnect,
    isConnected: (protocol: string) => connected.has(protocol),
    broadcastWalletStateChanged: vi.fn(),
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    scheduleProtocolRetry: vi.fn(),
    startArkadeIncomingFundsListener: vi.fn(),
    startVtxoLifecycleAlarm: vi.fn(),
    stopVtxoLifecycleAlarm: vi.fn(),
    startSparkDepositSweepAlarm: vi.fn(),
    stopSparkDepositSweepAlarm: vi.fn(),
    handleVtxoLifecycleAlarm: vi.fn().mockResolvedValue(undefined),
    handleNip46HealthAlarm: vi.fn().mockResolvedValue(undefined),
    sweepSparkDeposits: vi.fn().mockResolvedValue(0),
    lightningConnect: vi.fn(),
    lightningDisconnect: vi.fn().mockResolvedValue({ configured: false, connected: false }),
    lightningGetStatus: vi.fn(() => ({ configured: false, connected: false })),
    lightningRestore: vi.fn().mockResolvedValue({ configured: false, connected: false }),
    lightningGetBalance: vi.fn(),
    lightningCreateInvoice: vi.fn(),
    lightningPayInvoice: vi.fn(),
    lightningLookupInvoice: vi.fn(),
    lightningLookupPayment: vi.fn(),
    lightningListHistory: vi.fn(),
    lightningLndConnect: vi.fn(),
    lightningLndDisconnect: vi.fn().mockResolvedValue({ configured: false, connected: false }),
    lightningLndGetStatus: vi.fn(
      (): {
        configured: boolean;
        connected: boolean;
        network?: string;
        alias?: string;
        publicKey?: string;
      } => ({ configured: false, connected: false }),
    ),
    lightningLndRestore: vi.fn().mockResolvedValue({ configured: false, connected: false }),
    lightningLndGetBalance: vi.fn(),
    lightningLndCreateInvoice: vi.fn(),
    lightningLndPayInvoice: vi.fn(),
    lightningLndLookupInvoice: vi.fn(),
    lightningLndLookupPayment: vi.fn(),
    lightningLndListHistory: vi.fn(),
    connectRgbFamilyAfterUnlock: vi.fn().mockResolvedValue(undefined),
    connectProtocolWithStorage: vi.fn().mockResolvedValue({ success: true }),
    messageListeners: [] as Array<
      (
        message: unknown,
        sender: chrome.runtime.MessageSender,
        sendResponse: (response: unknown) => void,
      ) => boolean
    >,
    alarmListeners: [] as Array<(alarm: chrome.alarms.Alarm) => Promise<void>>,
  };
});

vi.mock("@/protocols/manager/ProtocolManager", () => ({
  ProtocolManager: class {
    constructor() {
      return harness.protocolManager;
    }
  },
}));

vi.mock("@/protocols/base/LazyProtocolAdapters", () => ({
  LazyRgbAdapter: class {},
  LazyRgbL1Adapter: class {},
  LazySparkAdapter: class {},
  LazyArkadeAdapter: class {},
  LazyBarkAdapter: class {},
  LazyLiquidAdapter: class {},
}));

vi.mock("@/lib/log", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), clear: vi.fn() },
}));

vi.mock("@/lib/kaleidoswap-me", () => ({
  checkName: vi.fn(),
  claimHandle: vi.fn(),
  getStoredHandle: vi.fn(),
  refreshTarget: vi.fn(),
  releaseHandle: vi.fn(),
  lookupHandleByIdentity: vi.fn(),
  syncHandleNostrPubkey: vi.fn().mockResolvedValue({ ok: true, updated: false, stale: false }),
}));

vi.mock("@/lib/assets/price-service", () => ({
  fetchPrices: vi.fn().mockResolvedValue(undefined),
  seedCacheFromStorage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/background/rgb-l1-reset", () => ({
  completeStoreWipe: vi.fn().mockResolvedValue([]),
  isStoreWipePending: vi.fn().mockResolvedValue(false),
  markStoreWipePending: vi.fn().mockResolvedValue(undefined),
  keepUnreadableRgbL1Store: vi.fn().mockResolvedValue(undefined),
  isRgbPersistenceError: vi.fn(() => false),
}));
vi.mock("@/background/vss", () => ({
  RGB_VSS_RETRY_ALARM: "rgbL1VssRetry",
  configureRgbL1VssBackup: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/runtime/storage-migrations", () => ({
  runStorageMigrations: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/runtime/engine-platform", () => ({
  initEnginePlatform: vi.fn(),
}));

vi.mock("@/lib/wallet/crypto", () => ({
  verifyPasswordArgon2: vi.fn().mockResolvedValue(true),
  deriveEncryptionKey: vi.fn(),
  decryptData: vi.fn(),
  computeMnemonicFingerprint: vi.fn().mockResolvedValue("old-wallet-fingerprint"),
}));

vi.mock("@/lib/wallet/credential-store", () => ({
  loadDecryptedJwt: vi.fn().mockResolvedValue(null),
  loadDecryptedNwcUri: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/background/session", () => {
  let mnemonic: string | null = null;
  let nostrSecret: string | null = null;
  let unlocking = false;

  return {
    clearWalletSession: vi.fn(async () => {
      mnemonic = null;
      nostrSecret = null;
    }),
    cacheSession: vi.fn().mockResolvedValue(true),
    getSessionCacheEpoch: vi.fn(() => 0),
    ensureSessionHydrated: vi.fn().mockResolvedValue(undefined),
    getNostrIdentitySecret: vi.fn(() => nostrSecret),
    isNostrIdentityRemovedInSession: vi.fn(() => false),
    setNostrIdentityRemovedInSession: vi.fn(),
    getSessionMnemonic: vi.fn(async () => mnemonic),
    getUnlockBackoffRemainingMs: vi.fn(() => 0),
    hydrateUnlockThrottle: vi.fn().mockResolvedValue(undefined),
    invalidateWalletSessionAuthorization: vi.fn(),
    getWalletMnemonic: vi.fn(() => mnemonic),
    isUnlockingInProgress: vi.fn(() => unlocking),
    recordUnlockFailure: vi.fn(),
    resetUnlockFailures: vi.fn(),
    restoreWalletMnemonicFromSession: vi.fn().mockResolvedValue(null),
    setNostrIdentitySecret: vi.fn((value: string | null) => {
      nostrSecret = value;
    }),
    setUnlockingInProgress: vi.fn((value: boolean) => {
      unlocking = value;
    }),
    setWalletMnemonic: vi.fn((value: string | null) => {
      mnemonic = value;
    }),
  };
});

vi.mock("@/background/wallet-state", () => ({
  buildWalletStatePayload: vi.fn(
    ({
      walletMnemonic,
      unlocking,
      rgbConfigured,
      rgbL1Configured,
    }: {
      walletMnemonic: string | null;
      unlocking?: boolean;
      rgbConfigured: boolean;
      rgbL1Configured: boolean;
    }) => ({
      walletStatus: unlocking ? "unlocking" : walletMnemonic ? "connected" : "locked",
      protocols: {
        spark: harness.isConnected("SPARK") ? "connected" : "unconfigured",
        arkade: harness.isConnected("ARKADE") ? "connected" : "unconfigured",
        rgb: "unconfigured",
        rgbL1: "unconfigured",
        liquid: "unconfigured",
      },
      rgbConfigured,
      rgbL1Configured,
      liquidConfigured: false,
      activeProtocol: harness.protocolManager.getActiveProtocol(),
    }),
  ),
  broadcastWalletStateChanged: harness.broadcastWalletStateChanged,
}));

vi.mock("@/background/protocol-storage", () => ({
  clearRgbConfigWithStorage: vi.fn(),
  connectProtocolWithStorage: harness.connectProtocolWithStorage,
  disconnectProtocolWithStorage: vi.fn(),
  saveActiveProtocol: harness.saveActiveProtocol,
  updateArkadeLifecycleSettingsWithStorage: vi.fn(),
  updateArkadeWalletModeWithStorage: vi.fn(),
  updateProtocolNetworkWithStorage: vi.fn(),
}));

vi.mock("@/background/liquid-unlock", () => ({
  connectLiquidAfterUnlock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/runtime/host-permissions", () => ({
  hasOriginPermission: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/background/accounts", () => ({
  connectRgbFamilyAfterUnlock: harness.connectRgbFamilyAfterUnlock,
  ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  ensureArkadeConnected: vi.fn().mockResolvedValue(undefined),
  initializeProtocolsFromStorage: vi.fn().mockResolvedValue(undefined),
  isWalletLocked: vi.fn().mockResolvedValue(false),
  scheduleProtocolRetry: harness.scheduleProtocolRetry,
  startArkadeIncomingFundsListener: harness.startArkadeIncomingFundsListener,
  trackConnectInFlight: vi.fn((_protocol: string, promise: Promise<void>) => promise),
}));

vi.mock("@/background/messages", () => ({
  createBackgroundMessageHandlers: vi.fn(() => ({
    handleWebAppRequest: vi.fn(),
    handleConfirmationResponse: vi.fn(),
  })),
  getWebAppSenderContext: vi.fn(),
  showUserConfirmation: vi.fn(),
  showUserConfirmationDetailed: vi.fn(),
  setConfirmationSlowPathCompleter: vi.fn(),
}));

vi.mock("@/protocols/nostr/identity-store", () => ({
  loadImportedNostrIdentitySecret: vi.fn().mockResolvedValue(null),
  isNostrIdentityRemoved: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/protocols/nostr/nwc", () => ({
  hasLiveNwcSubscriptions: vi.fn(() => false),
  nwcConnect: vi.fn(),
  nwcCloseAll: vi.fn().mockResolvedValue(undefined),
  nwcDisconnect: vi.fn().mockResolvedValue(undefined),
  nwcGetConnections: vi.fn().mockResolvedValue([]),
  nwcUpdateConnection: vi.fn(),
  nwcRestoreConnections: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/protocols/nostr/dapp-activity", () => ({
  getNostrDappActivity: vi.fn(),
}));

vi.mock("@/protocols/nostr/nip46", () => ({
  nip46Generate: vi.fn(),
  nip46Close: vi.fn().mockResolvedValue(undefined),
  nip46Suspend: vi.fn().mockResolvedValue(undefined),
  nip46RevokeClient: vi.fn().mockResolvedValue({ success: true }),
  nip46Disconnect: vi.fn().mockResolvedValue(undefined),
  nip46DisconnectIfSignerChanged: vi.fn().mockResolvedValue(undefined),
  nip46GetSession: vi.fn(),
  nip46Restore: vi.fn().mockResolvedValue(undefined),
  nip46CompletePendingRequest: vi.fn(),
  handleNip46HealthAlarm: harness.handleNip46HealthAlarm,
  NIP46_HEALTH_ALARM: "nip46Health",
}));

vi.mock("@/background/assets", () => ({
  UNHANDLED_ASSET_MESSAGE: Symbol("unhandled-asset"),
  handleAssetMessage: vi.fn(async () => {
    const { UNHANDLED_ASSET_MESSAGE } = await import("@/background/assets");
    return UNHANDLED_ASSET_MESSAGE;
  }),
}));

vi.mock("@/background/routes", () => ({
  UNHANDLED_ROUTE_MESSAGE: Symbol("unhandled-route"),
  handleRouteMessage: vi.fn(async () => {
    const { UNHANDLED_ROUTE_MESSAGE } = await import("@/background/routes");
    return UNHANDLED_ROUTE_MESSAGE;
  }),
}));

vi.mock("@/background/arkade-vtxo-lifecycle", () => ({
  handleVtxoLifecycleAlarm: harness.handleVtxoLifecycleAlarm,
  startVtxoLifecycleAlarm: harness.startVtxoLifecycleAlarm,
  stopVtxoLifecycleAlarm: harness.stopVtxoLifecycleAlarm,
}));

vi.mock("@/background/maker-v2-settle", () => ({
  MAKER_V2_WATCH_ALARM: "makerV2Watch",
  ensureMakerV2WatchAlarm: vi.fn().mockResolvedValue(undefined),
  handleMakerV2WatchAlarm: vi.fn().mockResolvedValue(undefined),
  makerV2SettleDeps: vi.fn(() => ({})),
}));

vi.mock("@/background/spark-deposit-sweep", () => ({
  SPARK_DEPOSIT_SWEEP_ALARM: "sparkDepositSweep",
  startSparkDepositSweepAlarm: harness.startSparkDepositSweepAlarm,
  stopSparkDepositSweepAlarm: harness.stopSparkDepositSweepAlarm,
  sweepSparkDeposits: harness.sweepSparkDeposits,
}));

vi.mock("@/lib/crash-reporter", () => ({
  buildCrashReport: vi.fn(),
  isCrashReportingEnabledSync: vi.fn(() => false),
  watchCrashReportingPref: vi.fn(() => () => {}),
  sendReport: vi.fn(),
}));

vi.mock("@/background/lightning-nwc", () => ({
  LightningNwcError: class extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  lightningNwcService: {
    connect: harness.lightningConnect,
    disconnect: harness.lightningDisconnect,
    getStatus: harness.lightningGetStatus,
    restore: harness.lightningRestore,
    getBalance: harness.lightningGetBalance,
    createInvoice: harness.lightningCreateInvoice,
    payInvoice: harness.lightningPayInvoice,
    lookupInvoice: harness.lightningLookupInvoice,
    lookupPayment: harness.lightningLookupPayment,
    listHistory: harness.lightningListHistory,
  },
}));

vi.mock("@/background/lightning-lnd", () => ({
  LightningLndError: class extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  lightningLndService: {
    connect: harness.lightningLndConnect,
    disconnect: harness.lightningLndDisconnect,
    getStatus: harness.lightningLndGetStatus,
    restore: harness.lightningLndRestore,
    getBalance: harness.lightningLndGetBalance,
    createInvoice: harness.lightningLndCreateInvoice,
    payInvoice: harness.lightningLndPayInvoice,
    lookupInvoice: harness.lightningLndLookupInvoice,
    lookupPayment: harness.lightningLndLookupPayment,
    listHistory: harness.lightningLndListHistory,
  },
}));

const sender = {
  id: "test-extension-id",
  url: "chrome-extension://test-extension-id/index.html",
  origin: "chrome-extension://test-extension-id",
} as chrome.runtime.MessageSender;

function dispatch(message: unknown): Promise<unknown> {
  const listener = harness.messageListeners[0];
  if (!listener) throw new Error("background message listener was not registered");
  return new Promise((resolve) => {
    expect(listener(message, sender, resolve)).toBe(true);
  });
}

async function dispatchAlarm(name: string): Promise<void> {
  const listener = harness.alarmListeners[0];
  if (!listener) throw new Error("background alarm listener was not registered");
  await listener({ name } as chrome.alarms.Alarm);
}

describe("background wallet lifecycle ownership", () => {
  let intervalSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    clearStorage();
    seedStorage({
      [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: "old-wallet-fingerprint",
      [STORAGE_KEYS.RGB_MODE]: "rln",
    });

    intervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(1 as never);
    Object.assign(globalThis, {
      self: { addEventListener: vi.fn() },
    });

    const chromeMock = globalThis.chrome as typeof chrome;
    Object.assign(chromeMock.runtime, {
      id: "test-extension-id",
      getURL: vi.fn((path: string) => `chrome-extension://test-extension-id/${path}`),
      onStartup: { addListener: vi.fn() },
      onInstalled: { addListener: vi.fn() },
      onMessage: {
        addListener: vi.fn((listener) => {
          harness.messageListeners.push(listener);
        }),
      },
      sendMessage: vi.fn().mockResolvedValue(undefined),
    });
    Object.assign(chromeMock, {
      alarms: {
        create: vi.fn(),
        clear: vi.fn(),
        onAlarm: {
          addListener: vi.fn((listener) => {
            harness.alarmListeners.push(listener);
          }),
        },
      },
      notifications: { create: vi.fn() },
      action: {
        onClicked: { addListener: vi.fn() },
        setPopup: vi.fn(),
      },
      tabs: { onUpdated: { addListener: vi.fn() } },
    });

    await import("@/background-protocol");
  });

  afterAll(() => {
    intervalSpy.mockRestore();
  });

  it("routes only trusted, schema-validated Lightning actions with sanitized responses", async () => {
    const uri = `nostr+walletconnect://${"11".repeat(32)}?relay=${encodeURIComponent("wss://relay.example")}&secret=${"22".repeat(32)}`;
    const serviceStatus = {
      configured: true,
      connected: true,
      network: "regtest",
      capabilities: ["payInvoice"],
    };
    harness.lightningConnect.mockResolvedValueOnce(serviceStatus);
    harness.lightningGetStatus.mockReturnValue(serviceStatus);
    seedStorage({
      [STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]: "encrypted-fixture",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]: "salt-fixture",
    });
    setWalletMnemonic("old wallet mnemonic");

    const connected = await dispatch({
      action: "LIGHTNING_NWC_CONNECT",
      data: { connectionUri: uri, ignored: "strip-me" },
    });
    expect(harness.lightningConnect).toHaveBeenCalledWith({
      connectionUri: uri,
      mnemonic: "old wallet mnemonic",
    });
    expect(connected).toEqual({
      capabilities: ["payInvoice"],
      configured: true,
      connected: true,
      lndConfigured: false,
      network: "regtest",
      nwcConfigured: true,
      rlnConfigured: false,
      selectedConnected: true,
      selectedNode: "nwc",
      selectionIssue: null,
    });
    expect(JSON.stringify(connected)).not.toContain("relay.example");
    expect(JSON.stringify(connected)).not.toContain("secret=");

    await dispatch({ action: "LIGHTNING_NWC_DISCONNECT", data: {} });
    expect(harness.lightningDisconnect).toHaveBeenCalledWith({ forget: true });

    const listener = harness.messageListeners[0];
    const rejected = await new Promise<unknown>((resolve) => {
      expect(
        listener(
          { action: "LIGHTNING_NWC_STATUS", data: {} },
          {
            id: "untrusted-extension",
            url: "https://example.com/",
            origin: "https://example.com",
          } as chrome.runtime.MessageSender,
          resolve,
        ),
      ).toBe(false);
    });
    expect(rejected).toEqual({
      error: "LIGHTNING_NWC_STATUS is extension-internal only",
    });
    setWalletMnemonic(null);
  });

  it("routes validated Lightning operations to the background-owned service", async () => {
    const paymentHash = "ab".repeat(32);
    seedStorage({
      [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: "nwc",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]: "encrypted-fixture",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]: "salt-fixture",
    });
    harness.lightningGetStatus.mockReturnValue({ configured: true, connected: true });
    harness.lightningGetBalance.mockResolvedValueOnce({
      balanceMsat: "1234000",
      balanceSats: "1234",
    });
    harness.lightningCreateInvoice.mockResolvedValueOnce({
      bolt11: "lnbcrt1created",
      paymentHash,
      amountMsat: "21000",
      amountSats: "21",
      status: "unpaid",
      createdAtUnixSeconds: 1,
      expiresAtUnixSeconds: 2,
    });
    harness.lightningPayInvoice.mockResolvedValueOnce({
      paymentHash,
      amountMsat: "21000",
      amountSats: "21",
      status: "succeeded",
      preimage: "should-never-cross-the-background-boundary",
      rawProviderBody: "provider-secret",
    });
    harness.lightningLookupInvoice.mockResolvedValueOnce({ paymentHash, status: "paid" });
    harness.lightningLookupPayment.mockResolvedValueOnce({ paymentHash, status: "succeeded" });
    harness.lightningListHistory.mockResolvedValueOnce({
      supported: true,
      complete: true,
      items: [
        { direction: "outgoing", paymentHash, status: "succeeded", preimage: "ef".repeat(32) },
        { direction: "outgoing", paymentHash, status: "succeeded", preimage: "not-hex" },
      ],
    });

    await expect(
      dispatch({ action: "LIGHTNING_NWC_GET_BALANCE", data: { ignored: true } }),
    ).resolves.toEqual({ balanceMsat: "1234000", balanceSats: "1234" });
    await dispatch({
      action: "LIGHTNING_NWC_CREATE_INVOICE",
      data: {
        amountSats: 21,
        description: "deposit",
        expirySeconds: 600,
        requestId: "invoice-1",
        ignored: true,
      },
    });
    const paid = await dispatch({
      action: "LIGHTNING_NWC_PAY_INVOICE",
      data: {
        bolt11: "lnbcrt1fixture",
        amountSats: 21,
        requestId: "payment-1",
        ignored: true,
      },
    });
    await dispatch({
      action: "LIGHTNING_NWC_LOOKUP_INVOICE",
      data: { paymentHash },
    });
    await dispatch({
      action: "LIGHTNING_NWC_LOOKUP_PAYMENT",
      data: { paymentHash },
    });
    const history = await dispatch({
      action: "LIGHTNING_NWC_LIST_HISTORY",
      data: { limit: 20, offset: 0 },
    });

    expect(harness.lightningCreateInvoice).toHaveBeenCalledWith({
      amountSats: 21,
      description: "deposit",
      expirySeconds: 600,
      requestId: "invoice-1",
    });
    expect(harness.lightningPayInvoice).toHaveBeenCalledWith({
      bolt11: "lnbcrt1fixture",
      amountSats: 21,
      requestId: "payment-1",
    });
    expect(harness.lightningLookupInvoice).toHaveBeenCalledWith({ paymentHash });
    expect(harness.lightningLookupPayment).toHaveBeenCalledWith({ paymentHash });
    expect(harness.lightningListHistory).toHaveBeenCalledWith({ limit: 20, offset: 0 });
    expect(paid).toEqual({
      paymentHash,
      amountMsat: "21000",
      amountSats: "21",
      status: "succeeded",
    });
    expect(JSON.stringify(paid)).not.toContain("preimage");
    expect(JSON.stringify(paid)).not.toContain("provider-secret");
    expect(history).toEqual({
      supported: true,
      complete: true,
      items: [
        { direction: "outgoing", paymentHash, status: "succeeded", preimage: "ef".repeat(32) },
        { direction: "outgoing", paymentHash, status: "succeeded" },
      ],
    });
  });

  it("routes direct LND setup and selected Lightning operations through the background-owned LND service", async () => {
    const paymentHash = "cd".repeat(32);
    setWalletMnemonic("old wallet mnemonic");
    seedStorage({
      [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: "none",
    });
    await chrome.storage.local.remove([
      STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED,
      STORAGE_KEYS.LIGHTNING_NWC_URI_SALT,
    ]);
    harness.lightningGetBalance.mockClear();
    harness.lightningCreateInvoice.mockClear();
    harness.lightningPayInvoice.mockClear();
    harness.lightningLookupInvoice.mockClear();
    harness.lightningLookupPayment.mockClear();
    harness.lightningListHistory.mockClear();
    harness.lightningLndConnect.mockImplementationOnce(async () => {
      await chrome.storage.local.set({
        [STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_ENCRYPTED]: "encrypted-lnd-fixture",
        [STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_SALT]: "salt-lnd-fixture",
      });
      return {
        configured: true,
        connected: true,
        network: "regtest",
        alias: "regtest-lnd",
        publicKey: "02".repeat(33),
      };
    });
    harness.lightningLndGetStatus.mockReturnValue({
      configured: true,
      connected: true,
      network: "regtest",
      alias: "regtest-lnd",
      publicKey: "02".repeat(33),
    });
    harness.lightningLndGetBalance.mockResolvedValueOnce({
      balanceMsat: "42000",
      balanceSats: "42",
    });
    harness.lightningLndCreateInvoice.mockResolvedValueOnce({
      bolt11: "lnbcrt1created-lnd",
      paymentHash,
      amountMsat: "21000",
      amountSats: "21",
      status: "unpaid",
      createdAtUnixSeconds: 1,
      expiresAtUnixSeconds: 2,
    });
    harness.lightningLndPayInvoice.mockResolvedValueOnce({
      paymentHash,
      amountMsat: "21000",
      amountSats: "21",
      status: "succeeded",
      preimage: "should-never-cross-the-background-boundary",
    });
    harness.lightningLndLookupInvoice.mockResolvedValueOnce({ paymentHash, status: "paid" });
    harness.lightningLndLookupPayment.mockResolvedValueOnce({ paymentHash, status: "succeeded" });
    harness.lightningLndListHistory.mockResolvedValueOnce({ supported: true, items: [] });

    const connected = await dispatch({
      action: "LIGHTNING_LND_CONNECT",
      data: {
        baseUrl: "https://lnd.example:8080",
        macaroon: "aa".repeat(32),
      },
    });

    expect(harness.lightningLndConnect).toHaveBeenCalledWith({
      baseUrl: "https://lnd.example:8080",
      macaroon: "aa".repeat(32),
      mnemonic: "old wallet mnemonic",
    });
    expect(connected).toEqual({
      alias: "regtest-lnd",
      configured: true,
      connected: true,
      lndConfigured: true,
      network: "regtest",
      nwcConfigured: false,
      publicKey: "02".repeat(33),
      rlnConfigured: false,
      selectedConnected: true,
      selectedNode: "lnd",
      selectionIssue: null,
    });

    await expect(dispatch({ action: "LIGHTNING_NWC_GET_BALANCE", data: {} })).resolves.toEqual({
      balanceMsat: "42000",
      balanceSats: "42",
    });
    await dispatch({
      action: "LIGHTNING_NWC_CREATE_INVOICE",
      data: {
        amountSats: 21,
        description: "deposit",
        expirySeconds: 600,
        requestId: "invoice-lnd-1",
      },
    });
    const paid = await dispatch({
      action: "LIGHTNING_NWC_PAY_INVOICE",
      data: {
        bolt11: "lnbcrt1fixture",
        amountSats: 21,
        requestId: "payment-lnd-1",
      },
    });
    await dispatch({
      action: "LIGHTNING_NWC_LOOKUP_INVOICE",
      data: { paymentHash },
    });
    await dispatch({
      action: "LIGHTNING_NWC_LOOKUP_PAYMENT",
      data: { paymentHash },
    });
    await dispatch({
      action: "LIGHTNING_NWC_LIST_HISTORY",
      data: { limit: 20, offset: 0 },
    });

    expect(harness.lightningLndGetBalance).toHaveBeenCalledOnce();
    expect(harness.lightningLndCreateInvoice).toHaveBeenCalledWith({
      amountSats: 21,
      description: "deposit",
      expirySeconds: 600,
      requestId: "invoice-lnd-1",
    });
    expect(harness.lightningLndPayInvoice).toHaveBeenCalledWith({
      bolt11: "lnbcrt1fixture",
      amountSats: 21,
      requestId: "payment-lnd-1",
    });
    expect(harness.lightningLndLookupInvoice).toHaveBeenCalledWith({ paymentHash });
    expect(harness.lightningLndLookupPayment).toHaveBeenCalledWith({ paymentHash });
    expect(harness.lightningLndListHistory).toHaveBeenCalledWith({ limit: 20, offset: 0 });
    expect(harness.lightningGetBalance).not.toHaveBeenCalled();
    expect(paid).toEqual({
      paymentHash,
      amountMsat: "21000",
      amountSats: "21",
      status: "succeeded",
    });
  });

  it("switches saved RLN bookkeeping away from the live node-less RGB backing", async () => {
    setWalletMnemonic("old wallet mnemonic");
    await dispatch({
      action: "CONNECT_PROTOCOL",
      data: { protocol: "RGB_L1", config: { protocol: "RGB_L1" } },
    });
    await harness.protocolManager.connect("RGB_LN", {});
    seedStorage({
      [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: "nwc",
      [STORAGE_KEYS.RGB_MODE]: "l1",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]: "encrypted-fixture",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]: "salt-fixture",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3001" },
        rgbL1: { connected: true, network: "regtest" },
      },
    });

    await dispatch({ action: "LIGHTNING_NWC_SELECT_NODE", data: { node: "rln" } });

    const stored = await chrome.storage.local.get([STORAGE_KEYS.RGB_MODE, STORAGE_KEYS.PROTOCOLS]);
    expect(stored[STORAGE_KEYS.RGB_MODE]).toBe("rln");
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgbL1.connected).toBe(false);
    expect(harness.broadcastWalletStateChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ rgbL1Configured: false }),
    );
  });

  it("activates node-less RGB bookkeeping when switching from RLN to NWC", async () => {
    setWalletMnemonic("old wallet mnemonic");
    await harness.protocolManager.connect("RGB_LN", {});
    harness.connectRgbFamilyAfterUnlock.mockClear();
    harness.lightningRestore.mockResolvedValueOnce({ configured: true, connected: true });
    harness.lightningGetStatus.mockReturnValue({ configured: true, connected: true });
    seedStorage({
      [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: "rln",
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]: "encrypted-fixture",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]: "salt-fixture",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3001" },
        rgbL1: { connected: false, network: "regtest" },
      },
    });

    await dispatch({ action: "LIGHTNING_NWC_SELECT_NODE", data: { node: "nwc" } });

    const stored = await chrome.storage.local.get([STORAGE_KEYS.RGB_MODE, STORAGE_KEYS.PROTOCOLS]);
    expect(stored[STORAGE_KEYS.RGB_MODE]).toBe("l1");
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb.connected).toBe(false);
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgbL1.connected).toBe(true);
    expect(harness.connectRgbFamilyAfterUnlock).toHaveBeenCalledWith({
      protocolManager: harness.protocolManager,
      mnemonic: "old wallet mnemonic",
    });
    expect(harness.broadcastWalletStateChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ rgbL1Configured: true }),
    );
  });

  it("broadcasts node-less RGB state after connecting NWC replaces RLN", async () => {
    setWalletMnemonic("old wallet mnemonic");
    await harness.protocolManager.connect("RGB_LN", {});
    harness.lightningConnect.mockResolvedValueOnce({ configured: true, connected: true });
    harness.lightningGetStatus.mockReturnValue({ configured: true, connected: true });
    harness.broadcastWalletStateChanged.mockClear();
    seedStorage({
      [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: "rln",
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]: "encrypted-fixture",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]: "salt-fixture",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3001" },
        rgbL1: { connected: false, network: "regtest" },
      },
    });

    await dispatch({
      action: "LIGHTNING_NWC_CONNECT",
      data: {
        connectionUri: "nostr+walletconnect://credential",
        switchExternalNode: true,
      },
    });

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb.connected).toBe(false);
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgbL1.connected).toBe(true);
    expect(harness.broadcastWalletStateChanged).toHaveBeenCalledOnce();
    expect(harness.broadcastWalletStateChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ rgbL1Configured: true }),
    );
  });

  it("stages a dormant saved RLN config before reconnecting it", async () => {
    setWalletMnemonic("old wallet mnemonic");
    await harness.protocolManager.disconnect("RGB_LN");
    harness.connectRgbFamilyAfterUnlock.mockImplementationOnce(async () => {
      const staged = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
      expect(staged[STORAGE_KEYS.PROTOCOLS].rgb.connected).toBe(true);
      await harness.protocolManager.connect("RGB_LN", {});
    });
    seedStorage({
      [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: "nwc",
      [STORAGE_KEYS.RGB_MODE]: "l1",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]: "encrypted-fixture",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]: "salt-fixture",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: false, transport: "http", nodeUrl: "http://localhost:3001" },
        rgbL1: { connected: true, network: "regtest" },
      },
    });

    await expect(
      dispatch({ action: "LIGHTNING_NWC_SELECT_NODE", data: { node: "rln" } }),
    ).resolves.toMatchObject({ selectedNode: "rln" });

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgb.connected).toBe(true);
    expect(stored[STORAGE_KEYS.PROTOCOLS].rgbL1.connected).toBe(false);
  });

  it("rechecks switch confirmation inside the external-node queue", async () => {
    setWalletMnemonic("old wallet mnemonic");
    await harness.protocolManager.disconnect("RGB_LN");
    const entered = vi.fn();
    let release!: () => void;
    harness.connectRgbFamilyAfterUnlock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          entered();
          release = () => {
            void harness.protocolManager.connect("RGB_LN", {}).then(() => resolve());
          };
        }),
    );
    harness.lightningConnect.mockClear();
    seedStorage({
      [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: "none",
      [STORAGE_KEYS.RGB_MODE]: "l1",
      [STORAGE_KEYS.SAVED_NODE_URL]: "http://localhost:3001",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED]: "encrypted-fixture",
      [STORAGE_KEYS.LIGHTNING_NWC_URI_SALT]: "salt-fixture",
      [STORAGE_KEYS.PROTOCOLS]: {
        rgb: { connected: true, transport: "http", nodeUrl: "http://localhost:3001" },
        rgbL1: { connected: true, network: "regtest" },
      },
    });

    const selectRln = dispatch({
      action: "LIGHTNING_NWC_SELECT_NODE",
      data: { node: "rln" },
    });
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    const unconfirmedNwcConnect = dispatch({
      action: "LIGHTNING_NWC_CONNECT",
      data: { connectionUri: "nostr+walletconnect://credential" },
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release();
    await selectRln;

    await expect(unconfirmedNwcConnect).resolves.toMatchObject({
      error: expect.stringContaining("Confirm switching"),
    });
    expect(harness.lightningConnect).not.toHaveBeenCalled();
  });

  it("passes a lifecycle check to cacheSession that a concurrent lock invalidates", async () => {
    const { cacheSession } = await import("@/background/session");
    let staleAfterLock: boolean | undefined;
    vi.mocked(cacheSession).mockImplementationOnce(async (_secrets, isCurrent) => {
      await dispatch({ action: "WALLET_LOCK" });
      staleAfterLock = isCurrent ? !isCurrent() : undefined;
      return false;
    });
    harness.connectRgbFamilyAfterUnlock.mockClear();

    expect(
      await dispatch({
        action: "WALLET_UNLOCK_SESSION",
        data: { mnemonic: "old wallet mnemonic" },
      }),
    ).toEqual({ success: false, error: "Wallet lifecycle was invalidated" });
    expect(staleAfterLock).toBe(true);
    expect(harness.connectRgbFamilyAfterUnlock).not.toHaveBeenCalled();
  });

  it("checks one password at a time when a second unlock arrives during the first", async () => {
    const { verifyPasswordArgon2 } = await import("@/lib/wallet/crypto");
    const { hydrateUnlockThrottle, recordUnlockFailure } = await import("@/background/session");
    seedStorage({
      [STORAGE_KEYS.PASSWORD_HASH]: "hash",
      [STORAGE_KEYS.PASSWORD_SALT]: "salt",
    });
    vi.mocked(verifyPasswordArgon2).mockClear().mockResolvedValueOnce(false);
    vi.mocked(recordUnlockFailure).mockClear();
    let finishReload!: () => void;
    vi.mocked(hydrateUnlockThrottle)
      .mockClear()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishReload = resolve;
          }),
      );

    const first = dispatch({ action: "WALLET_UNLOCK", data: { password: "guess one" } });
    await vi.waitFor(() => expect(hydrateUnlockThrottle).toHaveBeenCalledTimes(1));
    expect(await dispatch({ action: "WALLET_UNLOCK", data: { password: "guess two" } })).toEqual({
      success: false,
      error: "Unlock already in progress",
    });
    finishReload();

    expect(await first).toEqual({ success: false, error: "Incorrect password" });
    expect(verifyPasswordArgon2).toHaveBeenCalledTimes(1);
    expect(recordUnlockFailure).toHaveBeenCalledTimes(1);
  });

  it("keeps one password check at a time after a lock cleared the unlock flag", async () => {
    const { verifyPasswordArgon2 } = await import("@/lib/wallet/crypto");
    const { setUnlockingInProgress } = await import("@/background/session");
    seedStorage({
      [STORAGE_KEYS.PASSWORD_HASH]: "hash",
      [STORAGE_KEYS.PASSWORD_SALT]: "salt",
    });
    let finishCheck!: (valid: boolean) => void;
    vi.mocked(verifyPasswordArgon2)
      .mockClear()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishCheck = resolve;
          }),
      );

    const first = dispatch({ action: "WALLET_UNLOCK", data: { password: "guess one" } });
    await vi.waitFor(() => expect(verifyPasswordArgon2).toHaveBeenCalledTimes(1));
    // What the teardown of a lock does to the flag.
    setUnlockingInProgress(false);
    expect(await dispatch({ action: "WALLET_UNLOCK", data: { password: "guess two" } })).toEqual({
      success: false,
      error: "Unlock already in progress",
    });
    finishCheck(false);

    expect(await first).toEqual({ success: false, error: "Incorrect password" });
    expect(verifyPasswordArgon2).toHaveBeenCalledTimes(1);
  });

  it("does not let REFRESH_NOSTR_IDENTITY re-cache a session after a lock", async () => {
    const { cacheSession } = await import("@/background/session");
    const { loadImportedNostrIdentitySecret } = await import("@/protocols/nostr/identity-store");
    setWalletMnemonic("old wallet mnemonic");
    vi.mocked(cacheSession).mockClear();
    vi.mocked(loadImportedNostrIdentitySecret).mockImplementationOnce(async () => {
      await dispatch({ action: "WALLET_LOCK" });
      return "nsec-imported";
    });

    expect(await dispatch({ action: "REFRESH_NOSTR_IDENTITY" })).toEqual({
      success: false,
      error: "Wallet lifecycle was invalidated",
    });
    expect(cacheSession).not.toHaveBeenCalled();
  });

  it("REFRESH_NOSTR_IDENTITY after a removal stops NIP-46 and flags the NIP-05 handle", async () => {
    const { cacheSession, setNostrIdentityRemovedInSession } = await import("@/background/session");
    const identity = await import("@/protocols/nostr/identity-store");
    const nip46 = await import("@/protocols/nostr/nip46");
    const handle = await import("@/lib/kaleidoswap-me");
    setWalletMnemonic("old wallet mnemonic");
    vi.mocked(cacheSession).mockClear();
    vi.mocked(nip46.nip46Disconnect).mockClear();
    vi.mocked(handle.syncHandleNostrPubkey).mockClear();
    vi.mocked(identity.isNostrIdentityRemoved).mockResolvedValueOnce(true);

    expect(await dispatch({ action: "REFRESH_NOSTR_IDENTITY" })).toEqual({ success: true });
    expect(setNostrIdentityRemovedInSession).toHaveBeenLastCalledWith(true);
    expect(cacheSession).toHaveBeenCalledWith(
      expect.objectContaining({ nostrIdentityRemoved: true }),
      expect.any(Function),
    );
    expect(nip46.nip46Disconnect).toHaveBeenCalledOnce();
    expect(handle.syncHandleNostrPubkey).toHaveBeenCalledWith(null);
    vi.mocked(nip46.nip46Disconnect).mockClear();
  });

  it("REFRESH_NOSTR_IDENTITY keeps unbound site consent with the previous key", async () => {
    const identity = await import("@/protocols/nostr/identity-store");
    const store = await import("@/background/permission-store");
    const nostr = await import("@/protocols/nostr/nostr");
    const mnemonic =
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const imported = nostr.importNostrPrivateKey("11".repeat(32))!;
    const origin = "https://social.example";
    setWalletMnemonic(mnemonic);
    await store.approveWebAppOrigin(origin, ["nostr"]);
    await store.setNostrConsentPreset(origin, "all");
    vi.mocked(identity.loadImportedNostrIdentitySecret).mockResolvedValueOnce(imported.nsec);

    expect(await dispatch({ action: "REFRESH_NOSTR_IDENTITY" })).toEqual({ success: true });
    expect((await store.getOriginPermission(origin))?.nostrConsentPubkey).toBe(
      nostr.deriveNostrKeysFromMnemonic(mnemonic).publicKey,
    );
    expect(
      await store.getNostrConsentDecision(
        origin,
        { type: "sign", kind: 1 },
        undefined,
        undefined,
        imported.publicKey,
      ),
    ).toBe("ask");
    (await import("@/background/session")).setNostrIdentitySecret(null);
  });

  it("keeps NWC and NIP-46 across lock and reopens them on unlock", async () => {
    const nwc = await import("@/protocols/nostr/nwc");
    const nip46 = await import("@/protocols/nostr/nip46");

    await dispatch({ action: "WALLET_LOCK" });
    expect(nwc.nwcCloseAll).toHaveBeenCalled();
    expect(nwc.nwcDisconnect).not.toHaveBeenCalled();
    expect(nip46.nip46Disconnect).not.toHaveBeenCalled();
    expect(nip46.nip46Suspend).toHaveBeenCalled();

    vi.mocked(nwc.nwcRestoreConnections).mockClear();
    vi.mocked(nip46.nip46Restore).mockClear();
    expect(
      await dispatch({
        action: "WALLET_UNLOCK_SESSION",
        data: { mnemonic: "old wallet mnemonic" },
      }),
    ).toMatchObject({ success: true });
    expect(nwc.nwcRestoreConnections).toHaveBeenCalledTimes(1);
    expect(nip46.nip46Restore).toHaveBeenCalledTimes(1);
    await dispatch({ action: "WALLET_LOCK" });
  });

  it("does not let a lock that is still ending announce itself over a newer unlock", async () => {
    let finishDisconnect!: () => void;
    harness.protocolManager.disconnectAll.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDisconnect = resolve;
        }),
    );
    harness.protocolManager.disconnectAll.mockClear();
    const lock = dispatch({ action: "WALLET_LOCK" });
    await vi.waitFor(() => expect(harness.protocolManager.disconnectAll).toHaveBeenCalled());

    harness.broadcastWalletStateChanged.mockClear();
    const unlock = dispatch({
      action: "WALLET_UNLOCK_SESSION",
      data: { mnemonic: "old wallet mnemonic" },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    finishDisconnect();

    await lock;
    expect(await unlock).toMatchObject({ success: true });
    const statuses = harness.broadcastWalletStateChanged.mock.calls.map(
      ([state]) => (state as { walletStatus: string }).walletStatus,
    );
    expect(statuses[0]).toBe("locked");
    expect(statuses.slice(1)).not.toContain("locked");
    await dispatch({ action: "WALLET_LOCK" });
  });

  it("enforces an expired auto-lock deadline in the background", async () => {
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.LOCK_TIMEOUT]: 1,
      [STORAGE_KEYS.LAST_ACTIVITY_TIME]: Date.now(),
    });
    expect(
      await dispatch({
        action: "WALLET_UNLOCK_SESSION",
        data: { mnemonic: "old wallet mnemonic" },
      }),
    ).toMatchObject({ success: true });

    seedStorage({ [STORAGE_KEYS.LAST_ACTIVITY_TIME]: Date.now() - 10_000 });
    harness.protocolManager.disconnectAll.mockClear();
    await dispatchAlarm("walletAutoLock");

    expect(harness.protocolManager.disconnectAll).toHaveBeenCalled();
    expect(await dispatch({ action: "GET_WALLET_STATE" })).toMatchObject({
      walletStatus: "locked",
    });
  });

  it("responds before an invalidated progressive unlock settles, then tears it down", async () => {
    const unlockResult = await dispatch({
      action: "WALLET_UNLOCK_SESSION",
      data: { mnemonic: "old wallet mnemonic" },
    });
    expect(unlockResult).toMatchObject({ success: true });

    harness.broadcastWalletStateChanged.mockClear();
    harness.startSparkDepositSweepAlarm.mockClear();
    harness.startVtxoLifecycleAlarm.mockClear();
    harness.startArkadeIncomingFundsListener.mockClear();
    harness.scheduleProtocolRetry.mockClear();
    harness.saveActiveProtocol.mockClear();

    const resetPromise = dispatch({ action: "WALLET_RESET" });
    const resetSettledBeforeDelayedConnect = await Promise.race([
      resetPromise.then(() => true),
      new Promise<false>((resolve) => {
        setTimeout(() => resolve(false), 0);
      }),
    ]);

    expect(resetSettledBeforeDelayedConnect).toBe(true);
    expect(await resetPromise).toEqual({ success: true });

    harness.resolveSparkConnect();
    await vi.waitFor(() => expect(harness.isConnected("SPARK")).toBe(false));

    expect(harness.startSparkDepositSweepAlarm).not.toHaveBeenCalled();
    expect(harness.startVtxoLifecycleAlarm).not.toHaveBeenCalled();
    expect(harness.startArkadeIncomingFundsListener).not.toHaveBeenCalled();
    expect(harness.scheduleProtocolRetry).not.toHaveBeenCalled();
    expect(harness.saveActiveProtocol).not.toHaveBeenCalled();
    expect(harness.broadcastWalletStateChanged).toHaveBeenCalledTimes(1);
    expect(harness.broadcastWalletStateChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ walletStatus: "locked" }),
    );
    expect(harness.isConnected("ARKADE")).toBe(false);
  });

  it("does not let an alarm started by the old wallet broadcast after reset", async () => {
    let resolveSweep!: (claimed: number) => void;
    harness.sweepSparkDeposits.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          resolveSweep = resolve;
        }),
    );
    harness.broadcastWalletStateChanged.mockClear();

    const alarmPromise = dispatchAlarm("sparkDepositSweep");
    await vi.waitFor(() => expect(harness.sweepSparkDeposits).toHaveBeenCalled());

    expect(await dispatch({ action: "WALLET_RESET" })).toEqual({ success: true });
    resolveSweep(1);
    await alarmPromise;
    await Promise.resolve();

    expect(harness.broadcastWalletStateChanged).toHaveBeenCalledTimes(1);
    expect(harness.broadcastWalletStateChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ walletStatus: "locked" }),
    );
  });

  it("responds even when adapter teardown stalls and rejects new wallet work", async () => {
    await vi.waitFor(() => expect(harness.protocolManager.disconnectAll).toHaveBeenCalled());
    harness.protocolManager.disconnectAll.mockImplementationOnce(() => new Promise<void>(() => {}));
    harness.protocolManager.connect.mockClear();
    harness.sweepSparkDeposits.mockClear();

    const outcome = await Promise.race([
      dispatch({ action: "WALLET_RESET" }),
      new Promise<"timeout">((resolve) => {
        setTimeout(() => resolve("timeout"), 0);
      }),
    ]);

    expect(outcome).toEqual({ success: true });
    expect(await dispatch({ action: "GET_WALLET_STATE" })).toMatchObject({
      walletStatus: "locked",
      activeProtocol: null,
    });
    expect(await dispatch({ action: "WALLET_LOCK" })).toMatchObject({
      walletStatus: "locked",
      activeProtocol: null,
    });
    expect(
      await dispatch({
        action: "CONNECT_PROTOCOL",
        data: { protocol: "SPARK", config: {} },
      }),
    ).toEqual({ success: false, error: "Wallet reset cleanup is in progress" });
    expect(harness.protocolManager.connect).not.toHaveBeenCalled();

    await dispatchAlarm("sparkDepositSweep");
    expect(harness.sweepSparkDeposits).not.toHaveBeenCalled();
  });
});
