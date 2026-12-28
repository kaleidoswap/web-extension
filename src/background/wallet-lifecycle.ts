import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { DEFAULT_PROTOCOL_STATUSES, type WalletStatePayload } from "@/lib/wallet/state";
import { DEFAULT_LOCK_TIMEOUT_MS } from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { log } from "@/lib/log";
import {
  clearWalletSession,
  ensureSessionHydrated,
  getSessionCacheEpoch,
  getWalletMnemonic,
  invalidateWalletSessionAuthorization,
  resetUnlockFailures,
  setUnlockingInProgress,
} from "./session";
import { broadcastWalletStateChanged } from "./wallet-state";
import { invalidateLiquidSyncWarningSession } from "./liquid-sync-warning";
import { stopVtxoLifecycleAlarm } from "./arkade-vtxo-lifecycle";
import { clearVtxoExpiryGuard } from "./arkade-vtxo-guard";
import { cancelAllPendingConfirmations } from "./confirmations";
import { stopBarkLifecycleAlarm } from "./bark-lifecycle";
import { stopSparkDepositSweepAlarm } from "./spark-deposit-sweep";
import { nip46Disconnect, nip46Suspend } from "@/protocols/nostr/nip46";
import { nwcCloseAll, nwcDisconnect, nwcGetConnections } from "@/protocols/nostr/nwc";
import { lightningLndService } from "./lightning-lnd";
import { lightningNwcService } from "./lightning-nwc";
import { invalidateDappWalletAuthority } from "./dapp-authority";

export const WALLET_AUTO_LOCK_ALARM = "walletAutoLock";
export type WalletLifecycleGeneration = number;

interface WalletLifecycleDeps {
  protocolManager: Pick<ProtocolManager, "disconnectAll">;
  ensureInitialized: () => Promise<void>;
  buildWalletStatePayload: () => WalletStatePayload;
  clearConfiguredState: () => void;
  /** Deletes wallet data kept outside chrome.storage (IndexedDB, Cache Storage, OPFS). */
  wipeWalletStores?: () => Promise<unknown>;
  /** Durably records that the stores must be wiped, before reset reports success. */
  markWalletStoresForWipe?: () => Promise<unknown>;
}

export function buildResetWalletState(): WalletStatePayload {
  return {
    walletStatus: "locked",
    protocols: { ...DEFAULT_PROTOCOL_STATUSES },
    rgbConfigured: false,
    rgbL1Configured: false,
    liquidConfigured: false,
    barkConfigured: false,
    activeProtocol: null,
  };
}

/** Owns lock/reset generations and waits for stale SDK work before final cleanup. */
export function createWalletLifecycle({
  protocolManager,
  ensureInitialized,
  buildWalletStatePayload,
  clearConfiguredState,
  wipeWalletStores,
  markWalletStoresForWipe,
}: WalletLifecycleDeps) {
  let walletLifecycleGeneration: WalletLifecycleGeneration = 0;
  let walletResetInFlight: Promise<{ success: true }> | null = null;
  let walletResetCleanupInFlight: Promise<void> | null = null;
  const walletLifecycleJobs = new Map<WalletLifecycleGeneration, Set<Promise<unknown>>>();

  function isWalletLifecycleCurrent(generation: WalletLifecycleGeneration): boolean {
    return (
      generation === walletLifecycleGeneration &&
      walletResetInFlight === null &&
      walletResetCleanupInFlight === null
    );
  }

  function trackWalletLifecycle<T>(
    generation: WalletLifecycleGeneration,
    promise: Promise<T>,
  ): Promise<T> {
    let jobs = walletLifecycleJobs.get(generation);
    if (!jobs) {
      jobs = new Set();
      walletLifecycleJobs.set(generation, jobs);
    }
    jobs.add(promise);

    const clearIfTracked = () => {
      const currentJobs = walletLifecycleJobs.get(generation);
      currentJobs?.delete(promise);
      if (currentJobs?.size === 0) {
        walletLifecycleJobs.delete(generation);
      }
    };
    // Observe both outcomes without creating an unhandled rejecting `finally()`
    // chain. The original promise remains available to its actual consumer.
    void promise.then(clearIfTracked, clearIfTracked);
    return promise;
  }

  async function awaitInvalidatedWalletLifecycles(
    currentGeneration: WalletLifecycleGeneration,
  ): Promise<void> {
    // Jobs normally cannot be added after invalidation because every continuation
    // checks ownership. Loop defensively so a job spawned in the same synchronous
    // turn is still included before reset's final teardown.
    for (;;) {
      const staleJobs = [...walletLifecycleJobs.entries()]
        .filter(([generation]) => generation < currentGeneration)
        .flatMap(([, jobs]) => [...jobs]);
      if (staleJobs.length === 0) return;
      await Promise.allSettled(staleJobs);
    }
  }

  /**
   * `forget` (reset) also deletes saved NWC connections and the NIP-46 session;
   * a lock only closes their listeners so unlock can reopen them.
   */
  async function teardownWalletBoundResources({ forget }: { forget: boolean }): Promise<void> {
    setUnlockingInProgress(false);
    stopVtxoLifecycleAlarm();
    stopBarkLifecycleAlarm();
    stopSparkDepositSweepAlarm();

    // Start secret/session and adapter cleanup before querying optional NWC
    // connections. A stalled NWC provider must not delay clearing the mnemonic.
    const teardownJobs = [
      clearWalletSession(),
      Promise.resolve().then(() => cancelAllPendingConfirmations()),
      Promise.resolve().then(() => invalidateLiquidSyncWarningSession()),
      Promise.resolve().then(() => protocolManager.disconnectAll()),
      Promise.resolve().then(async () => {
        // A lock keeps the signer's relay subscription: approved clients are
        // asked to wait for an unlock instead of getting no answer.
        if (forget) await nip46Disconnect();
        else await nip46Suspend();
      }),
      Promise.resolve().then(() => lightningNwcService.disconnect({ forget: false })),
      Promise.resolve().then(() => lightningLndService.disconnect({ forget: false })),
      Promise.resolve().then(() => nwcCloseAll()),
      // A lock keeps the expiry sentinel running; a reset forgets the wallet's VTXOs.
      ...(forget ? [Promise.resolve().then(() => clearVtxoExpiryGuard())] : []),
    ];
    const teardownResults = Promise.allSettled(teardownJobs);
    const nwcConnections = forget ? await nwcGetConnections().catch(() => []) : [];
    const [results, nwcResults] = await Promise.all([
      teardownResults,
      Promise.allSettled(nwcConnections.map((connection) => nwcDisconnect(connection.pubkey))),
    ]);
    // Since wallet-engine beta.66 `disconnectAll()` rejects with
    // `DISCONNECT_INCOMPLETE` when an adapter's teardown failed or timed out.
    // The session and mnemonic are cleared regardless (their own jobs above),
    // so the wallet still locks, but an adapter that would not let go is worth
    // a line in the log rather than a silent `allSettled`. Not retried: the
    // adapters that did tear down are already gone.
    for (const result of [...results, ...nwcResults]) {
      if (result.status === "rejected") {
        log.warn("[Background] Wallet teardown job failed:", result.reason);
      }
    }
  }

  let walletLockInFlight: Promise<WalletStatePayload> | null = null;

  /** Clear every wallet-bound capability, not only adapters that retain a mnemonic. */
  function lockWalletRuntime(): Promise<WalletStatePayload> {
    if (walletLockInFlight) return walletLockInFlight;
    // Invalidate any progressive unlock/connect continuations before the first
    // await so stale SDK work cannot publish an unlocked state after this lock.
    const lockGeneration = ++walletLifecycleGeneration;
    invalidateWalletSessionAuthorization();
    invalidateDappWalletAuthority();
    // Unlocks invalidated above can no longer cache a session, so any later
    // cacheSession() belongs to a fresh unlock.
    const lockCacheEpoch = getSessionCacheEpoch();
    const run = (async () => {
      let lockState: WalletStatePayload;
      try {
        await Promise.all([
          teardownWalletBoundResources({ forget: false }),
          Promise.resolve()
            .then(() => chrome.alarms.clear(WALLET_AUTO_LOCK_ALARM))
            .catch(() => {}),
        ]);
      } finally {
        // A third-party connect may ignore disconnect while its promise is
        // pending. Try teardown again after stale jobs settle, unless a fresh
        // unlock has established a session.
        void awaitInvalidatedWalletLifecycles(lockGeneration)
          .then(() => {
            if (
              isWalletLifecycleCurrent(lockGeneration) &&
              getSessionCacheEpoch() === lockCacheEpoch
            ) {
              return teardownWalletBoundResources({ forget: false });
            }
          })
          .catch((error) => log.warn("[Background] Final wallet teardown failed:", error));
        lockState = {
          ...buildWalletStatePayload(),
          walletStatus: "locked",
          protocols: { ...DEFAULT_PROTOCOL_STATUSES },
        };
        broadcastWalletStateChanged(lockState);
      }
      return lockState;
    })();
    walletLockInFlight = run;
    const release = () => {
      if (walletLockInFlight === run) walletLockInFlight = null;
    };
    void run.then(release, release);
    return run;
  }

  async function getWalletAutoLockDeadline(): Promise<number | null> {
    if (!getWalletMnemonic()) return null;
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.FIRST_TIME_SETUP,
      STORAGE_KEYS.LAST_ACTIVITY_TIME,
      STORAGE_KEYS.LOCK_TIMEOUT,
    ]);
    if (!stored[STORAGE_KEYS.FIRST_TIME_SETUP]) return null;
    const timeoutRaw = stored[STORAGE_KEYS.LOCK_TIMEOUT];
    const timeout = typeof timeoutRaw === "number" ? timeoutRaw : DEFAULT_LOCK_TIMEOUT_MS;
    if (!Number.isFinite(timeout) || timeout <= 0) return null;
    const activityRaw = stored[STORAGE_KEYS.LAST_ACTIVITY_TIME];
    // Fail CLOSED: missing/corrupt activity means the deadline is already due —
    // defaulting to "active now" would grant a fresh full timeout window.
    const lastActivity =
      typeof activityRaw === "number" && Number.isFinite(activityRaw) ? activityRaw : 0;
    return lastActivity + timeout;
  }

  async function scheduleWalletAutoLock(): Promise<void> {
    const deadline = await getWalletAutoLockDeadline();
    if (deadline === null) {
      try {
        await chrome.alarms.clear(WALLET_AUTO_LOCK_ALARM);
      } catch {
        /* alarm may not exist */
      }
      return;
    }
    chrome.alarms.create(WALLET_AUTO_LOCK_ALARM, { when: Math.max(Date.now(), deadline) });
  }

  /** Returns true when this call expired and locked the active wallet session. */
  async function enforceWalletAutoLock(): Promise<boolean> {
    const deadline = await getWalletAutoLockDeadline();
    if (deadline === null) {
      try {
        await chrome.alarms.clear(WALLET_AUTO_LOCK_ALARM);
      } catch {
        /* alarm may not exist */
      }
      return false;
    }
    if (Date.now() < deadline) {
      chrome.alarms.create(WALLET_AUTO_LOCK_ALARM, { when: deadline });
      return false;
    }
    await lockWalletRuntime();
    return true;
  }

  async function markWalletActive(): Promise<void> {
    await chrome.storage.local.set({ [STORAGE_KEYS.LAST_ACTIVITY_TIME]: Date.now() });
    await scheduleWalletAutoLock();
  }

  class WalletStoreWipeError extends Error {}
  let walletStoreWipeFailed = false;
  let walletStoreWipeRetry: Promise<boolean> | null = null;
  let retryCleanup: (() => Promise<void>) | undefined;

  async function wipeStoresOrThrow(): Promise<void> {
    if (!wipeWalletStores) return;
    let lastError: unknown;
    for (const delayMs of [0, 500, 1_500]) {
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        await wipeWalletStores();
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw new WalletStoreWipeError("Deleting the wallet stores failed", { cause: lastError });
  }

  function trackWalletCleanup(cleanupPromise: Promise<void>, retry: () => Promise<void>): void {
    walletResetCleanupInFlight = cleanupPromise;
    void cleanupPromise.then(
      () => {
        if (walletResetCleanupInFlight === cleanupPromise) {
          walletResetCleanupInFlight = null;
          walletStoreWipeFailed = false;
          retryCleanup = undefined;
        }
      },
      (error) => {
        if (walletResetCleanupInFlight === cleanupPromise) {
          walletStoreWipeFailed = true;
          retryCleanup =
            error instanceof WalletStoreWipeError
              ? async () => {
                  await wipeWalletStores?.();
                }
              : retry;
        }
        log.error("[Background] Wallet reset cleanup failed:", error);
      },
    );
  }

  async function runBounded(step: Promise<void>, timeoutMs: number, label: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        step,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            log.warn(`[Background] Wallet reset step "${label}" timed out after ${timeoutMs}ms`);
            resolve();
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function startWalletResetCleanup(currentGeneration: WalletLifecycleGeneration): void {
    if (walletResetCleanupInFlight) return;

    // Reset must not wait forever for a third-party SDK call that cannot be
    // cancelled. Keep cleanup owned in the background: stale work is quarantined
    // immediately, then bounded teardown/drain steps run before wiping stores so
    // a hung adapter or stale RPC can never leave resetInProgress stuck forever.
    const cleanup = async () => {
      await runBounded(teardownWalletBoundResources({ forget: true }), 8_000, "initial teardown");
      await runBounded(
        awaitInvalidatedWalletLifecycles(currentGeneration),
        5_000,
        "stale lifecycle drain",
      );
      await runBounded(teardownWalletBoundResources({ forget: true }), 5_000, "final teardown");
      // Last, once nothing holds the old wallet open; the reset stays in
      // progress until it is done, so no new wallet opens over it.
      await wipeStoresOrThrow();
      log.clear();
    };
    trackWalletCleanup(cleanup(), cleanup);
  }

  /**
   * Startup guard: finishes a store wipe that a reset recorded but did not
   * complete (it failed, or the worker restarted), before any wallet can open
   * the old stores.
   */
  function wipeOrphanedWalletStores(wipePending: () => Promise<boolean>): Promise<void> {
    if (!wipeWalletStores || walletResetCleanupInFlight) return Promise.resolve();
    const check = async () => {
      if (!(await wipePending().catch(() => false))) return;
      await wipeStoresOrThrow();
    };
    const pending = check();
    trackWalletCleanup(pending, check);
    return pending.catch(() => undefined);
  }

  /** Retries a failed store wipe once; resolves true when the reset is complete. */
  function retryFailedStoreWipe(): Promise<boolean> {
    if (!walletStoreWipeFailed) return Promise.resolve(walletResetCleanupInFlight === null);
    walletStoreWipeRetry ??= (async () => {
      try {
        await retryCleanup?.();
        walletStoreWipeFailed = false;
        walletResetCleanupInFlight = null;
        retryCleanup = undefined;
        return true;
      } catch (error) {
        log.error("[Background] Retrying the wallet store wipe failed:", error);
        return false;
      } finally {
        walletStoreWipeRetry = null;
      }
    })();
    return walletStoreWipeRetry;
  }

  function resetWalletLifecycle(): Promise<{ success: true }> {
    if (walletResetInFlight) return walletResetInFlight;
    if (walletResetCleanupInFlight && (!walletStoreWipeFailed || walletStoreWipeRetry)) {
      return Promise.resolve({ success: true });
    }
    if (walletStoreWipeFailed) {
      walletResetCleanupInFlight = null;
      walletStoreWipeFailed = false;
      retryCleanup = undefined;
    }

    // Ownership changes synchronously, before any reset await or teardown. Every
    // old unlock or alarm continuation now observes itself as stale.
    const currentGeneration = ++walletLifecycleGeneration;
    invalidateWalletSessionAuthorization();
    invalidateDappWalletAuthority();
    setUnlockingInProgress(false);
    resetUnlockFailures();

    const resetPromise = Promise.resolve().then(async () => {
      await ensureInitialized();
      await ensureSessionHydrated();
      await markWalletStoresForWipe?.().catch((error) =>
        log.error("[Background] Recording the pending store wipe failed:", error),
      );

      startWalletResetCleanup(currentGeneration);

      clearConfiguredState();

      const resetState = buildResetWalletState();
      broadcastWalletStateChanged(resetState);
      return { success: true as const };
    });

    walletResetInFlight = resetPromise;
    const clearIfCurrent = () => {
      if (walletResetInFlight === resetPromise) {
        walletResetInFlight = null;
      }
    };
    void resetPromise.then(clearIfCurrent, clearIfCurrent);
    return resetPromise;
  }

  return {
    get lockInProgress() {
      return walletLockInFlight !== null;
    },
    /** Resolves once no lock is still tearing the wallet down. */
    whenLockSettled(): Promise<void> {
      return (walletLockInFlight ?? Promise.resolve()).then(
        () => undefined,
        () => undefined,
      );
    },
    get generation() {
      return walletLifecycleGeneration;
    },
    get resetInProgress() {
      return walletResetInFlight !== null || walletResetCleanupInFlight !== null;
    },
    /** True when a reset could not delete the old wallet's stores. */
    get resetFailed() {
      return walletStoreWipeFailed;
    },
    wipeOrphanedWalletStores,
    retryFailedStoreWipe,
    isWalletLifecycleCurrent,
    trackWalletLifecycle,
    lockWalletRuntime,
    resetWalletLifecycle,
    scheduleWalletAutoLock,
    enforceWalletAutoLock,
    markWalletActive,
  };
}
