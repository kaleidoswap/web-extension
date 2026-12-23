import {
  clearRgbCopyContext,
  countRgbAssets,
  keepRgbCopy,
  recordRgbBackup,
  rgbCopyNetwork,
  setRgbCopyContext,
  summarizeRgbState,
} from "@/background/rgb-backup-copies";
import {
  readRgbBackupSync,
  setRgbUploadsHeld,
  updateRgbBackupSync,
} from "@/background/rgb-backup-state";
import { readExpectedServerVersion, vssStoreLabel } from "@/background/rgb-local-copies";
import { translateNotificationText } from "@/background/notification-i18n";
import {
  FILE_BACKUP_MAX_AGE_MS,
  isFileBackupDue,
  readRgbBackupHistory,
} from "@/lib/wallet/rgb-backup-history";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { computeMnemonicFingerprint } from "@/lib/wallet/crypto";
import { deriveVssSigningKey, buildVssStoreId } from "@/lib/wallet/vss-key";
import { DEFAULT_RGB_L1_NETWORK, DEFAULT_VSS_SERVER_URL } from "@/lib/config";
import { log } from "@/lib/log";
import { updateStoredProtocols } from "@/background/stored-protocols";
import { enqueueRgbLifecycleOperation } from "@/background/rgb-lifecycle-queue";
import { hasOriginPermission } from "@/lib/runtime/host-permissions";
import { normalizeVssServerUrl } from "@/lib/runtime/vss-server";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { isPreviousDataHeld } from "@/protocols/rgb-l1/previous-data-hold";

/**
 * Record the outcome of an RGB-L1 VSS upload for the popup, or that local
 * state changed and an upload is pending (it stays so if the worker stops
 * before uploading). Best-effort.
 */
function recordRgbL1VssBackup(ok: boolean, pending = false): void {
  try {
    void chrome.storage.local
      .set({ [STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP]: { at: Date.now(), ok, pending } })
      .catch(() => {});
  } catch {
    /* storage unavailable */
  }
}

export { countRgbAssets };

/** The cloud backup may hold RGB state this wallet has never seen. */
export class RgbBackupConflictError extends Error {
  readonly code = "RGB_BACKUP_CONFLICT";
  constructor() {
    super("The cloud backup was not saved by this wallet. Choose which copy to keep.");
    this.name = "RgbBackupConflictError";
  }
}

interface VssTarget {
  serverUrl: string;
  storeId: string;
  network: string;
  /** rgb-lib's name for this store. */
  label: string;
}

export interface VssCapableAdapter {
  isConnected(): boolean;
  configureVssBackup?: (p: {
    serverUrl: string;
    storeId: string;
    signingKeyHex: string;
  }) => Promise<void>;
  disableVssBackup?: () => Promise<void>;
  vssBackupInfo?: () => Promise<{
    backupExists: boolean;
    serverVersion: number | null;
    backupRequired: boolean;
  }>;
  vssBackup?: () => Promise<{ serverVersion: number | null }>;
  vssRestoreBackup?: () => Promise<void>;
  listAssets?: () => Promise<Array<{ id: string }>>;
  listTransfers?: () => Promise<unknown>;
  backupInfo?: () => Promise<{ required: boolean }>;
  refreshBalances?: () => Promise<unknown>;
}

// Coalesce bursts of state-mutating ops (a send may touch several allocations,
// then a refresh settles them) into a single upload.
const BACKUP_DEBOUNCE_MS = 4000;
let backupTimer: ReturnType<typeof setTimeout> | null = null;
let configuredTarget: VssTarget | null = null;
let walletRevision = 0;
let sessionRevision = 0;

export const RGB_VSS_RETRY_ALARM = "rgbL1VssRetry";
const RETRY_MINUTES = [1, 5, 15, 60];
const NOTIFY_AFTER_FAILURES = 3;

async function setRetryAlarm(delayInMinutes: number | null): Promise<void> {
  try {
    if (delayInMinutes === null) await chrome.alarms.clear(RGB_VSS_RETRY_ALARM);
    else await chrome.alarms.create(RGB_VSS_RETRY_ALARM, { delayInMinutes });
  } catch {
    /* alarms unavailable */
  }
}

async function notifyBackup(title: string, message: string): Promise<void> {
  try {
    await chrome.notifications.create({
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title: await translateNotificationText(title),
      message: await translateNotificationText(message),
      priority: 2,
    });
  } catch (error) {
    log.warn("[VSS] Notification failed:", error);
  }
}

type ServerInfo = Awaited<ReturnType<NonNullable<VssCapableAdapter["vssBackupInfo"]>>>;

export function rgbVssTarget(): VssTarget | null {
  return configuredTarget;
}

/**
 * The server's answer, completed with what this wallet knows. rgb-lib refuses to
 * upload over a version this wallet did not write or restore, and would keep
 * failing: that is a conflict only the user can settle.
 */
export async function inspectRgbServerBackup(
  info: ServerInfo,
): Promise<ServerInfo & { conflict: boolean; versionKnown: boolean }> {
  const target = configuredTarget;
  if (!target) return { ...info, conflict: false, versionKnown: false };
  const { held, owed } = await readRgbBackupSync();
  const expected = await readExpectedServerVersion(target.network, target.label);
  const conflict =
    info.backupExists &&
    (held?.includes(target.network) || (expected !== null && expected !== info.serverVersion));
  return {
    ...info,
    backupRequired: info.backupRequired || owed === true,
    conflict,
    versionKnown: expected !== null,
  };
}

function isVersionConflict(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return /VersionConflict/i.test(`${String(code)} ${String(message ?? error)}`);
}

async function uploadRgbState(
  adapter: VssCapableAdapter,
): Promise<{ serverVersion: number | null }> {
  const revision = walletRevision;
  const { serverVersion } = await adapter.vssBackup!();
  if (revision !== walletRevision) {
    return { serverVersion };
  }
  await updateRgbBackupSync({ failures: 0, owed: false });
  if (configuredTarget) await setRgbUploadsHeld(configuredTarget.network, false);
  await setRetryAlarm(null);
  return { serverVersion };
}

/** Uploads on the user's request, never over a copy this wallet has not seen. */
export async function backUpRgbL1Now(
  adapter: VssCapableAdapter,
): Promise<{ serverVersion: number | null }> {
  if (!configuredTarget || !adapter.vssBackupInfo) return adapter.vssBackup!();
  const info = await inspectRgbServerBackup(await adapter.vssBackupInfo());
  if (info.conflict) throw new RgbBackupConflictError();
  const summary = await summarizeRgbState(adapter);
  const copyId = await keepRgbCopy(summary);
  const result = await uploadRgbState(adapter);
  const version = result.serverVersion ?? undefined;
  await recordRgbBackup({ kind: "cloud", version, ...summary }, copyId);
  return result;
}

/** rgb-lib treats a file export as a backup: remember what the cloud still lacks. */
export async function noteChangesBeforeFileExport(adapter: VssCapableAdapter): Promise<void> {
  if (!(await adapter.backupInfo?.())?.required) return;
  await updateRgbBackupSync({ owed: true });
}

/** Runs the pending upload again. A locked wallet uploads after its next unlock. */
export async function handleRgbVssRetryAlarm(protocolManager: ProtocolManager): Promise<void> {
  if (configuredTarget && connectedAdapter(protocolManager)) {
    scheduleRgbL1VssBackup(protocolManager);
  } else {
    await setRetryAlarm(null);
  }
}

function connectedAdapter(protocolManager: ProtocolManager): VssCapableAdapter | null {
  try {
    const adapter = protocolManager.getAdapter("RGB_L1") as unknown as VssCapableAdapter;
    return adapter?.isConnected?.() ? adapter : null;
  } catch {
    return null; // RGB_L1 not registered (e.g. RLN mode)
  }
}

/** Clear active backup target and invalidate in-flight upload callbacks. */
function clearBackupTarget(): void {
  walletRevision++;
  if (backupTimer) clearTimeout(backupTimer);
  backupTimer = null;
  configuredTarget = null;
}

/** Invalidate callbacks that still refer to the previous server or wallet. */
export function suspendRgbL1VssBackup(): void {
  sessionRevision++;
  clearBackupTarget();
}

function setRgbL1VssBackupTarget(target: VssTarget): void {
  if (configuredTarget?.label === target.label) return;
  clearBackupTarget();
  configuredTarget = target;
}

/** Only report the result for the wallet state this backup started with. */
export function beginRgbL1VssBackupStatus(): (ok: boolean) => void {
  const revision = walletRevision;
  return (ok) => {
    if (revision === walletRevision) recordRgbL1VssBackup(ok);
  };
}

/** Targets whose earlier upload this worker already resumed. */
const resumed = new Set<string>();

/** Broadcast message the popup listens for to animate a "backing up" indicator. */
export const RGB_VSS_BACKUP_STATUS = "RGB_VSS_BACKUP_STATUS";

// Tell any open popup whether an (auto) backup upload is in progress. Best-effort:
// there's no listener when the popup is closed, so swallow the "no receiver" error.
function broadcastBackupStatus(inProgress: boolean): void {
  try {
    void chrome.runtime.sendMessage({ type: RGB_VSS_BACKUP_STATUS, inProgress }).catch(() => {});
  } catch {
    /* no receiver */
  }
}

/**
 * Schedule a debounced VSS backup after an RGB-L1 state change (send, receive,
 * createUtxos, settle). Uploads when the server has no copy or local state
 * changed since the last backup, and skipped entirely when RGB-L1 isn't the
 * connected backing (RLN mode) or VSS isn't configured. Best-effort — never
 * throws into the caller.
 */
export function scheduleRgbL1VssBackup(
  protocolManager: ProtocolManager,
  mode: "walletChange" | "seedEmptyServer" = "walletChange",
): void {
  // Until the upload lands, the cloud backup lags the wallet.
  const revision = ++walletRevision;
  if (configuredTarget) {
    recordRgbL1VssBackup(false, true);
    // Covers a worker stopped before the timer fires.
    void setRetryAlarm(RETRY_MINUTES[0]);
  }
  if (backupTimer) clearTimeout(backupTimer);
  backupTimer = setTimeout(() => {
    backupTimer = null;
    void enqueueRgbLifecycleOperation(async () => {
      if (revision === walletRevision) await runRgbL1VssBackup(protocolManager, mode);
    });
  }, BACKUP_DEBOUNCE_MS);
}

async function runRgbL1VssBackup(
  protocolManager: ProtocolManager,
  mode: "walletChange" | "seedEmptyServer",
): Promise<void> {
  const target = configuredTarget;
  // Earlier data is unresolved: this wallet's state is not what the cloud
  // backup holds, and an upload would replace it.
  if (await isPreviousDataHeld()) {
    log.info("[VSS] Skipping automatic upload: earlier RGB data is awaiting the user");
    if (target === configuredTarget) {
      await setRetryAlarm(null);
      try {
        await chrome.storage.local.remove(STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP);
      } catch {
        /* storage unavailable */
      }
    }
    return;
  }
  const adapter = connectedAdapter(protocolManager);
  if (!adapter) {
    await setRetryAlarm(null);
    return;
  }
  const revision = walletRevision;
  const summary = await summarizeRgbState(adapter);
  const copyId = await keepRgbCopy(summary);
  if ((summary.assets ?? 0) > 0) await remindToExportFile();
  if (!target || target !== configuredTarget) return;
  if (!adapter.vssBackup || !adapter.vssBackupInfo) return;

  const recordOutcome = beginRgbL1VssBackupStatus();
  let retryIn: number | null = null;
  try {
    const info = await inspectRgbServerBackup(await adapter.vssBackupInfo());
    if (target !== configuredTarget) return;
    if (info.conflict) {
      // A settings change leaves a populated server for the user to decide on.
      if ((summary.assets ?? 0) > 0) await notifyConflictOnce(info.serverVersion);
      log.warn("[VSS] Upload paused: the cloud backup was not saved by this wallet");
      return;
    }
    if (info.backupExists && !info.backupRequired) {
      // nothing to upload: the cloud already holds this state
      recordOutcome(true);
      return;
    }
    // A settings change alone can seed an empty destination. The local dirty
    // flag does not establish which state is newer on a populated server.
    if (mode === "seedEmptyServer" && info.backupExists) return;
    // A wallet holding no RGB assets must not silently replace a cloud backup
    // that may hold some (fresh profile, wrong network, failed restore). The
    // user can still upload it with "Back up now". When the version is known, the
    // server copy is this wallet's own and even a pending first receive counts.
    if (info.backupExists && !info.versionKnown && summary.assets === 0) {
      log.warn("[VSS] Skipping automatic upload: no RGB assets locally, cloud backup exists");
      return;
    }
    broadcastBackupStatus(true);
    const { serverVersion } = await uploadRgbState(adapter);
    recordOutcome(true);
    await recordRgbBackup(
      { kind: "cloud", version: serverVersion ?? undefined, ...summary },
      copyId,
    );
    log.info(`[VSS] RGB-L1 state backed up (server version ${serverVersion ?? "?"})`);
  } catch (err) {
    if (isVersionConflict(err)) {
      if ((summary.assets ?? 0) > 0) await notifyConflictOnce(null);
      log.warn("[VSS] Upload refused: the cloud backup changed elsewhere");
      return;
    }
    recordOutcome(false);
    retryIn = await countFailure((summary.assets ?? 0) > 0);
    log.warn("[VSS] RGB-L1 backup upload failed (will retry):", err);
  } finally {
    broadcastBackupStatus(false);
    // A newer change set its own alarm.
    if (revision === walletRevision) await setRetryAlarm(retryIn);
  }
}

/** Counts consecutive failures, tells the user once, and returns the next delay. */
async function countFailure(holdsAssets: boolean): Promise<number> {
  const failures = ((await readRgbBackupSync()).failures ?? 0) + 1;
  await updateRgbBackupSync({ failures });
  if (holdsAssets && failures === NOTIFY_AFTER_FAILURES) {
    await notifyBackup(
      "RGB backup is not working",
      "Recent RGB changes are not in the cloud yet. The wallet keeps trying. You can also export a backup file.",
    );
  }
  return RETRY_MINUTES[Math.min(failures, RETRY_MINUTES.length) - 1];
}

async function notifyConflictOnce(serverVersion: number | null): Promise<void> {
  const conflict = `${configuredTarget?.label}@${serverVersion ?? "unknown"}`;
  if ((await readRgbBackupSync()).conflictNotified === conflict) return;
  await updateRgbBackupSync({ conflictNotified: conflict });
  await notifyBackup(
    "RGB backup needs your choice",
    "The cloud holds a copy this wallet did not save. Open Settings > RGB to choose which one to keep.",
  );
}

/** At most once per period, when RGB state has no recent copy outside the browser. */
async function remindToExportFile(): Promise<void> {
  const network = rgbCopyNetwork();
  if (!network || !isFileBackupDue(await readRgbBackupHistory(), network)) return;
  const { fileReminderAt = 0 } = await readRgbBackupSync();
  if (Date.now() - fileReminderAt < FILE_BACKUP_MAX_AGE_MS) return;
  await updateRgbBackupSync({ fileReminderAt: Date.now() });
  await notifyBackup(
    "Save a copy of your RGB assets",
    "Your recovery phrase alone cannot restore them. Export a backup file in Settings > RGB.",
  );
}

/**
 * Auto-configure VSS cloud backup for the node-less RGB-L1 wallet right after it
 * connects. RGB state can't be rebuilt from the seed, so it's backed up after
 * every settled transfer; this points the wallet at the server + derives its
 * per-wallet signing key so those uploads can happen.
 *
 * On by default — pass `vssEnabled: false` to skip. Best-effort: a
 * configuration failure is logged and swallowed so it can NEVER break the
 * connect (the wallet still works; backup just won't run until next connect).
 * Idempotent, so it's safe to call on every connect / auto-reconnect.
 *
 * Returns the (non-secret) store id it configured, or null if skipped/failed —
 * callers may persist it for display.
 */
export async function configureRgbL1VssBackup(args: {
  protocolManager: ProtocolManager;
  mnemonic: string;
  network: string;
  vssEnabled?: boolean;
  vssServerUrl?: string;
  required?: boolean;
}): Promise<string | null> {
  try {
    const adapter = args.protocolManager.getAdapter("RGB_L1") as unknown as VssCapableAdapter;
    if (!adapter?.isConnected?.()) {
      clearBackupTarget();
      clearRgbCopyContext();
      if (args.required) throw new Error("RGB wallet is disconnected");
      return null;
    }
    const { privateKey: signingKeyHex, publicKey } = deriveVssSigningKey(args.mnemonic);
    await setRgbCopyContext(signingKeyHex, args.network);
    if (args.vssEnabled === false) {
      clearBackupTarget();
      await adapter.disableVssBackup?.();
      return null;
    }
    if (!adapter.configureVssBackup) throw new Error("VSS backup is unavailable");
    const serverUrl = normalizeVssServerUrl(args.vssServerUrl || DEFAULT_VSS_SERVER_URL);
    if (serverUrl !== DEFAULT_VSS_SERVER_URL && !(await hasOriginPermission(serverUrl))) {
      throw new Error("Missing permission for the VSS server");
    }
    const fingerprint = await computeMnemonicFingerprint(args.mnemonic);
    const storeId = buildVssStoreId(fingerprint, args.network);
    await adapter.configureVssBackup({ serverUrl, storeId, signingKeyHex });
    const label = vssStoreLabel(serverUrl, storeId, publicKey);
    setRgbL1VssBackupTarget({ serverUrl, storeId, network: args.network, label });
    await resumeEarlierBackup(args.protocolManager);
    log.info("[VSS] RGB-L1 cloud backup configured");
    return storeId;
  } catch (err) {
    clearBackupTarget();
    if (args.required) throw err;
    log.warn("[VSS] RGB-L1 backup configuration failed (continuing):", err);
    return null;
  }
}

/** After a reconnect, finish an upload the previous session left undone. */
async function resumeEarlierBackup(protocolManager: ProtocolManager): Promise<void> {
  const label = configuredTarget?.label;
  if (!label || resumed.has(label)) return;
  resumed.add(label);
  const key = STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP;
  const last = (await chrome.storage.local.get(key))[key] as { ok?: boolean } | undefined;
  if (last?.ok === false && !backupTimer) scheduleRgbL1VssBackup(protocolManager);
}

/** Apply the preference and adapter change together, in the same queue as RGB reconnects. */
export async function updateRgbL1VssSettings(
  protocolManager: ProtocolManager,
  getMnemonic: () => Promise<string | null>,
  change: { enabled: boolean } | { serverUrl: string },
): Promise<void> {
  const serverUrl = "serverUrl" in change ? normalizeVssServerUrl(change.serverUrl) : undefined;
  if (serverUrl && !(await hasOriginPermission(serverUrl))) {
    throw new Error("Missing permission for the VSS server");
  }
  suspendRgbL1VssBackup();
  return enqueueRgbLifecycleOperation(async () => {
    const session = sessionRevision;
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const previous = stored[STORAGE_KEYS.PROTOCOLS]?.rgbL1 ?? {};
    const enabled = "enabled" in change ? change.enabled : previous.vssEnabled !== false;
    const url = serverUrl ?? previous.vssServerUrl;
    let storeId: string | null = null;
    let adapter: VssCapableAdapter | undefined;
    try {
      adapter = protocolManager.getAdapter("RGB_L1") as unknown as VssCapableAdapter;
    } catch {
      // A disconnected wallet uses the saved preference on its next connection.
    }
    const connected = adapter?.isConnected();
    const mnemonic = connected ? await getMnemonic() : null;
    try {
      if (connected && enabled) {
        if (!mnemonic) throw new Error("Unlock the wallet to configure its backup");
        storeId = await configureRgbL1VssBackup({
          protocolManager,
          mnemonic,
          network: previous.network || DEFAULT_RGB_L1_NETWORK,
          vssServerUrl: url,
          required: true,
        });
      } else if (connected) {
        await adapter?.disableVssBackup?.();
      }
      if (session !== sessionRevision) {
        throw new Error("Wallet session changed while updating backup settings");
      }
      await updateStoredProtocols((protocols) => {
        const next = { ...protocols.rgbL1, vssEnabled: enabled } as Record<string, unknown>;
        if (url) next.vssServerUrl = url;
        else delete next.vssServerUrl;
        if (storeId) next.vssStoreId = storeId;
        protocols.rgbL1 = next;
      });
    } catch (error) {
      // A rejected settings change leaves the previous preference in effect,
      // unless the wallet locked or reset in the meantime.
      if (connected && mnemonic && session === sessionRevision) {
        await configureRgbL1VssBackup({
          protocolManager,
          mnemonic,
          network: previous.network || DEFAULT_RGB_L1_NETWORK,
          vssServerUrl: previous.vssServerUrl,
          vssEnabled: previous.vssEnabled,
        });
      }
      throw error;
    }
    if (session !== sessionRevision) return;
    await chrome.storage.local.remove(STORAGE_KEYS.RGB_L1_VSS_LAST_BACKUP);
    if (!enabled) await setRetryAlarm(null);
    if (storeId) scheduleRgbL1VssBackup(protocolManager, "seedEmptyServer");
  });
}
