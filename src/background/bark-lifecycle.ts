/**
 * Bark lifecycle manager.
 *
 * bark's own background daemon (`runDaemon`) drives mailbox messages, round
 * events and periodic sync from a loop that never returns — an MV3 service
 * worker cannot host that, so the wallet opens with the daemon off and this
 * alarm is what replaces it:
 *
 * - `sync()` + `maintenance()`: pick up incoming arkoor payments, settle
 *   claimable Lightning receives.
 * - `progressPendingRounds()`: a round joined before an eviction survives in
 *   IndexedDB, and its VTXO reads as `pendingInRound` — spendable balance
 *   drops to zero — until something pushes it along. Verified on signet: a
 *   wallet killed mid-round recovered the full balance on the first tick after
 *   the round started.
 * - refresh via `refreshVtxosDelegated`: hands the round to the server, so a
 *   VTXO nearing expiry is renewed whether or not this worker is alive when
 *   the round runs.
 *
 * Runs every 15 minutes, matching the Arkade lifecycle alarm. The signet
 * server's VTXO lifetime is 144 blocks (~1 day), so a wallet that goes a week
 * without opening still gets renewed as long as the browser runs the alarm.
 */

import { log } from "@/lib/log";
import { barkClientManager } from "@kaleidoswap/wallet-engine/adapters/bark";

export const BARK_LIFECYCLE_ALARM = "barkLifecycle";
const LIFECYCLE_INTERVAL_MINUTES = 15;

export function startBarkLifecycleAlarm(): void {
  chrome.alarms.create(BARK_LIFECYCLE_ALARM, {
    // Fire immediately so a round left pending by the last eviction is pushed
    // along at connect time rather than a quarter of an hour later.
    delayInMinutes: 0,
    periodInMinutes: LIFECYCLE_INTERVAL_MINUTES,
  });
  log.info(`[BarkLifecycle] Alarm started (every ${LIFECYCLE_INTERVAL_MINUTES}m)`);
}

export function stopBarkLifecycleAlarm(): void {
  chrome.alarms.clear(BARK_LIFECYCLE_ALARM);
  log.info("[BarkLifecycle] Alarm stopped");
}

export async function handleBarkLifecycleAlarm(): Promise<void> {
  if (!barkClientManager.isInitialized()) {
    log.info("[BarkLifecycle] Skipping — bark wallet not initialized");
    return;
  }

  try {
    const report = await barkClientManager.runMaintenance();
    log.info(
      "[BarkLifecycle] sync+maintenance %dms, refreshed %d, pending rounds %d, claimable exits %d",
      report.syncedMs,
      report.refreshed.length,
      report.pendingRounds,
      report.claimableExits,
    );
  } catch (error) {
    // Never throw from an alarm: the next tick retries, and an unreachable
    // Bark server is the expected failure here.
    log.warn("[BarkLifecycle] Maintenance failed:", error);
  }
}
