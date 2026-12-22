/**
 * Spark L1 Deposit Sweep
 *
 * Spark on-chain deposits (to the static address, or a single-use one issued
 * before receive moved to it) must be claimed AFTER the funding tx confirms.
 * The deposit screen polls
 * while it is open, but if the user navigates away before the tx confirms (L1
 * deposits need confirmations), nothing claims the deposit and the funds appear
 * stuck.
 *
 * This module runs a periodic background sweep — independent of any UI screen —
 * that claims confirmed-but-unclaimed deposits to the static address and every
 * previously-issued single-use address, so funds arrive even when the popup is
 * closed.
 *
 * Runs on a single chrome.alarms alarm. Safe across MV3 service-worker
 * restarts: the alarm is re-created on cold start and on SPARK (re)connect.
 */

import { log } from "@/lib/log";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";

export const SPARK_DEPOSIT_SWEEP_ALARM = "sparkDepositSweep";
const SWEEP_INTERVAL_MINUTES = 5;
/** Skip a sweep when one finished less than this long ago. */
const SWEEP_MIN_GAP_MS = 60_000;
const LAST_SWEEP_KEY = "sparkDepositSweep:lastRunAt";

/**
 * Create the periodic Spark deposit-sweep alarm.
 * Safe to call multiple times — an existing alarm is left alone.
 */
export async function startSparkDepositSweepAlarm(): Promise<void> {
  // chrome.alarms.create REPLACES an alarm of the same name, so re-creating it
  // on every service-worker cold start would restart the countdown each time —
  // and the sweep costs one `get_utxos_for_address` per unused deposit address,
  // a set that only grows. Keep whatever is already scheduled.
  if (await chrome.alarms.get(SPARK_DEPOSIT_SWEEP_ALARM)) return;
  chrome.alarms.create(SPARK_DEPOSIT_SWEEP_ALARM, {
    // Fire the first tick shortly after connect so a deposit that confirmed
    // while the SW was asleep is claimed promptly rather than after a full
    // interval. Use a small non-zero delay so it doesn't contend with the
    // rest of the connect/restore work.
    delayInMinutes: 1,
    periodInMinutes: SWEEP_INTERVAL_MINUTES,
  });
  log.info(`[SparkDepositSweep] Alarm started (every ${SWEEP_INTERVAL_MINUTES}m)`);
}

/**
 * Clear the Spark deposit-sweep alarm (e.g. on SPARK disconnect / lock).
 */
export function stopSparkDepositSweepAlarm(): void {
  chrome.alarms.clear(SPARK_DEPOSIT_SWEEP_ALARM);
  log.info("[SparkDepositSweep] Alarm stopped");
}

/**
 * Sweep confirmed-but-unclaimed Spark L1 deposits. Shared by the alarm tick and
 * the unlock path. Returns the number of newly-claimed deposits (0 when none /
 * not connected) so callers can decide whether to broadcast a balance update.
 */
export async function sweepSparkDeposits(protocolManager: ProtocolManager): Promise<number> {
  // Unlock, service-worker cold start and the alarm tick can all land within
  // seconds of each other, and each sweep is one request per unused deposit
  // address. Session storage (not module state) because the duplicates happen
  // precisely when the worker restarts.
  if (await sweptRecently()) return 0;

  let adapter;
  try {
    adapter = protocolManager.getAdapter("SPARK");
  } catch {
    return 0;
  }

  if (!adapter?.isConnected() || !adapter.sweepSparkL1Deposits) {
    return 0;
  }

  try {
    await markSwept();
    const result = await adapter.sweepSparkL1Deposits();
    if (result.errors.length > 0) {
      log.warn("[SparkDepositSweep] Sweep reported errors:", result.errors);
    }
    if (result.claimedTxids.length > 0) {
      log.info(`[SparkDepositSweep] Claimed ${result.claimedTxids.length} stuck L1 deposit(s)`);
    }
    return result.claimedTxids.length;
  } catch (err) {
    log.warn("[SparkDepositSweep] Sweep failed:", err);
    return 0;
  }
}

async function sweptRecently(): Promise<boolean> {
  try {
    const stored = await chrome.storage.session.get(LAST_SWEEP_KEY);
    const last = stored?.[LAST_SWEEP_KEY];
    return typeof last === "number" && Date.now() - last < SWEEP_MIN_GAP_MS;
  } catch {
    // Session storage unavailable — better to sweep than to skip silently.
    return false;
  }
}

async function markSwept(): Promise<void> {
  try {
    await chrome.storage.session.set({ [LAST_SWEEP_KEY]: Date.now() });
  } catch {
    // Non-fatal: the sweep still runs, it just isn't deduplicated.
  }
}
