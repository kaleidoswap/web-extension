/**
 * Arkade VTXO expiry guard
 *
 * Renewal needs the unlocked wallet, so this module keeps what a locked wallet
 * still needs to protect the user:
 * - a snapshot of spendable VTXOs and their expiry, written on every unlocked
 *   lifecycle tick;
 * - which VTXOs the delegator accepted, so each one is sent once;
 * - the last renewal and delegation failure, for the settings screen;
 * - an hourly sentinel alarm that survives lock and warns before VTXOs expire.
 *
 * Only outpoints, amounts and expiry times are stored; nothing here can spend.
 */

import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { arkadeClientManager } from "@/protocols/arkade/client-manager";
import { getArkadeLifecycleSettings } from "@/protocols/arkade/lifecycle-settings";
import { translateNotificationText } from "./notification-i18n";
import { createSerialQueue } from "@/lib/runtime/serial-queue";

export const VTXO_EXPIRY_SENTINEL_ALARM = "arkadeVtxoExpirySentinel";
const SENTINEL_PERIOD_MINUTES = 60;

const HOUR_MS = 3_600_000;
/** Warn at T-72h and T-24h; a delegated VTXO only at T-24h, when the delegator is late. */
const WARN_AT_MS = [72 * HOUR_MS, 24 * HOUR_MS] as const;
const DELEGATED_WARN_AT_MS = 24 * HOUR_MS;
/** Repeat a failure notification at most this often. */
const FAILURE_NOTIFY_INTERVAL_MS = 6 * HOUR_MS;
const SKIP_RETRY_MS = 24 * HOUR_MS;

export interface GuardedVtxo {
  outpoint: string;
  value: number;
  expiresAt: number;
}

export interface GuardFailure {
  at: number;
  message: string;
}

export interface VtxoGuardState {
  network: string;
  updatedAt: number;
  vtxos: GuardedVtxo[];
  /** The delegator `delegated` and `skipped` refer to; another one starts them over. */
  delegatorUrl?: string;
  /** Outpoints the delegator accepted. */
  delegated: string[];
  /**
   * Outpoints sent but neither accepted nor failed (not delegatable, e.g. a swap
   * lockup), with when. Retried after SKIP_RETRY_MS, since that depends on the
   * delegator's key.
   */
  skipped: Record<string, number>;
  /** `${outpoint}:${warnAtMs}` already notified. */
  warned: string[];
  renewalFailure?: GuardFailure;
  delegationFailure?: GuardFailure;
}

type VtxoLike = {
  txid?: unknown;
  vout?: unknown;
  value?: unknown;
  expiresAt?: unknown;
  virtualStatus?: { batchExpiry?: unknown };
};

export function vtxoOutpoint(vtxo: VtxoLike): string | null {
  return typeof vtxo.txid === "string" && typeof vtxo.vout === "number"
    ? `${vtxo.txid}:${vtxo.vout}`
    : null;
}

/** Absolute expiry in ms, or null when the server reports a block height. */
export function vtxoExpiryMs(vtxo: VtxoLike): number | null {
  const raw =
    vtxo.expiresAt instanceof Date
      ? vtxo.expiresAt.getTime()
      : (vtxo.expiresAt ?? vtxo.virtualStatus?.batchExpiry);
  // Servers mix block heights, seconds and milliseconds; only a plausible
  // wall-clock time in ms (after 2001) is trusted.
  return typeof raw === "number" && raw > 1e12 ? raw : null;
}

function emptyState(network: string): VtxoGuardState {
  return { network, updatedAt: 0, vtxos: [], delegated: [], skipped: {}, warned: [] };
}

export async function readVtxoGuardState(): Promise<VtxoGuardState | null> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.ARKADE_VTXO_GUARD);
  const state = stored[STORAGE_KEYS.ARKADE_VTXO_GUARD] as VtxoGuardState | undefined;
  if (!state || !Array.isArray(state.vtxos)) return null;
  if (!state.skipped || Array.isArray(state.skipped)) state.skipped = {};
  return state;
}

async function writeVtxoGuardState(state: VtxoGuardState): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.ARKADE_VTXO_GUARD]: state });
}

// Every read-modify-write of the stored state goes through this queue, so the
// lifecycle tick, an incoming payment and the sentinel never overwrite each
// other's update with a stale copy.
const serialized = createSerialQueue();

function updateVtxoGuardState(
  network: string,
  update: (state: VtxoGuardState) => void,
): Promise<VtxoGuardState> {
  return serialized(async () => {
    const current = await readVtxoGuardState();
    const state = current && current.network === network ? current : emptyState(network);
    update(state);
    await writeVtxoGuardState(state);
    return state;
  });
}

/** A VTXO amount in sats; the SDK may report it as a bigint. */
function vtxoValueSats(vtxo: VtxoLike): number | null {
  const value = typeof vtxo.value === "bigint" ? Number(vtxo.value) : vtxo.value;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function currentNetwork(): string {
  return arkadeClientManager.getConfig()?.network ?? "mainnet";
}

/** The delegator VTXOs are handed to now, or undefined when delegation is off. */
function currentDelegatorUrl(): string | undefined {
  const config = arkadeClientManager.getConfig();
  return config?.delegationEnabled && config.delegatorUrl ? config.delegatorUrl : undefined;
}

/** Delegation records only count for the delegator that made them. */
function delegationRecordsFor(state: VtxoGuardState, delegatorUrl: string | undefined): void {
  if (state.delegatorUrl === delegatorUrl) return;
  state.delegatorUrl = delegatorUrl;
  state.delegated = [];
  state.skipped = {};
}

/**
 * Store the spendable VTXOs and their expiry. Delegation, skip and warning
 * records for coins that are gone (spent, renewed) are dropped.
 */
export async function recordVtxoSnapshot(vtxos: VtxoLike[]): Promise<void> {
  const guarded: GuardedVtxo[] = [];
  // Every unspent coin keeps its delegation record, including one whose expiry
  // cannot be read (a block height); only the warnings need an expiry.
  const live = new Set<string>();
  for (const vtxo of vtxos) {
    const outpoint = vtxoOutpoint(vtxo);
    if (!outpoint) continue;
    live.add(outpoint);
    const expiresAt = vtxoExpiryMs(vtxo);
    const value = vtxoValueSats(vtxo);
    if (expiresAt === null) continue;
    if (value === null) {
      log.warn(`[VtxoGuard] Unreadable amount for ${outpoint}; warning without it`);
    }
    guarded.push({ outpoint, value: value ?? 0, expiresAt });
  }
  await updateVtxoGuardState(currentNetwork(), (state) => {
    delegationRecordsFor(state, currentDelegatorUrl());
    state.updatedAt = Date.now();
    state.vtxos = guarded;
    state.delegated = state.delegated.filter((o) => live.has(o));
    state.skipped = Object.fromEntries(Object.entries(state.skipped).filter(([o]) => live.has(o)));
    state.warned = state.warned.filter((key) => live.has(key.slice(0, key.lastIndexOf(":"))));
  });
}

/** VTXOs not yet sent to the delegator. */
export async function filterUndelegated<T extends VtxoLike>(vtxos: T[]): Promise<T[]> {
  const state = await readVtxoGuardState();
  if (!state || state.network !== currentNetwork()) return vtxos;
  if (state.delegatorUrl !== currentDelegatorUrl()) return vtxos;
  const now = Date.now();
  const recentlySkipped = Object.entries(state.skipped)
    .filter(([, at]) => now - at < SKIP_RETRY_MS)
    .map(([outpoint]) => outpoint);
  const handled = new Set([...state.delegated, ...recentlySkipped]);
  return vtxos.filter((v) => {
    const outpoint = vtxoOutpoint(v);
    return !outpoint || !handled.has(outpoint);
  });
}

type Outpoint = { txid: string; vout: number };

/** Record a delegate() result for the VTXOs that were sent. */
export async function recordDelegationResult(
  sent: VtxoLike[],
  result: { delegated: Outpoint[]; failed: { outpoints: Outpoint[]; error: unknown }[] },
): Promise<void> {
  const key = (o: Outpoint) => `${o.txid}:${o.vout}`;
  const delegated = new Set(result.delegated.map(key));
  const failed = new Set(result.failed.flatMap((f) => f.outpoints.map(key)));
  await updateVtxoGuardState(currentNetwork(), (state) => {
    delegationRecordsFor(state, currentDelegatorUrl());
    const accepted = new Set(state.delegated);
    const skipped = { ...state.skipped };
    for (const vtxo of sent) {
      const outpoint = vtxoOutpoint(vtxo);
      if (!outpoint) continue;
      if (delegated.has(outpoint)) {
        accepted.add(outpoint);
        delete skipped[outpoint];
      } else if (!failed.has(outpoint)) {
        skipped[outpoint] = Date.now();
      }
    }
    state.delegated = [...accepted];
    state.skipped = skipped;
    // A failure is recorded by the caller through recordGuardFailure, which also notifies.
    if (result.failed.length === 0) delete state.delegationFailure;
  });
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.slice(0, 200) || "Unknown error";
}

/**
 * Record a renewal or delegation failure and notify the user, at most once per
 * FAILURE_NOTIFY_INTERVAL_MS for the same kind.
 */
export async function recordGuardFailure(
  kind: "renewal" | "delegation",
  error: unknown,
): Promise<void> {
  const field = kind === "renewal" ? "renewalFailure" : "delegationFailure";
  let previous: GuardFailure | undefined;
  await updateVtxoGuardState(currentNetwork(), (state) => {
    previous = state[field];
    state[field] = { at: Date.now(), message: errorMessage(error) };
  });
  if (previous && Date.now() - previous.at < FAILURE_NOTIFY_INTERVAL_MS) return;
  await notify(
    kind === "renewal" ? "Arkade renewal failed" : "Arkade delegation failed",
    kind === "renewal"
      ? "Your VTXOs could not be renewed. Open the wallet to try again."
      : "Your VTXOs could not be handed to the renewal service. Open the wallet to try again.",
  );
}

export function clearGuardFailure(kind: "renewal" | "delegation"): Promise<void> {
  return serialized(async () => {
    const state = await readVtxoGuardState();
    const field = kind === "renewal" ? "renewalFailure" : "delegationFailure";
    if (!state?.[field]) return;
    delete state[field];
    await writeVtxoGuardState(state);
  });
}

/** Thresholds a VTXO has crossed and not yet been warned about. */
export function dueWarnings(
  vtxo: GuardedVtxo,
  delegated: boolean,
  warned: ReadonlySet<string>,
  now: number,
): number[] {
  const remaining = vtxo.expiresAt - now;
  const thresholds = delegated ? [DELEGATED_WARN_AT_MS] : [...WARN_AT_MS];
  return thresholds.filter((t) => remaining <= t && !warned.has(`${vtxo.outpoint}:${t}`));
}

/**
 * Sentinel tick. Runs whether or not the wallet is unlocked; while unlocked the
 * lifecycle alarm renews instead, so nothing is shown.
 */
export async function handleVtxoExpirySentinelAlarm(now = Date.now()): Promise<void> {
  if (arkadeClientManager.isInitialized()) return;
  const state = await readVtxoGuardState();
  if (!state || state.vtxos.length === 0) return;

  // Locked, so the engine config is gone: check the stored settings instead. A
  // delegator switched off or replaced since the coins were handed over does
  // not protect them.
  const settings = getArkadeLifecycleSettings({
    stored: await chrome.storage.local.get([
      STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
      STORAGE_KEYS.ARKADE_DELEGATOR_URL,
    ]),
    protocolConfig: { network: state.network },
  });
  const delegatorStillActive =
    settings.delegationEnabled &&
    !!state.delegatorUrl &&
    settings.delegatorUrl === state.delegatorUrl;
  const delegated = new Set(delegatorStillActive ? state.delegated : []);
  const warned = new Set(state.warned);
  const due: { vtxo: GuardedVtxo; keys: string[] }[] = [];
  for (const vtxo of state.vtxos) {
    const thresholds = dueWarnings(vtxo, delegated.has(vtxo.outpoint), warned, now);
    if (thresholds.length > 0) {
      due.push({ vtxo, keys: thresholds.map((t) => `${vtxo.outpoint}:${t}`) });
    }
  }
  if (due.length === 0) return;

  const sats = due.reduce((sum, d) => sum + d.vtxo.value, 0);
  const earliest = Math.min(...due.map((d) => d.vtxo.expiresAt));
  const hours = Math.max(0, Math.round((earliest - now) / HOUR_MS));
  // An amount that could not be read is left out rather than shown as 0 sats.
  const amountKnown = sats > 0 && due.every((d) => d.vtxo.value > 0);
  const vars = { sats: sats.toLocaleString(), hours };
  const shown =
    earliest <= now
      ? await notify(
          "Arkade funds expired",
          amountKnown
            ? "{{sats}} sats on Arkade have expired. Open the wallet to recover them."
            : "Your Arkade funds have expired. Open the wallet to recover them.",
          vars,
        )
      : await notify(
          "Arkade funds expire soon",
          amountKnown
            ? "{{sats}} sats on Arkade expire in {{hours}} h. Open the wallet to renew them."
            : "Your Arkade funds expire in {{hours}} h. Open the wallet to renew them.",
          vars,
        );
  if (!shown) return;

  // Re-read after the notification: a reset or a fresh snapshot may have
  // replaced the state meanwhile, and must not be overwritten with this copy.
  await serialized(async () => {
    const latest = await readVtxoGuardState();
    if (!latest || latest.network !== state.network) return;
    latest.warned = [...new Set([...latest.warned, ...due.flatMap((d) => d.keys)])];
    await writeVtxoGuardState(latest);
  });
}

async function notify(
  title: string,
  message: string,
  vars?: Record<string, string | number>,
): Promise<boolean> {
  try {
    await chrome.notifications.create({
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title: await translateNotificationText(title),
      message: await translateNotificationText(message, vars),
      priority: 2,
    });
    return true;
  } catch (error) {
    log.warn("[VtxoGuard] Notification failed:", (error as Error).message);
    return false;
  }
}

/** Arm the sentinel. Not cleared on lock: it exists to run while locked. */
export function startVtxoExpirySentinel(): void {
  chrome.alarms.create(VTXO_EXPIRY_SENTINEL_ALARM, { periodInMinutes: SENTINEL_PERIOD_MINUTES });
}

/** Re-arm after a browser restart, which may drop alarms. */
export async function restoreVtxoExpirySentinel(): Promise<void> {
  const state = await readVtxoGuardState().catch(() => null);
  if (!state || state.vtxos.length === 0) return;
  const existing = await chrome.alarms.get(VTXO_EXPIRY_SENTINEL_ALARM).catch(() => undefined);
  if (!existing) startVtxoExpirySentinel();
}

/**
 * Wallet reset: stop warning and forget the snapshot. Not used on an Arkade
 * disconnect, since the VTXOs keep expiring on the server.
 */
export async function clearVtxoExpiryGuard(): Promise<void> {
  await chrome.alarms.clear(VTXO_EXPIRY_SENTINEL_ALARM).catch(() => false);
  await serialized(() => chrome.storage.local.remove(STORAGE_KEYS.ARKADE_VTXO_GUARD)).catch(
    () => {},
  );
}
