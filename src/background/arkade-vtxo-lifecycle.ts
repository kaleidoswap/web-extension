/**
 * Arkade VTXO Lifecycle Manager
 *
 * Unified periodic handler for:
 * - VTXO auto-renewal: renews VTXOs approaching expiry
 * - Orphan VTXO recovery: detects recoverable (swept/expired) VTXOs
 * - Boarding UTXO expiry detection: detects expired boarding UTXOs
 * - VTXO delegation: delegates VTXOs when delegation is enabled
 *
 * Runs on a single chrome.alarms alarm every 15 minutes, while the wallet is
 * unlocked. What a locked wallet still needs lives in arkade-vtxo-guard.
 */

import { canSpendOffchain, type VirtualCoin } from "@arkade-os/sdk";
import { log } from "@/lib/log";
import { arkadeClientManager } from "@/protocols/arkade/client-manager";
import { translateNotificationText } from "./notification-i18n";
import {
  clearGuardFailure,
  filterUndelegated,
  recordDelegationResult,
  recordGuardFailure,
  recordVtxoSnapshot,
  startVtxoExpirySentinel,
} from "./arkade-vtxo-guard";

// Derived from the engine's arkade client-manager so the extension carries no
// direct @arkade-os/sdk type dependency (black-box: all wallet code is in the engine).
type VtxoManager = NonNullable<ReturnType<typeof arkadeClientManager.getVtxoManager>>;

export const VTXO_LIFECYCLE_ALARM = "arkadeVtxoLifecycle";
const LIFECYCLE_INTERVAL_MINUTES = 15;

/**
 * Create the periodic VTXO lifecycle alarm.
 * Safe to call multiple times — chrome.alarms deduplicates by name.
 */
export function startVtxoLifecycleAlarm(): void {
  chrome.alarms.create(VTXO_LIFECYCLE_ALARM, {
    // delayInMinutes: 0 fires the first tick immediately so VTXOs approaching
    // expiry at connect-time are not left unrenewed for a full 15-minute period.
    delayInMinutes: 0,
    periodInMinutes: LIFECYCLE_INTERVAL_MINUTES,
  });
  startVtxoExpirySentinel();
  log.info(`[VtxoLifecycle] Alarm started (every ${LIFECYCLE_INTERVAL_MINUTES}m)`);
}

/**
 * Clear the VTXO lifecycle alarm (e.g. on Arkade disconnect).
 */
export function stopVtxoLifecycleAlarm(): void {
  chrome.alarms.clear(VTXO_LIFECYCLE_ALARM);
  log.info("[VtxoLifecycle] Alarm stopped");
}

/**
 * Main lifecycle handler — called by chrome.alarms.onAlarm.
 * Runs all VTXO health checks sequentially to avoid contention.
 */
export async function handleVtxoLifecycleAlarm(): Promise<void> {
  if (!arkadeClientManager.isInitialized()) {
    log.info("[VtxoLifecycle] Skipping — wallet not initialized");
    return;
  }

  let vtxoManager: VtxoManager;
  try {
    vtxoManager = arkadeClientManager.getVtxoManager();
  } catch {
    log.info("[VtxoLifecycle] Skipping — VtxoManager not available");
    return;
  }

  log.info("[VtxoLifecycle] Running lifecycle checks...");

  // 1. Auto-renewal: renew VTXOs approaching expiry
  await checkAndRenewVtxos(vtxoManager);

  // 2. Orphan recovery: detect recoverable VTXOs
  await checkOrphanVtxos(vtxoManager);

  // 3. Boarding UTXO expiry: detect expired boarding UTXOs
  await checkExpiredBoardingUtxos(vtxoManager);

  // 4. Delegation: delegate VTXOs if enabled
  await delegateNewVtxos();

  // 5. Expiry snapshot for the sentinel that runs while locked
  await snapshotVtxoExpiries();

  log.info("[VtxoLifecycle] Lifecycle checks complete");
}

// ---------------------------------------------------------------------------
// VTXO Auto-Renewal
// ---------------------------------------------------------------------------

async function checkAndRenewVtxos(vtxoManager: VtxoManager): Promise<void> {
  try {
    const expiringVtxos = await vtxoManager.getExpiringVtxos();
    if (expiringVtxos.length === 0) {
      return;
    }

    log.info(`[VtxoLifecycle] Found ${expiringVtxos.length} expiring VTXOs — renewing...`);

    const txid = await vtxoManager.renewVtxos((event) => {
      log.info("[VtxoLifecycle] Renewal event:", event.type);
    });

    log.info(`[VtxoLifecycle] VTXOs renewed successfully: ${txid}`);
    await clearGuardFailure("renewal").catch(() => {});

    try {
      await chrome.notifications.create({
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon128.png"),
        title: await translateNotificationText("VTXOs Renewed"),
        message: await translateNotificationText(
          "{{count}} expiring VTXO(s) renewed successfully",
          {
            count: expiringVtxos.length,
          },
        ),
      });
    } catch (e) {
      log.warn("[VtxoLifecycle] Notification failed:", (e as Error).message);
    }

    broadcastBalanceChanged();
  } catch (err) {
    log.warn("[VtxoLifecycle] VTXO renewal failed:", err);
    await recordGuardFailure("renewal", err).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Orphan VTXO Recovery Detection
// ---------------------------------------------------------------------------

async function checkOrphanVtxos(vtxoManager: VtxoManager): Promise<void> {
  try {
    const balance = await vtxoManager.getRecoverableBalance();
    const { recoverable, vtxoCount } = balance;

    if (recoverable > 0n) {
      log.info(`[VtxoLifecycle] ${vtxoCount} recoverable VTXOs (${recoverable} sats)`);
    }
  } catch (err) {
    log.warn("[VtxoLifecycle] Orphan VTXO check failed:", err);
  }
}

// Note: recoverable balance is queried on-demand by ArkadeOrphanBanner via
// ARK_GET_RECOVERABLE_BALANCE.

// ---------------------------------------------------------------------------
// Boarding UTXO Expiry Detection
// ---------------------------------------------------------------------------

async function checkExpiredBoardingUtxos(vtxoManager: VtxoManager): Promise<void> {
  try {
    const expiredUtxos = await vtxoManager.getExpiredBoardingUtxos();

    // Note: expired boarding state is queried on-demand by ArkadeOnboardBanner
    // via ARK_GET_EXPIRED_BOARDING_UTXOS.

    if (expiredUtxos.length > 0) {
      log.info(`[VtxoLifecycle] ${expiredUtxos.length} expired boarding UTXO(s) detected`);
    }
  } catch (err) {
    log.warn("[VtxoLifecycle] Boarding UTXO expiry check failed:", err);
  }
}

// ---------------------------------------------------------------------------
// VTXO Delegation
// ---------------------------------------------------------------------------

/** Send VTXOs the delegator has not seen yet. */
async function delegateNewVtxos(): Promise<void> {
  if (!arkadeClientManager.isInitialized()) return;
  try {
    const config = arkadeClientManager.getConfig();
    if (!config?.delegationEnabled || !config?.delegatorUrl) {
      return;
    }

    const wallet = arkadeClientManager.getWallet();
    const delegatorManager = await wallet.getDelegateManager();
    if (!delegatorManager) {
      return;
    }

    const spendable = await filterUndelegated(delegatableVtxos(await wallet.getVtxos()));

    if (spendable.length === 0) {
      return;
    }

    const ownAddress = await wallet.getAddress();
    // ExtendedVirtualCoin carries all ContractVtxo fields at runtime;
    // the SDK populates contractScript on delegation-eligible VTXOs.
    const result = await delegatorManager.delegate(
      spendable as unknown as Parameters<typeof delegatorManager.delegate>[0],
      ownAddress,
    );

    await recordDelegationResult(spendable, result);
    if (result.delegated.length > 0) {
      log.info(`[VtxoLifecycle] Delegated ${result.delegated.length} VTXOs`);
    }
    if (result.failed.length > 0) {
      log.warn(`[VtxoLifecycle] Failed to delegate ${result.failed.length} VTXO batches`);
      await recordGuardFailure("delegation", result.failed[0].error);
    }
  } catch (err) {
    log.warn("[VtxoLifecycle] Delegation check failed:", err);
    await recordGuardFailure("delegation", err).catch(() => {});
  }
}

/**
 * After incoming funds: delegate the new coins and refresh the expiry snapshot
 * now, since the wallet may lock before the next 15-minute tick.
 */
export async function guardIncomingVtxos(): Promise<void> {
  if (!arkadeClientManager.isInitialized()) return;
  await delegateNewVtxos();
  await snapshotVtxoExpiries();
}

async function snapshotVtxoExpiries(): Promise<void> {
  try {
    const vtxos = await arkadeClientManager.getWallet().getVtxos();
    await recordVtxoSnapshot(vtxos.filter((v) => !v.isSpent));
  } catch (err) {
    log.warn("[VtxoLifecycle] Expiry snapshot failed:", err);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The VTXOs the wallet could spend offchain now, which a delegator can renew. */
export function delegatableVtxos<T extends VirtualCoin>(vtxos: readonly T[]): T[] {
  const now = { timestamp: new Date() };
  return vtxos.filter((vtxo) => canSpendOffchain(vtxo, now));
}

function broadcastBalanceChanged(): void {
  void chrome.runtime
    .sendMessage({ action: "ARKADE_BALANCE_CHANGED", data: { source: "vtxo-lifecycle" } })
    .catch(() => {}); // popup may not be open
}
