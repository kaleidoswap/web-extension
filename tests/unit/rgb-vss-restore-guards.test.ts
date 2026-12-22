import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import { handleRouteMessage } from "@/background/routes";
import { connectProtocolWithStorage } from "@/background/protocol-storage";
import { normalizeVssServerUrl } from "@/lib/runtime/vss-server";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  RGB_VSS_RETRY_ALARM,
  RgbBackupConflictError,
  configureRgbL1VssBackup,
  handleRgbVssRetryAlarm,
  scheduleRgbL1VssBackup,
  suspendRgbL1VssBackup,
  updateRgbL1VssSettings,
} from "@/background/vss";
import {
  RgbPreviousDataHoldError,
  acknowledgePreviousData,
  isPreviousDataHeld,
} from "@/protocols/rgb-l1/previous-data-hold";
import type { MiddlewareDeps } from "@/background/middleware";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";

const expectedVersion = vi.hoisted(() => vi.fn());
const currentState = vi.hoisted(() => vi.fn());
vi.mock("@/background/rgb-local-copies", async (original) => ({
  ...(await original<typeof import("@/background/rgb-local-copies")>()),
  readExpectedServerVersion: expectedVersion,
  readCurrentState: currentState,
}));
beforeEach(() => {
  expectedVersion.mockReset().mockResolvedValue(null);
  currentState.mockReset().mockResolvedValue(null);
});

const mnemonic =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const network = "mutinynet";
const manualServer = "https://backup.example.com/vss";

const BTC = { id: "BTC" };
const USDT = { id: "rgb:usdt" };

function rgbL1Adapter(opts: {
  backupExists: boolean;
  serverVersion?: number;
  assets: Array<{ id: string }>;
}) {
  return {
    isConnected: () => true,
    configureVssBackup: vi.fn().mockResolvedValue(undefined),
    disableVssBackup: vi.fn().mockResolvedValue(undefined),
    protocolName: "RGB_L1",
    vssBackupInfo: vi.fn().mockResolvedValue({
      backupExists: opts.backupExists,
      serverVersion: opts.serverVersion ?? null,
      backupRequired: true,
    }),
    vssBackup: vi.fn().mockResolvedValue({ serverVersion: (opts.serverVersion ?? 0) + 1 }),
    vssRestoreBackup: vi.fn().mockResolvedValue(undefined),
    listAssets: vi.fn().mockResolvedValue(opts.assets),
  };
}

function managerFor(adapter: ReturnType<typeof rgbL1Adapter>) {
  return { getAdapter: vi.fn(() => adapter) } as unknown as ProtocolManager;
}

async function configure(adapter: ReturnType<typeof rgbL1Adapter>) {
  const protocolManager = managerFor(adapter);
  await configureRgbL1VssBackup({ protocolManager, mnemonic, network, required: true });
  return protocolManager;
}

async function runScheduledBackup(adapter: ReturnType<typeof rgbL1Adapter>) {
  scheduleRgbL1VssBackup(await configure(adapter));
  await vi.runAllTimersAsync();
}

function restore(adapter: ReturnType<typeof rgbL1Adapter>) {
  const deps = {
    protocolManager: managerFor(adapter),
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  } as unknown as MiddlewareDeps;
  return handleRouteMessage({
    action: "VSS_RESTORE_BACKUP",
    data: {},
    deps,
  });
}

describe("automatic VSS upload", () => {
  beforeEach(() => {
    clearStorage();
    vi.useFakeTimers();
  });
  afterEach(() => {
    suspendRgbL1VssBackup();
    vi.useRealTimers();
  });

  it.each([false, true])(
    "checks the remote copy even when local state is clean (backupExists=%s)",
    async (backupExists) => {
      const adapter = rgbL1Adapter({ backupExists, assets: [BTC, USDT] });
      adapter.vssBackupInfo.mockResolvedValue({ backupExists, backupRequired: false });
      await runScheduledBackup(adapter);
      expect(adapter.vssBackup).toHaveBeenCalledTimes(backupExists ? 0 : 1);
    },
  );

  it.each(["scheduled", "manual"])(
    "keeps newer changes pending when a %s upload completes",
    async (kind) => {
      const adapter = rgbL1Adapter({ backupExists: true, assets: [BTC, USDT] });
      const protocolManager = await configure(adapter);
      let finishUpload!: () => void;
      adapter.vssBackup.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishUpload = () => resolve({ serverVersion: 1 });
          }),
      );

      if (kind === "manual") {
        void handleRouteMessage({
          action: "VSS_BACKUP",
          data: {},
          deps: { protocolManager, ensureAdapterConnected: vi.fn() } as unknown as MiddlewareDeps,
        });
        await vi.advanceTimersByTimeAsync(0);
      } else {
        scheduleRgbL1VssBackup(protocolManager);
        await vi.advanceTimersByTimeAsync(4_000);
      }
      expect(adapter.vssBackup).toHaveBeenCalledOnce();

      scheduleRgbL1VssBackup(protocolManager);
      scheduleRgbL1VssBackup(protocolManager);
      finishUpload();
      await vi.advanceTimersByTimeAsync(0);
      const key = STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP;
      const afterFirst = (await chrome.storage.local.get(key))[key];
      await vi.runAllTimersAsync();
      expect(afterFirst).toMatchObject({ ok: false, pending: true });
      expect(adapter.vssBackup).toHaveBeenCalledTimes(2);
      expect((await chrome.storage.local.get(key))[key]).toMatchObject({
        ok: true,
        pending: false,
      });
    },
  );

  it("records an upload failure and backs up again on the next change", async () => {
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC, USDT] });
    adapter.vssBackup.mockRejectedValueOnce(new Error("Backup service unavailable"));
    const key = STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP;
    await runScheduledBackup(adapter);
    expect((await chrome.storage.local.get(key))[key]).toMatchObject({ ok: false, pending: false });
    await runScheduledBackup(adapter);
    expect((await chrome.storage.local.get(key))[key]).toMatchObject({ ok: true, pending: false });
    expect(adapter.vssBackup).toHaveBeenCalledTimes(2);
  });

  it("cancels a queued upload and suppresses subsequent status and uploads while off", async () => {
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
    const manager = await configure(adapter);
    scheduleRgbL1VssBackup(manager);
    await updateRgbL1VssSettings(manager, async () => mnemonic, { enabled: false });
    await configureRgbL1VssBackup({
      protocolManager: manager,
      mnemonic,
      network,
      vssEnabled: false,
    });
    scheduleRgbL1VssBackup(manager);
    await vi.runAllTimersAsync();
    expect(adapter.vssBackupInfo).not.toHaveBeenCalled();
    expect(adapter.vssBackup).not.toHaveBeenCalled();
    expect(adapter.disableVssBackup).toHaveBeenCalled();
    expect(
      (await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS)).protocols.rgbL1.vssEnabled,
    ).toBe(false);
    expect(
      (await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP))[
        STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP
      ],
    ).toBeUndefined();
  });

  it("does not upload after a disable requested while a server check is outstanding", async () => {
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
    const manager = await configure(adapter);
    let reply!: () => void;
    adapter.vssBackupInfo.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = () => resolve({ backupExists: false, backupRequired: true });
        }),
    );
    scheduleRgbL1VssBackup(manager);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(adapter.vssBackupInfo).toHaveBeenCalledOnce();
    const disable = updateRgbL1VssSettings(manager, async () => mnemonic, { enabled: false });
    reply();
    await disable;
    expect(adapter.vssBackup).not.toHaveBeenCalled();
  });

  it("finishes an already dispatched upload before confirming disable and clears its old status", async () => {
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
    const manager = await configure(adapter);
    let reply!: () => void;
    adapter.vssBackup.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = () => resolve({ serverVersion: 1 });
        }),
    );
    scheduleRgbL1VssBackup(manager);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(adapter.vssBackup).toHaveBeenCalledOnce();
    const disable = updateRgbL1VssSettings(manager, async () => mnemonic, { enabled: false });
    scheduleRgbL1VssBackup(manager);
    expect(adapter.disableVssBackup).not.toHaveBeenCalled();
    reply();
    await disable;
    await vi.runAllTimersAsync();
    expect(adapter.vssBackup).toHaveBeenCalledOnce();
    expect(
      (await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP))[
        STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP
      ],
    ).toBeUndefined();
  });

  it("preserves a populated destination on a server change even with spendable assets and dirty local state", async () => {
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 18, assets: [BTC, USDT] });
    const manager = await configure(adapter);
    scheduleRgbL1VssBackup(manager);
    await updateRgbL1VssSettings(manager, async () => mnemonic, { serverUrl: manualServer });
    await vi.runAllTimersAsync();
    expect(adapter.vssBackupInfo).toHaveBeenCalledOnce();
    expect(adapter.vssBackup).not.toHaveBeenCalled();
    scheduleRgbL1VssBackup(manager);
    await vi.runAllTimersAsync();
    expect(adapter.vssBackup).toHaveBeenCalledOnce();
  });

  it("ignores a late empty response from the previous server when the replacement already has data", async () => {
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 3, assets: [BTC, USDT] });
    const manager = await configure(adapter);
    let reply!: () => void;
    adapter.vssBackupInfo.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = () => resolve({ backupExists: false, backupRequired: true });
        }),
    );
    scheduleRgbL1VssBackup(manager);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(adapter.vssBackupInfo).toHaveBeenCalledOnce();
    const switched = updateRgbL1VssSettings(manager, async () => mnemonic, {
      serverUrl: manualServer,
    });
    // The permission check resolves before the settings change invalidates
    // the previous inspection and waits for the RGB operation to exit.
    await vi.advanceTimersByTimeAsync(0);
    reply();
    await switched;
    await vi.runAllTimersAsync();
    expect(adapter.vssBackupInfo).toHaveBeenCalledTimes(2);
    expect(adapter.vssBackup).not.toHaveBeenCalled();
  });

  it("records an unreachable new server without falling back to the old destination", async () => {
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
    const manager = await configure(adapter);
    await updateRgbL1VssSettings(manager, async () => mnemonic, { serverUrl: manualServer });
    adapter.vssBackupInfo.mockRejectedValueOnce(new Error("Server unavailable"));
    await vi.runAllTimersAsync();
    expect(adapter.vssBackup).not.toHaveBeenCalled();
    expect(adapter.configureVssBackup.mock.lastCall?.[0].serverUrl).toBe(manualServer);
    expect(
      (await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP))[
        STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP
      ],
    ).toMatchObject({ ok: false, pending: false });
  });

  it("keeps a server change offline while disabled, then seeds only the new server on enable", async () => {
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
    adapter.vssBackupInfo.mockResolvedValue({ backupExists: false, backupRequired: false });
    const manager = await configure(adapter);
    await updateRgbL1VssSettings(manager, async () => mnemonic, { enabled: false });
    await updateRgbL1VssSettings(manager, async () => mnemonic, { serverUrl: manualServer });
    await vi.runAllTimersAsync();
    expect(adapter.vssBackupInfo).not.toHaveBeenCalled();
    await updateRgbL1VssSettings(manager, async () => mnemonic, { enabled: true });
    expect(adapter.configureVssBackup.mock.lastCall?.[0].serverUrl).toBe(manualServer);
    await vi.runAllTimersAsync();
    expect(adapter.vssBackup).toHaveBeenCalledOnce();
  });

  it("does not save a new destination if the connected wallet rejects its configuration", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network, vssEnabled: true } },
    });
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
    const manager = await configure(adapter);
    adapter.configureVssBackup.mockRejectedValueOnce(new Error("configuration rejected"));
    await expect(
      updateRgbL1VssSettings(manager, async () => mnemonic, { serverUrl: manualServer }),
    ).rejects.toThrow("configuration rejected");
    expect(
      (await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS)).protocols.rgbL1.vssServerUrl,
    ).toBeUndefined();
    expect(adapter.configureVssBackup.mock.lastCall?.[0].serverUrl).toBe(
      "https://vss.kaleidoswap.com/vss",
    );
    await vi.runAllTimersAsync();
    expect(adapter.vssBackup).not.toHaveBeenCalled();
  });

  it("does not replace an existing cloud backup with a wallet holding no RGB assets", async () => {
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 18, assets: [BTC] });
    await runScheduledBackup(adapter);
    expect(adapter.vssBackup).not.toHaveBeenCalled();
  });

  it("uploads when the wallet holds RGB assets", async () => {
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 18, assets: [BTC, USDT] });
    await runScheduledBackup(adapter);
    expect(adapter.vssBackup).toHaveBeenCalledOnce();
  });

  it.each([
    ["this wallet saved the server copy", 18, 1],
    ["another device saved a newer one", 17, 0],
    ["this wallet never used the store", 0, 0],
  ])("uploads only over its own version: %s", async (_name, expected, uploads) => {
    expectedVersion.mockResolvedValue(expected);
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 18, assets: [BTC, USDT] });
    await runScheduledBackup(adapter);
    expect(adapter.vssBackup).toHaveBeenCalledTimes(uploads);
  });

  it("backs up a pending first receive over this wallet's own copy", async () => {
    expectedVersion.mockResolvedValue(18);
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 18, assets: [BTC] });
    await runScheduledBackup(adapter);
    expect(adapter.vssBackup).toHaveBeenCalledOnce();
  });

  it("does not retry an upload the server refuses over its version", async () => {
    const create = vi.fn().mockResolvedValue(undefined);
    Object.assign(chrome, { alarms: { create, clear: vi.fn() } });
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 18, assets: [BTC, USDT] });
    adapter.vssBackup.mockRejectedValue(
      Object.assign(new Error("conflict"), { code: "BackupStoreVersionConflict" }),
    );
    await runScheduledBackup(adapter);
    // Only the alarm armed with the change itself.
    expect(create).toHaveBeenCalledOnce();
  });

  it("retries a failed upload from the alarm, and tells the user once", async () => {
    const alarms = { create: vi.fn().mockResolvedValue(undefined), clear: vi.fn() };
    const notifications = { create: vi.fn().mockResolvedValue("id") };
    Object.assign(chrome, { alarms, notifications });
    Object.assign(chrome.runtime, { getURL: (path: string) => path });
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC, USDT] });
    adapter.vssBackup.mockRejectedValue(new Error("offline"));
    const manager = await configure(adapter);
    const notified = () =>
      notifications.create.mock.calls.filter(([n]) => n.title === "RGB backup is not working");
    scheduleRgbL1VssBackup(manager);
    await vi.runAllTimersAsync();
    expect(alarms.create).toHaveBeenLastCalledWith(RGB_VSS_RETRY_ALARM, { delayInMinutes: 1 });
    for (const delayInMinutes of [5, 15, 60, 60]) {
      await handleRgbVssRetryAlarm(manager);
      await vi.runAllTimersAsync();
      expect(alarms.create).toHaveBeenLastCalledWith(RGB_VSS_RETRY_ALARM, { delayInMinutes });
    }
    expect(notified()).toHaveLength(1);
    adapter.vssBackup.mockResolvedValue({ serverVersion: 1 });
    await handleRgbVssRetryAlarm(manager);
    await vi.runAllTimersAsync();
    expect(alarms.clear).toHaveBeenCalledWith(RGB_VSS_RETRY_ALARM);
    expect(adapter.vssBackup).toHaveBeenCalledTimes(6);
  });

  it("uploads the first backup of an empty wallet", async () => {
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
    await runScheduledBackup(adapter);
    expect(adapter.vssBackup).toHaveBeenCalledOnce();
  });
});

describe("VSS preferences", () => {
  it.each([true, false])(
    "preserves saved VSS preferences on an RGB reconnect (enabled=%s)",
    async (enabled) => {
      const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
      const protocolManager = {
        connect: vi.fn(),
        disconnect: vi.fn(),
        getAdapter: () => adapter,
        getActiveProtocol: () => "RGB_L1",
      } as unknown as ProtocolManager;
      await chrome.storage.local.set({
        [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { vssEnabled: enabled, vssServerUrl: manualServer } },
      });
      await connectProtocolWithStorage({
        protocolManager,
        getMnemonic: async () => mnemonic,
        protocol: "RGB_L1",
        config: { network, indexerUrl: "https://example.com/indexer" },
        defaultMakerUrl: "",
      });
      expect(
        (await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS)).protocols.rgbL1,
      ).toMatchObject({ vssEnabled: enabled, vssServerUrl: manualServer });
      if (enabled)
        expect(adapter.configureVssBackup.mock.lastCall?.[0].serverUrl).toBe(manualServer);
      else expect(adapter.configureVssBackup).not.toHaveBeenCalled();
    },
  );

  it.each([
    "not-a-url",
    "http://backup.example.com/vss",
    "https://a:b@host/",
    "https://host/vss?key=1",
    "https://host/vss#test",
  ])("rejects unsuitable VSS base URL %s", (url) => {
    expect(() => normalizeVssServerUrl(url)).toThrow();
  });
  it.each(["https://backup.example/vss", "http://127.0.0.1:8999/vss", "http://localhost:8999/vss"])(
    "keeps supported VSS base URL %s",
    (url) => {
      expect(normalizeVssServerUrl(url + "/")).toBe(url);
    },
  );
});

describe("VSS_RESTORE_BACKUP", () => {
  it("fails instead of reporting success when no cloud backup exists", async () => {
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
    await expect(restore(adapter)).rejects.toThrow(/No cloud backup/);
    expect(adapter.vssRestoreBackup).not.toHaveBeenCalled();
  });

  it("returns the restored version and RGB asset count", async () => {
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 18, assets: [BTC, USDT] });
    await expect(restore(adapter)).resolves.toEqual({ serverVersion: 18, rgbAssetCount: 1 });
  });
});

describe("choosing which copy to keep", () => {
  beforeEach(() => {
    clearStorage();
    vi.useFakeTimers();
  });
  afterEach(() => {
    suspendRgbL1VssBackup();
    vi.useRealTimers();
  });

  async function connected(serverVersion = 18) {
    const adapter = {
      ...rgbL1Adapter({ backupExists: true, serverVersion, assets: [BTC, USDT] }),
      backup: vi.fn().mockResolvedValue(new Uint8Array([1])),
      backupInfo: vi.fn().mockResolvedValue({ required: true }),
      restoreBackup: vi.fn().mockResolvedValue(undefined),
    };
    const protocolManager = await configure(adapter);
    const deps = { protocolManager, ensureAdapterConnected: vi.fn() } as unknown as MiddlewareDeps;
    const call = (action: string, data = {}) =>
      handleRouteMessage({ action, data, deps});
    return { adapter, call };
  }

  it("refuses a manual upload over a copy this wallet did not save", async () => {
    expectedVersion.mockResolvedValue(17);
    const { adapter, call } = await connected();
    await expect(call("VSS_BACKUP_INFO")).resolves.toMatchObject({
      conflict: true,
      local: { assets: 1 },
    });
    await expect(call("VSS_BACKUP")).rejects.toBeInstanceOf(RgbBackupConflictError);
    expect(adapter.vssBackup).not.toHaveBeenCalled();
  });

  it("refuses a restore when the current state cannot be copied first", async () => {
    const { adapter, call } = await connected();
    currentState.mockRejectedValue(new Error("QuotaExceededError"));
    await expect(
      call("RGB_RESTORE_BACKUP", { backupBase64: "AQID", password: "pw" }),
    ).rejects.toThrow(/nothing was changed/);
    await expect(call("VSS_RESTORE_BACKUP")).rejects.toThrow(/nothing was changed/);
    expect(adapter.restoreBackup).not.toHaveBeenCalled();
    expect(adapter.vssRestoreBackup).not.toHaveBeenCalled();
  });

  it("waits for a choice after restoring a file", async () => {
    const { call } = await connected();
    await call("RGB_RESTORE_BACKUP", { backupBase64: "AQID", password: "pw" });
    await expect(call("VSS_BACKUP_INFO")).resolves.toMatchObject({ conflict: true });
    await call("VSS_RESTORE_BACKUP");
    await expect(call("VSS_BACKUP_INFO")).resolves.toMatchObject({ conflict: false });
  });

  it("holds uploads only on the network where the file was restored", async () => {
    const { adapter, call } = await connected();
    await call("RGB_RESTORE_BACKUP", { backupBase64: "AQID", password: "pw" });
    const protocolManager = managerFor(adapter);
    const on = (name: string) =>
      configureRgbL1VssBackup({ protocolManager, mnemonic, network: name, required: true });
    await on("mainnet");
    await expect(call("VSS_BACKUP_INFO")).resolves.toMatchObject({ conflict: false });
    await call("VSS_RESTORE_BACKUP");
    await on(network);
    await expect(call("VSS_BACKUP_INFO")).resolves.toMatchObject({ conflict: true });
  });

  it("still reports changes the cloud lacks after a file export", async () => {
    const { adapter, call } = await connected();
    await call("VSS_RESTORE_BACKUP");
    await call("RGB_BACKUP", { password: "pw" });
    adapter.vssBackupInfo.mockResolvedValue({
      backupExists: true,
      serverVersion: 18,
      backupRequired: false,
    });
    await expect(call("VSS_BACKUP_INFO")).resolves.toMatchObject({ backupRequired: true });
  });
});

describe("earlier RGB data awaiting the user", () => {
  const HOLD = { at: 1, keys: ["rgb-l1-signetcustom/5e8af392"] };

  async function hold() {
    await chrome.storage.local.set({ [STORAGE_KEYS.RGB_L1_PREVIOUS_DATA]: HOLD });
  }

  function route(adapter: ReturnType<typeof rgbL1Adapter>, action: string, data = {}) {
    const deps = {
      protocolManager: managerFor(adapter),
      ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
    } as unknown as MiddlewareDeps;
    return handleRouteMessage({ action, data, deps});
  }

  beforeEach(() => {
    clearStorage();
    vi.useFakeTimers();
  });
  afterEach(() => {
    suspendRgbL1VssBackup();
    vi.useRealTimers();
  });

  it.each([
    ["no cloud backup yet", false],
    ["a cloud backup holding the earlier assets", true],
  ])("uploads nothing automatically while held (%s)", async (_name, backupExists) => {
    await hold();
    const adapter = rgbL1Adapter({ backupExists, assets: [BTC, USDT] });
    await runScheduledBackup(adapter);
    expect(adapter.vssBackupInfo).not.toHaveBeenCalled();
    expect(adapter.vssBackup).not.toHaveBeenCalled();
    expect(
      (await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP))[
        STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP
      ],
    ).toBeUndefined();
  });

  it("refuses the manual upload and records no failed backup", async () => {
    await hold();
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 18, assets: [BTC] });
    await expect(route(adapter, "VSS_BACKUP")).rejects.toBeInstanceOf(RgbPreviousDataHoldError);
    expect(adapter.vssBackup).not.toHaveBeenCalled();
    expect(
      (await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP))[
        STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP
      ],
    ).toBeUndefined();
  });

  it("uploads again once the user continues with a new wallet", async () => {
    await hold();
    const adapter = rgbL1Adapter({ backupExists: false, assets: [BTC] });
    await runScheduledBackup(adapter);
    expect(adapter.vssBackup).not.toHaveBeenCalled();
    await acknowledgePreviousData();
    await expect(route(adapter, "VSS_BACKUP")).resolves.toEqual({ serverVersion: 1 });
    await runScheduledBackup(adapter);
    expect(adapter.vssBackup).toHaveBeenCalledTimes(2);
  });

  it("still restores from the cloud while held, and a restore with RGB assets lifts the hold", async () => {
    await hold();
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 18, assets: [BTC, USDT] });
    await expect(route(adapter, "VSS_RESTORE_BACKUP")).resolves.toEqual({
      serverVersion: 18,
      rgbAssetCount: 1,
    });
    expect(adapter.vssRestoreBackup).toHaveBeenCalledOnce();
    expect(await isPreviousDataHeld()).toBe(false);
  });

  it("keeps the hold when the restored wallet holds no RGB assets", async () => {
    await hold();
    const adapter = rgbL1Adapter({ backupExists: true, serverVersion: 3, assets: [BTC] });
    await expect(route(adapter, "VSS_RESTORE_BACKUP")).resolves.toEqual({
      serverVersion: 3,
      rgbAssetCount: 0,
    });
    expect(await isPreviousDataHeld()).toBe(true);
  });

  it.each([
    ["with RGB assets", [BTC, USDT]],
    ["without RGB assets", [BTC]],
  ])("a restore from a file %s keeps the hold", async (_name, assets) => {
    await hold();
    const adapter = {
      ...rgbL1Adapter({ backupExists: true, assets }),
      restoreBackup: vi.fn().mockResolvedValue(undefined),
    };
    await route(adapter as never, "RGB_RESTORE_BACKUP", {
      backupBase64: "AQID",
      password: "pw",
    });
    expect(adapter.restoreBackup).toHaveBeenCalledOnce();
    expect(await isPreviousDataHeld()).toBe(true);
  });

  it("does not upload a partial file restore over the cloud backup while held", async () => {
    await hold();
    const adapter = {
      ...rgbL1Adapter({ backupExists: true, serverVersion: 5, assets: [BTC, USDT] }),
      restoreBackup: vi.fn().mockResolvedValue(undefined),
    };
    await route(adapter as never, "RGB_RESTORE_BACKUP", { backupBase64: "AQID", password: "pw" });
    await runScheduledBackup(adapter);
    expect(adapter.vssBackup).not.toHaveBeenCalled();
  });
});
