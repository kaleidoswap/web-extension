/**
 * Background Service Worker - Multi-Protocol Version
 * Uses the new protocol adapter architecture
 */

import { resolveRgbL1BfaOptions } from "@/background/rgb-l1-evm-chains";
import { isSiteWalletProtocol } from "@/background/site-wallet";
import {
  completeStoreWipe,
  isStoreWipePending,
  markStoreWipePending,
} from "@/background/rgb-l1-reset";
import "./background/install-websocket-guard";
import {
  createWalletLifecycle,
  buildResetWalletState,
  WALLET_AUTO_LOCK_ALARM,
  type WalletLifecycleGeneration,
} from "./background/wallet-lifecycle";
import { ProtocolManager } from "./protocols/manager/ProtocolManager";
import type { ProtocolConfig } from "@/protocols/base/IProtocolAdapter";
import { verifyLnMessage } from "@/lib/wallet/ln-message-sign";
import {
  LazyArkadeAdapter,
  LazyBarkAdapter,
  LazyRgbAdapter,
  LazyRgbL1Adapter,
  LazySparkAdapter,
  LazyLiquidAdapter,
} from "@/protocols/base/LazyProtocolAdapters";
import {
  BARK_LIFECYCLE_ALARM,
  handleBarkLifecycleAlarm,
  startBarkLifecycleAlarm,
} from "@/background/bark-lifecycle";
import { log } from "@/lib/log";
import { parkPendingUri } from "@/lib/transfers/pending-uri";
import {
  checkName as kaleidoswapMeCheck,
  claimHandle as kaleidoswapMeClaim,
  getStoredHandle as kaleidoswapMeGetHandle,
  refreshTarget as kaleidoswapMeRefreshTarget,
  releaseHandle as kaleidoswapMeRelease,
  lookupHandleByIdentity as kaleidoswapMeLookup,
  syncHandleNostrPubkey as kaleidoswapMeSyncNostrPubkey,
} from "@/lib/kaleidoswap-me";
import { isBackgroundAction, type BackgroundRequest } from "@/protocols/types/messages";
import { validateBackgroundPayload } from "@/protocols/types/messages-schema";
import { ProtocolError, ProtocolType } from "./protocols/types/base";
import type { SparkConfig } from "./protocols/types/spark";
import type { ArkadeConfig } from "./protocols/types/arkade";
import {
  getArkadeLifecycleSettings,
  sanitizeArkadeWalletMode,
} from "@/protocols/arkade/lifecycle-settings";
import { fetchPrices, seedCacheFromStorage } from "@/lib/assets/price-service";
import type { MiddlewareDeps } from "./background/middleware";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { updateStoredProtocols } from "@/background/stored-protocols";
import {
  RGB_VSS_RETRY_ALARM,
  configureRgbL1VssBackup,
  handleRgbVssRetryAlarm,
  updateRgbL1VssSettings,
} from "@/background/vss";
import { installOrchestraOriginRule } from "@/background/orchestra-origin";
import { runStorageMigrations } from "@/lib/runtime/storage-migrations";
import { getNwcIssuedInvoices } from "@/protocols/nostr/nwc-invoices";
import { initEnginePlatform } from "@/lib/runtime/engine-platform";
import { registerAndSealWdkModules } from "@/background/wdk-modules";
import { POPUP_VIEW_URL } from "@/lib/runtime/view-context";
import {
  DEFAULT_ARKADE_SERVER_URL,
  DEFAULT_MAKER_URL,
  DEFAULT_RGB_L1_NETWORK,
  DEFAULT_LIQUID_NETWORK,
  getDefaultRgbL1Indexer,
  getDefaultRgbL1Proxy,
  resolveLiquidSync,
  resolveArkadeConnectTarget,
} from "./lib/config";
import { isOptionalAccountEnabled, sanitizeStoredProtocolConfigs } from "@/lib/wallet/networks";
import { trackSiteWalletRestore } from "@/background/site-wallet-restore";
import {
  verifyPasswordArgon2,
  deriveEncryptionKey,
  decryptData,
  computeMnemonicFingerprint,
} from "@/lib/wallet/crypto";
import type { WalletStatePayload } from "@/lib/wallet/state";
import {
  cacheSession,
  ensureSessionHydrated,
  getNostrIdentitySecret,
  isNostrIdentityRemovedInSession,
  getSessionMnemonic,
  getUnlockBackoffRemainingMs,
  hydrateUnlockThrottle,
  getWalletMnemonic,
  isUnlockingInProgress,
  recordUnlockFailure,
  resetUnlockFailures,
  restoreWalletMnemonicFromSession,
  setNostrIdentitySecret,
  setNostrIdentityRemovedInSession,
  setUnlockingInProgress,
  setWalletMnemonic,
} from "./background/session";
import {
  buildWalletStatePayload as buildWalletStatePayloadFromManager,
  broadcastWalletStateChanged,
} from "./background/wallet-state";
import {
  clearRgbConfigWithStorage,
  connectProtocolWithStorage,
  connectProtocolWithStorageInternal,
  disconnectProtocolWithStorage,
  saveActiveProtocol,
  updateArkadeLifecycleSettingsWithStorage,
  updateArkadeWalletModeWithStorage,
  updateProtocolNetworkWithStorage,
} from "./background/protocol-storage";
import { connectLiquidAfterUnlock } from "./background/liquid-unlock";
import { providerRequestErrorCode } from "./background/provider-errors";
import { activeNostrPubkey, nostrAccountRemovedError } from "./background/nostr-messages";
import { settleUnboundNostrConsents } from "./background/permission-store";
import { enqueueRgbLifecycleOperation } from "@/background/rgb-lifecycle-queue";
import { repairRgbL1Store } from "@/background/rgb-l1-repair";
import { isNewMainnetAck, reopenRgbL1AfterMainnetAck } from "@/background/rgb-l1-mainnet-ack";
import {
  continueWithOutdatedRgbL1,
  startNewRgbL1Wallet,
  replaceRgbL1CloudBackup,
  restoreRgbL1Backup,
  restoreRgbL1Copy,
} from "@/background/rgb-l1-recovery";
import {
  ensureAdapterConnected as ensureAdapterConnectedWithSession,
  ensureArkadeConnected as ensureArkadeConnectedWithSession,
  connectRgbFamilyAfterUnlock,
  initializeProtocolsFromStorage,
  isWalletLocked,
  scheduleProtocolRetry as scheduleProtocolRetryWithSession,
  startArkadeIncomingFundsListener,
  trackConnectInFlight,
} from "./background/accounts";
import { resetRgbClientForReconnect } from "@/background/rgb-ln-http-connect";
import {
  createBackgroundMessageHandlers,
  getWebAppSenderContext,
  showUserConfirmationDetailed,
  hasPendingConfirmations,
  setConfirmationSlowPathCompleter,
} from "./background/messages";
import {
  clearImportedNostrIdentity,
  clearNostrIdentityRemoved,
  isNostrIdentityRemoved,
  loadImportedNostrIdentitySecret,
  saveImportedNostrIdentity,
} from "./protocols/nostr/identity-store";
import {
  importNostrPrivateKey,
  resolveActiveNostrKeys,
  resolveNostrKeysFromWalletSecret,
} from "./protocols/nostr/nostr";
import { runTestFaucetDrip } from "./background/test-faucet";
import {
  hasLiveNwcSubscriptions,
  nwcConnect,
  nwcDisconnect,
  nwcGetConnections,
  nwcUpdateConnection,
  nwcRestoreConnections,
} from "./protocols/nostr/nwc";
import { getNostrDappActivity } from "./protocols/nostr/dapp-activity";
import { invalidateDappWalletAuthority, type DappAuthority } from "./background/dapp-authority";
import {
  nip46Generate,
  nip46Disconnect,
  nip46DisconnectIfSignerChanged,
  nip46RevokeClient,
  nip46GetSession,
  nip46Restore,
  nip46CompletePendingRequest,
  handleNip46HealthAlarm,
  NIP46_HEALTH_ALARM,
} from "./protocols/nostr/nip46";
import {
  handleAssetMessage,
  refreshRgbL1,
  refreshRgbLn,
  UNHANDLED_ASSET_MESSAGE,
} from "./background/assets";
import {
  resolveLnurlAuth,
  performLnurlAuth,
  resolveLnurlWithdraw,
  requestLnurlWithdraw,
} from "@/lib/transfers/lnurl";
import { deriveLnurlAuthKey } from "@/lib/wallet/lnurl-auth-key";
import { hexToBytes } from "@noble/hashes/utils.js";
import { handleRouteMessage, UNHANDLED_ROUTE_MESSAGE } from "./background/routes";
import { fundArkadeIntentsSend, quoteArkadeIntentsSend } from "./background/arkade-intents-send";
import {
  arkadeIntentsSendOutcome,
  listArkadeIntentsLockups,
} from "./background/arkade-intents-swaps";
import {
  handleVtxoLifecycleAlarm,
  startVtxoLifecycleAlarm,
  stopVtxoLifecycleAlarm,
} from "./background/arkade-vtxo-lifecycle";
import {
  handleVtxoExpirySentinelAlarm,
  restoreVtxoExpirySentinel,
  VTXO_EXPIRY_SENTINEL_ALARM,
} from "./background/arkade-vtxo-guard";
import {
  ARKADE_INTENTS_ALARM,
  ensureArkadeIntentsInitialized,
  handleArkadeIntentsAlarm,
  hasPendingIntents,
  startArkadeIntentsAlarm,
} from "./background/arkade-intents";
import {
  SPARK_DEPOSIT_SWEEP_ALARM,
  startSparkDepositSweepAlarm,
  sweepSparkDeposits,
} from "./background/spark-deposit-sweep";
import { RGB_DAPP_EVENTS_ALARM, handleRgbDappEventsAlarm } from "./background/rgb-dapp-events";
import {
  RGB_PENDING_SENDS_ALARM,
  handleRgbPendingSendsAlarm,
  startRgbPendingSendsAlarm,
} from "./background/rgb-pending-sends";
import {
  MAKER_V2_WATCH_ALARM,
  ensureMakerV2WatchAlarm,
  handleMakerV2WatchAlarm,
  makerV2SettleDeps,
  scanMakerV2RefundsAfterUnlock,
  type ArkadeLightningPayments,
} from "./background/maker-v2-settle";
import {
  isExtensionInternalSender,
  requiresExtensionInternalSender,
} from "./background/sender-guards";
import {
  buildCrashReport,
  isCrashReportingEnabledSync,
  watchCrashReportingPref,
  sendReport,
} from "@/lib/crash-reporter";
import {
  LightningNwcError,
  lightningNwcService,
  type LightningNwcBalanceView,
  type LightningNwcCreatedInvoiceView,
  type LightningNwcHistoryItem,
  type LightningNwcHistoryView,
  type LightningNwcInvoiceView,
  type LightningNwcPaymentView,
} from "@/background/lightning-nwc";
import { LightningLndError, lightningLndService } from "@/background/lightning-lnd";
import { recordExtensionUpdate } from "@/lib/whats-new";
import {
  assertExternalLightningNodeSelected,
  enqueueExternalLightningNodeOperation,
  getExternalLightningNodeState,
  setExternalLightningNodeSelection,
  switchExternalLightningNode,
  type ExternalLightningNode,
} from "@/background/external-lightning-node";

// ============================================================================
// Initialize Protocol Manager
// ============================================================================

// ============================================================================
// In-memory wallet state
// ============================================================================

let rgbConfiguredCache = false;
// RGB-L1 is "configured" whenever the wallet's RGB mode is node-less L1 (the
// default) — mutually exclusive with the RLN node. Tracked so the wallet-state
// payload can report `rgbL1Configured` even while L1 is configured-but-offline.
let rgbL1ConfiguredCache = false;
// Liquid remains configured when its saved opt-in exists even if an unlock or
// provider connection attempt fails. Keep this distinct from adapter connectivity.
let liquidConfiguredCache = false;
// Spark and Arkade connect on unlock unless the user turned them off.
let sparkEnabledCache = true;
let arkadeEnabledCache = true;
const ARKADE_VTXO_LIFECYCLE_ALARM = "arkadeVtxoLifecycle";

// Inject the extension's platform (chrome.storage-backed IStorageProvider +
// runtime + logger) into the wallet-engine BEFORE any engine wallet op. Without
// this the engine's persisted state (e.g. the Spark token send-outbox) silently
// falls back to in-memory and is lost on service-worker restart.
initEnginePlatform();
registerAndSealWdkModules();

const protocolManager = new ProtocolManager({
  // Generic recoverable-ECDSA verifier used when the active adapter has no
  // native verifyMessage (e.g. RGB/RLN). Keeps the crypto in the extension.
  verifyMessageFallback: (message, signature) =>
    Promise.resolve(verifyLnMessage(message, signature)),
});

// Register available protocol adapters
protocolManager.registerAdapter(new LazyRgbAdapter());
protocolManager.registerAdapter(new LazyRgbL1Adapter());
protocolManager.registerAdapter(new LazySparkAdapter());
protocolManager.registerAdapter(new LazyArkadeAdapter(listArkadeIntentsLockups));
protocolManager.registerAdapter(new LazyBarkAdapter());
protocolManager.registerAdapter(new LazyLiquidAdapter());

const walletLifecycle = createWalletLifecycle({
  protocolManager,
  ensureInitialized,
  buildWalletStatePayload,
  wipeWalletStores: completeStoreWipe,
  markWalletStoresForWipe: markStoreWipePending,
  clearConfiguredState: () => {
    rgbConfiguredCache = false;
    rgbL1ConfiguredCache = false;
    liquidConfiguredCache = false;
  },
});
const {
  isWalletLifecycleCurrent,
  trackWalletLifecycle,
  lockWalletRuntime,
  resetWalletLifecycle,
  scheduleWalletAutoLock,
  enforceWalletAutoLock,
  markWalletActive,
} = walletLifecycle;
const orphanedStoresChecked = walletLifecycle.wipeOrphanedWalletStores(isStoreWipePending);

log.info("[Background] Protocol Manager initialized");
log.info("[Background] Supported protocols:", protocolManager.getSupportedProtocols());

/**
 * The active Nostr signing secret: the imported identity (when the user set
 * one), otherwise the wallet mnemonic — which resolveNostrKeysFromWalletSecret
 * turns into the NIP-06 key (BIP-39) or the nsec itself (legacy). Returns null
 * when locked, and when the user removed their Nostr account. Used to inject
 * the right key into the NIP-46 remote signer.
 */
function getActiveNostrSecret(): string | null {
  const mnemonic = getWalletMnemonic();
  if (!mnemonic || isNostrIdentityRemovedInSession()) return null;
  return getNostrIdentitySecret() ?? mnemonic;
}

const showNostrSignerConfirmation = (
  data: { type: string; domain: string; params: Record<string, unknown> },
  onCreated?: (requestId: string) => void | Promise<void>,
  authority?: DappAuthority,
): Promise<{ approved: boolean; data?: Record<string, unknown> }> =>
  showUserConfirmationDetailed(data, onCreated, undefined, authority);

setConfirmationSlowPathCompleter((requestId, approved) =>
  nip46CompletePendingRequest(requestId, approved, getActiveNostrSecret),
);

// ============================================================================
// Quiet transient SDK fetch noise
// ============================================================================
// Bundled SDKs (notably @arkade-os/sdk's contractWatcher / contractManager)
// retry on their own when an indexer or websocket briefly drops. They surface
// the transient `Failed to fetch` as an UNHANDLED rejection, which would
// otherwise (a) print a raw stack to the dev console bypassing redaction,
// and (b) leak into the diagnostics ring buffer that beta testers email
// back to us. We intercept those specific rejections and log them through
// our redacting logger at warn level instead.
//
// Only matches the documented transient-network shape — anything else falls
// through to the default unhandled-rejection behaviour so genuine bugs are
// still loud.
const TRANSIENT_NETWORK_PATTERNS: RegExp[] = [
  /Failed to fetch/i,
  /NetworkError when attempting to fetch/i,
  /Load failed/i,
];
self.addEventListener("unhandledrejection", (event) => {
  const reason = (event as PromiseRejectionEvent).reason;
  const message = reason instanceof Error ? reason.message : String(reason ?? "");
  if (TRANSIENT_NETWORK_PATTERNS.some((re) => re.test(message))) {
    log.warn("[Background] transient SDK fetch failure:", message);
    event.preventDefault();
    return;
  }
  // Non-transient rejections route through the opt-in crash reporter.
  // `isCrashReportingEnabledSync` reads the cache populated at startup —
  // when the user hasn't opted in this is a single boolean check, no
  // allocation, no network. If they have, the report is built (redacted)
  // and dispatched as fire-and-forget; we never block the SW on telemetry.
  if (isCrashReportingEnabledSync()) {
    void sendReport(buildCrashReport("background:unhandledrejection", reason));
  }
});

// Follow changes made by the popup even while this worker stays awake.
watchCrashReportingPref();

// ============================================================================
// Storage Keys
// ============================================================================

// Guard against double-initialization when startup events and ordinary MV3
// service-worker activation happen together.
let initializationPromise: Promise<void> | null = null;

function ensureInitialized(): Promise<void> {
  if (!initializationPromise) {
    initializationPromise = initializeFromStorage();
  }
  return initializationPromise;
}

type StoredProtocolsConfig = {
  spark?: { network?: string };
  arkade?: { network?: string };
  rgb?: { nodeUrl?: string; apiKey?: string };
};

chrome.runtime.onStartup.addListener(() => {
  void ensureInitialized();
  void restoreVtxoExpirySentinel();
});

chrome.runtime.onInstalled.addListener((details) => {
  void recordExtensionUpdate(details).catch((err) =>
    log.warn("[Background] Failed to record the extension update:", err),
  );
  void ensureInitialized();
  void restoreVtxoExpirySentinel();
});

// Popup activity and timeout-setting changes must update the background-owned
// deadline. Optional chaining keeps non-Chromium test/runtime shims compatible.
chrome.storage.onChanged?.addListener?.((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes[STORAGE_KEYS.LAST_ACTIVITY_TIME] || changes[STORAGE_KEYS.LOCK_TIMEOUT]) {
    void scheduleWalletAutoLock().catch((err) =>
      log.warn("[Background] Failed to reschedule wallet auto-lock:", err),
    );
  }
  if (isNewMainnetAck(changes[STORAGE_KEYS.MAINNET_RISK_ACK_AT])) {
    const reopen = reopenRgbL1AfterMainnetAck(protocolManager, (config) =>
      connectProtocolWithStorageInternal({
        protocolManager,
        protocol: "RGB_L1",
        config,
        defaultMakerUrl: DEFAULT_MAKER_URL,
        getMnemonic: async () => getWalletMnemonic() ?? (await getSessionMnemonic()),
      }),
    ).then(
      // Nothing reopened means nothing to announce: a stale status would lock the popup.
      (reopened) => {
        if (reopened) broadcastWalletStateChanged(buildWalletStatePayload());
      },
      (err) => {
        log.warn("[Background] Failed to reopen RGB after the mainnet notice:", err);
        broadcastWalletStateChanged(buildWalletStatePayload());
      },
    );
    void trackConnectInFlight("RGB_L1", reopen);
  }
});

// True while initializeProtocolsFromStorage reconnects after a SW restart.
let protocolsRestoring = false;
// One WALLET_UNLOCK password check at a time. Not the unlock-in-progress flag:
// a lock clears that one, which would let a second guess start beside the first.
let passwordUnlockCheckInFlight = false;

async function initializeFromStorage() {
  // A reset's pending store wipe must finish before restored adapters reopen
  // the old stores.
  await orphanedStoresChecked;
  try {
    // Teach the network stack to attach an Origin header to Orchestra requests.
    // Without it every cross-chain status poll 403s (origin_required) and the
    // bridge/withdraw trackers hang on a non-terminal status. Fire-and-forget:
    // it must not delay wallet init.
    void installOrchestraOriginRule();

    // Reclaim space from legacy NWC history before other startup writes.
    await getNwcIssuedInvoices().catch((err) =>
      log.warn("[Background] NWC invoice history cleanup failed:", err),
    );

    // Apply any pending chrome.storage schema migrations before anything else
    // reads stored data. Idempotent — returns early once storage is current.
    await runStorageMigrations();

    // Seed price cache from session storage for fast popup startup
    await seedCacheFromStorage();

    // RGB is "configured" with either a saved HTTP node URL or an NWC transport
    // (whose connection string is stored encrypted, keyed off the mnemonic).
    const rgbConfigResult = await chrome.storage.local.get([
      STORAGE_KEYS.SAVED_NODE_URL,
      STORAGE_KEYS.SAVED_RGB_TRANSPORT,
      STORAGE_KEYS.RGB_MODE,
      STORAGE_KEYS.PROTOCOLS,
    ]);
    rgbConfiguredCache =
      !!rgbConfigResult[STORAGE_KEYS.SAVED_NODE_URL] ||
      rgbConfigResult[STORAGE_KEYS.SAVED_RGB_TRANSPORT] === "nwc";
    // L1 is the default RGB backing: configured unless the wallet is in RLN mode.
    rgbL1ConfiguredCache =
      ((rgbConfigResult[STORAGE_KEYS.RGB_MODE] as string | undefined) ?? "l1") !== "rln";
    const storedProtocols = sanitizeStoredProtocolConfigs(
      rgbConfigResult[STORAGE_KEYS.PROTOCOLS] as StoredProtocolsConfig | undefined,
    );
    liquidConfiguredCache = storedProtocols.liquid.connected === true;
    sparkEnabledCache = isOptionalAccountEnabled(storedProtocols.spark);
    arkadeEnabledCache = isOptionalAccountEnabled(storedProtocols.arkade);

    // Session cache recovery — chrome.storage.session is in-memory across SW
    // restarts within a browser session, so if the wallet was unlocked before
    // the SW slept we can reconnect protocols without re-prompting for the
    // password. Returns null if the SW didn't carry over a session (browser
    // restart, extension reload, or never unlocked).
    const sessionMnemonic = await restoreWalletMnemonicFromSession();
    if (sessionMnemonic) {
      log.info("[Background] Restored session mnemonic after SW restart");
    }
    // Enforce an expired deadline before reconnecting any wallet-bound adapter.
    await enforceWalletAutoLock();

    protocolsRestoring = getWalletMnemonic() !== null;
    try {
      await initializeProtocolsFromStorage({
        protocolManager,
        onRgbConfiguredChange: (configured) => {
          rgbConfiguredCache = configured;
        },
        walletMnemonic: getWalletMnemonic(),
        onArkadeConnected: onArkadeConnected,
        onBarkConnected: onBarkConnected,
        // Progressive readiness on SW restart — mirror the unlock path: each
        // protocol paints as it settles instead of waiting for the slowest.
        onProtocolSettled: () => {
          try {
            broadcastWalletStateChanged(buildWalletStatePayload());
          } catch (err) {
            log.warn("[Background] SW-restart progress broadcast failed:", err);
          }
        },
      });
    } finally {
      if (protocolsRestoring) {
        protocolsRestoring = false;
        broadcastWalletStateChanged(buildWalletStatePayload());
      }
    }

    // Set up periodic price refresh alarm (every 5 minutes)
    chrome.alarms.create("btcPriceRefresh", { periodInMinutes: 5 });

    // Periodically sweep Spark L1 deposit addresses so confirmed
    // deposits are claimed even when the deposit screen isn't open. Safe to
    // create unconditionally — the handler no-ops when SPARK isn't connected.
    void startSparkDepositSweepAlarm();

    // Remote signing/payment listeners are wallet-bound capabilities. Restore
    // them only while an unexpired background session exists.
    if (getWalletMnemonic()) {
      void restoreExternalLightningWalletIfSelected(getWalletMnemonic()!).catch((err) =>
        log.warn("[Background] Lightning restore failed:", err),
      );

      restoreRemoteWalletListeners();
    } else {
      // The signer listens while locked too, so approved clients can ask the
      // user to unlock instead of getting no answer.
      restoreNip46Listener();
    }
  } catch (error) {
    log.error("[Background] Failed to initialize from storage:", error);
  }
}

// MV3 workers can be activated by an arbitrary message without onStartup firing.
// Begin restoration on every worker activation; message handlers await the same promise.
void ensureInitialized();
// A funded maker-rs v2 swap must keep being watched across worker restarts —
// a lockup the maker never pays only comes back if something notices.
void ensureMakerV2WatchAlarm();

// Alarm listener for periodic BTC price refresh + wallet lifecycle work.
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === WALLET_AUTO_LOCK_ALARM) {
    await ensureInitialized();
    await ensureSessionHydrated();
    await enforceWalletAutoLock();
    return;
  }
  if (alarm.name === "btcPriceRefresh") {
    log.info("[Background] Refreshing BTC prices via alarm...");
    try {
      // Fetch common currencies — storefront picks the relevant one
      await fetchPrices(["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "CNY", "KRW"]);
      log.info("[Background] BTC price refresh complete");
    } catch (err) {
      log.warn("[Background] Price refresh failed:", err);
    }
    return;
  }
  if (alarm.name === VTXO_EXPIRY_SENTINEL_ALARM) {
    // Runs while locked: it reads the stored expiry snapshot, never the wallet.
    await handleVtxoExpirySentinelAlarm().catch((err) =>
      log.warn("[Background] VTXO expiry sentinel failed:", err),
    );
    return;
  }

  const generation = walletLifecycle.generation;
  if (!isWalletLifecycleCurrent(generation)) return;

  if (alarm.name === ARKADE_VTXO_LIFECYCLE_ALARM) {
    await trackWalletLifecycle(generation, handleVtxoLifecycleAlarm());
  } else if (alarm.name === BARK_LIFECYCLE_ALARM) {
    await trackWalletLifecycle(generation, handleBarkLifecycleAlarm());
  } else if (alarm.name === MAKER_V2_WATCH_ALARM) {
    // Polls funded maker-rs v2 swaps and refunds the ones the maker failed or
    // let expire. Never throws; a locked wallet waits for the next tick.
    await trackWalletLifecycle(
      generation,
      handleMakerV2WatchAlarm(
        makerV2SettleDeps({ protocolManager, ensureAdapterConnected }, getSessionMnemonic),
      ),
    );
  } else if (alarm.name === ARKADE_INTENTS_ALARM) {
    // One evidence-driven pass over pending Intents swaps: claims funded
    // receives, refunds matured sends. Never throws; relay silence is
    // unknown, not failed.
    await trackWalletLifecycle(generation, handleArkadeIntentsAlarm());
  } else if (alarm.name === NIP46_HEALTH_ALARM) {
    await trackWalletLifecycle(
      generation,
      handleNip46HealthAlarm(getActiveNostrSecret, showNostrSignerConfirmation),
    );
  } else if (alarm.name === RGB_DAPP_EVENTS_ALARM) {
    // Poll RGB transfers for window.rgb dApp subscribers; self-clears when
    // no subscribed origin has an open tab. Never throws.
    await trackWalletLifecycle(generation, handleRgbDappEventsAlarm(protocolManager));
  } else if (alarm.name === RGB_PENDING_SENDS_ALARM) {
    // Broadcasts sends the recipient accepted while the popup was closed.
    await ensureInitialized();
    if (!isWalletLifecycleCurrent(generation)) return;
    const rgbDeps: MiddlewareDeps = { protocolManager, ensureAdapterConnected };
    await trackWalletLifecycle(
      generation,
      handleRgbPendingSendsAlarm({
        protocolManager,
        refresh: (protocol) =>
          protocol === "RGB_L1"
            ? refreshRgbL1(rgbDeps, { force: true })
            : refreshRgbLn(rgbDeps, { force: true }),
      }),
    );
  } else if (alarm.name === RGB_VSS_RETRY_ALARM) {
    await ensureInitialized();
    if (!isWalletLifecycleCurrent(generation)) return;
    await trackWalletLifecycle(generation, handleRgbVssRetryAlarm(protocolManager));
  } else if (alarm.name === SPARK_DEPOSIT_SWEEP_ALARM) {
    // Claim confirmed-but-unclaimed Spark L1 deposits even when no deposit
    // screen is open. Without this, a deposit that confirms after the user
    // navigates away is never claimed and the funds appear stuck.
    const claimed = await trackWalletLifecycle(generation, sweepSparkDeposits(protocolManager));
    if (isWalletLifecycleCurrent(generation) && claimed > 0) {
      broadcastWalletStateChanged(buildWalletStatePayload());
    }
  } else if (alarm.name === "arkadeSettlementCheck") {
    void chrome.runtime
      .sendMessage({ action: "ARKADE_BALANCE_CHANGED", data: { source: "settlement-check" } })
      .catch(() => {}); // popup may not be open
  }
});

// ============================================================================
// Wallet State Helpers
// ============================================================================

function buildWalletStatePayload(options?: { unlocking?: boolean }): WalletStatePayload {
  return buildWalletStatePayloadFromManager({
    protocolManager,
    walletMnemonic: getWalletMnemonic(),
    rgbConfigured: rgbConfiguredCache,
    rgbL1Configured: rgbL1ConfiguredCache,
    liquidConfigured: liquidConfiguredCache,
    sparkEnabled: sparkEnabledCache,
    arkadeEnabled: arkadeEnabledCache,
    unlocking: options?.unlocking,
    connecting: isUnlockingInProgress() || protocolsRestoring,
  });
}

function onBarkConnected(): void {
  // bark opens with its own daemon off (an MV3 worker cannot host a loop that
  // never returns), so this alarm is the only thing that syncs, refreshes
  // expiring VTXOs and finishes a round the last eviction interrupted.
  try {
    startBarkLifecycleAlarm();
  } catch (error) {
    log.error("[Background] Failed to start the bark lifecycle alarm:", error);
  }
}

function onArkadeConnected(): void {
  // Arkade reaches Lightning over Intents; the engine's own swap client stays
  // off because the config never sets `boltzSwapsEnabled`.
  startArkadeIncomingFundsListener();
  try {
    startVtxoLifecycleAlarm();
  } catch (error) {
    log.error("[Background] Failed to start Arkade lifecycle services:", error);
  }
  // Intents is flag-gated (off by default): ensure() is a quiet no-op until
  // the user opts in, and the alarm only arms once init succeeds.
  void ensureArkadeIntentsInitialized()
    .then((ready) => {
      if (ready) startArkadeIntentsAlarm();
    })
    .catch((error) => log.warn("[Background] Arkade Intents init failed:", error));
}

async function ensureAdapterConnected(protocol: ProtocolType | null | undefined): Promise<void> {
  if (protocol === "RGB_LN") {
    await assertExternalLightningNodeSelected("rln");
  }
  await ensureAdapterConnectedWithSession({
    protocolManager,
    protocol,
    walletMnemonic: getWalletMnemonic(),
    getSessionMnemonic,
    onArkadeConnected: onArkadeConnected,
  });
}

/** Arkade paying a reverse swap's invoice through an Intents corridor quote. */
async function getArkadeLightning(): Promise<ArkadeLightningPayments> {
  await ensureArkadeConnected();
  if (!(await ensureArkadeIntentsInitialized())) {
    throw new Error("Arkade Intents is disabled — enable it in Arkade settings");
  }
  return {
    quote: quoteArkadeIntentsSend,
    fund: fundArkadeIntentsSend,
    outcome: arkadeIntentsSendOutcome,
  };
}

async function ensureArkadeConnected(): Promise<void> {
  await ensureArkadeConnectedWithSession({
    protocolManager,
    walletMnemonic: getWalletMnemonic(),
    getSessionMnemonic,
    onConnected: onArkadeConnected,
  });
}

async function ensureSparkConnected(): Promise<void> {
  await ensureAdapterConnectedWithSession({
    protocolManager,
    protocol: "SPARK",
    walletMnemonic: getWalletMnemonic(),
    getSessionMnemonic,
  });
}

function scheduleProtocolRetry(
  protocol: "SPARK" | "ARKADE",
  config: SparkConfig | ArkadeConfig,
  generation: WalletLifecycleGeneration,
  attempt = 0,
): void {
  scheduleProtocolRetryWithSession({
    protocolManager,
    protocol,
    config,
    walletMnemonic: getWalletMnemonic(),
    buildWalletStatePayload: () => buildWalletStatePayload(),
    broadcastWalletStateChanged,
    onArkadeConnected: onArkadeConnected,
    isCurrent: () => isWalletLifecycleCurrent(generation),
    trackInFlight: (promise) => {
      trackWalletLifecycle(generation, promise);
    },
    attempt,
  });
}

const backgroundMessageHandlers = createBackgroundMessageHandlers({
  protocolManager,
  saveActiveProtocol,
  isWalletLocked: async () =>
    walletLifecycle.lockInProgress || walletLifecycle.resetInProgress || (await isWalletLocked()),
  getWalletMnemonic,
  ensureAdapterConnected,
});

/**
 * Restore the active protocol from storage after protocols have connected.
 * Falls back to the first connected protocol if the stored one isn't available.
 */
async function restoreActiveProtocol(isCurrent: () => boolean = () => true): Promise<void> {
  const stored = await chrome.storage.local.get("activeProtocol");
  if (!isCurrent()) return;
  const storedActive = stored.activeProtocol as ProtocolType | undefined;

  // Try the stored active protocol first
  if (storedActive) {
    try {
      const adapter = protocolManager.getAdapter(storedActive);
      if (adapter.isConnected()) {
        if (!isCurrent()) return;
        await protocolManager.setActiveProtocol(storedActive);
        return;
      }
    } catch {
      // adapter not found or not connected
    }
  }

  // Fall back to the first connected protocol
  const fallbackOrder: ProtocolType[] = ["SPARK", "ARKADE", "RGB_LN", "RGB_L1"];
  for (const protocol of fallbackOrder) {
    try {
      const adapter = protocolManager.getAdapter(protocol);
      if (adapter.isConnected()) {
        if (!isCurrent()) return;
        await protocolManager.setActiveProtocol(protocol);
        if (!isCurrent()) return;
        // Keep the user's saved choice: sites are served by it, and it is put
        // back once that account connects again.
        if (!storedActive) await saveActiveProtocol(protocol);
        if (!isCurrent()) return;
        log.info(
          `[Background] Active protocol fell back to ${protocol} (stored: ${storedActive ?? "none"})`,
        );
        return;
      }
    } catch {
      // adapter not found or not connected
    }
  }
}

function buildUnlockConnectionConfigs(params: {
  mnemonic: string;
  stored: Record<string, unknown>;
  generation: WalletLifecycleGeneration;
}) {
  const { mnemonic, stored, generation } = params;
  const isCurrent = () => isWalletLifecycleCurrent(generation);
  const savedNodeUrl = stored[STORAGE_KEYS.SAVED_NODE_URL] as string | undefined;
  const storedProtocols = sanitizeStoredProtocolConfigs(
    stored[STORAGE_KEYS.PROTOCOLS] as StoredProtocolsConfig | undefined,
  );

  const sparkNetwork = storedProtocols.spark.network ?? "mainnet";
  const { network: arkadeNetwork, arkServerUrl } = resolveArkadeConnectTarget(
    storedProtocols.arkade.network,
    stored[STORAGE_KEYS.ARKADE_SERVER_URL],
    storedProtocols.arkade.arkServerUrl,
    DEFAULT_ARKADE_SERVER_URL,
  );
  const lifecycleSettings = getArkadeLifecycleSettings({
    stored,
    protocolConfig: storedProtocols.arkade,
  });
  const rgbTransport: "http" | "nwc" =
    (stored[STORAGE_KEYS.SAVED_RGB_TRANSPORT] as string | undefined) === "nwc" ? "nwc" : "http";
  const rgbNodeUrl = savedNodeUrl || (storedProtocols.rgb.nodeUrl as string | undefined);

  const sparkConnectConfig: SparkConfig = {
    protocol: "SPARK",
    network: sparkNetwork as SparkConfig["network"],
    mnemonic,
  };
  const arkadeConnectConfig: ArkadeConfig = {
    protocol: "ARKADE",
    network: arkadeNetwork,
    mnemonic,
    arkServerUrl,
    walletMode: sanitizeArkadeWalletMode(storedProtocols.arkade.walletMode),
    ...lifecycleSettings,
  };
  // One queued unlock operation chooses the fresh persisted mode only after any
  // older popup/webapp lifecycle request settles. It also performs the raw
  // plaintext migration before sanitization or adapter reconnect.
  const rgbConnectPromise = connectRgbFamilyAfterUnlock({ protocolManager, mnemonic });

  const rgbL1Network = (storedProtocols.rgbL1.network as string) || DEFAULT_RGB_L1_NETWORK;
  const rgbL1IndexerUrl =
    (storedProtocols.rgbL1.indexerUrl as string | undefined) ||
    getDefaultRgbL1Indexer(rgbL1Network as "mainnet" | "signet" | "regtest" | "testnet");
  const rgbL1ConnectPromise: Promise<unknown> | undefined = undefined;

  // Liquid (lwk WASM) — OPT-IN (unlike node-less RGB-L1 which is the default RGB
  // backing). Auto-connect on unlock only when the wallet enabled it (stored
  // `connected: true`, set on onboarding or via the Liquid settings screen), so
  // existing wallets don't pull the lwk wasm unless they asked for Liquid. Keys
  // derive from the mnemonic in-process; only network + Esplora persist.
  const liquidNetwork = (storedProtocols.liquid.network as string) || DEFAULT_LIQUID_NETWORK;
  const { esploraUrl: liquidEsploraUrl, waterfalls: liquidWaterfalls } = resolveLiquidSync(
    liquidNetwork as "mainnet" | "testnet",
    {
      esploraUrl: storedProtocols.liquid.esploraUrl as string | undefined,
      waterfalls: storedProtocols.liquid.waterfalls as boolean | undefined,
    },
  );
  const liquidAllowDefaultEsploraFallback =
    liquidWaterfalls && storedProtocols.liquid.allowDefaultEsploraFallback === true;
  const liquidConfigured = storedProtocols.liquid.connected === true;
  liquidConfiguredCache = liquidConfigured;
  sparkEnabledCache = isOptionalAccountEnabled(storedProtocols.spark);
  arkadeEnabledCache = isOptionalAccountEnabled(storedProtocols.arkade);
  let liquidConnectPromise: Promise<unknown> | undefined;
  if (liquidConfigured && isCurrent()) {
    liquidConnectPromise = connectLiquidAfterUnlock({
      protocolManager,
      mnemonic,
      network: liquidNetwork,
      esploraUrl: liquidEsploraUrl,
      waterfalls: liquidWaterfalls,
      allowDefaultEsploraFallback: liquidAllowDefaultEsploraFallback,
      requirePersistedConfiguration: true,
      isCurrent,
    });
  }

  return {
    sparkConnectConfig,
    arkadeConnectConfig,
    sparkEnabled: isOptionalAccountEnabled(storedProtocols.spark),
    arkadeEnabled: isOptionalAccountEnabled(storedProtocols.arkade),
    rgbConnectPromise,
    rgbL1ConnectPromise,
    liquidConnectPromise,
    rgbNodeUrl,
    rgbConfigured: rgbTransport === "nwc" || !!rgbNodeUrl,
    rgbL1Configured: !!rgbL1IndexerUrl,
    liquidConfigured,
  };
}

/** Reopen saved NWC connections and the NIP-46 session; a wallet lock only closes them. */
function restoreRemoteWalletListeners(): void {
  void nwcRestoreConnections({
    protocolManager,
    showUserConfirmation: showUserConfirmationDetailed,
  }).catch((err) => log.warn("[Background] NWC restore failed:", err));

  restoreNip46Listener();
}

function restoreNip46Listener(): void {
  void nip46Restore({
    getWalletSecret: getActiveNostrSecret,
    showUserConfirmation: showNostrSignerConfirmation,
  }).catch((err) => log.warn("[Background] NIP-46 restore failed:", err));
}

function connectProtocolsAfterUnlock(params: {
  mnemonic: string;
  stored: Record<string, unknown>;
  source: "WALLET_UNLOCK" | "WALLET_UNLOCK_SESSION";
  generation: WalletLifecycleGeneration;
}): Promise<void> {
  const { mnemonic, stored, source, generation } = params;
  const isCurrent = () => isWalletLifecycleCurrent(generation);
  const {
    sparkConnectConfig,
    arkadeConnectConfig,
    sparkEnabled,
    arkadeEnabled,
    rgbConnectPromise,
    rgbL1ConnectPromise,
    liquidConnectPromise,
    rgbConfigured,
  } = buildUnlockConnectionConfigs({
    mnemonic,
    stored,
    generation,
  });
  const lightningNwcRestorePromise = restoreExternalLightningWalletIfSelected(mnemonic);
  if (isCurrent()) restoreRemoteWalletListeners();

  // Progressive readiness: broadcast the wallet state as EACH protocol
  // settles (connected or failed) instead of only after every SDK finishes.
  // A slow connector (Arkade/Spark can take ~10s) must not keep already-
  // connected accounts looking offline; the final broadcast below still runs
  // after restoreActiveProtocol for the settled picture.
  const broadcastOnSettle = <T>(promise: Promise<T>): Promise<T> =>
    promise.finally(() => {
      if (!isCurrent()) return;
      try {
        broadcastWalletStateChanged(buildWalletStatePayload());
      } catch (err) {
        log.warn(`[Background] ${source} — progress broadcast failed:`, err);
      }
    });

  return Promise.allSettled([
    sparkEnabled
      ? broadcastOnSettle(protocolManager.connect("SPARK", sparkConnectConfig))
      : Promise.resolve(),
    arkadeEnabled
      ? broadcastOnSettle(protocolManager.connect("ARKADE", arkadeConnectConfig))
      : Promise.resolve(),
    broadcastOnSettle(rgbConnectPromise),
    broadcastOnSettle(rgbL1ConnectPromise ?? Promise.resolve()),
    broadcastOnSettle(liquidConnectPromise ?? Promise.resolve()),
    lightningNwcRestorePromise,
  ])
    .then(async ([sparkRes, arkadeRes, rgbRes, rgbL1Res, liquidRes, lightningNwcRes]) => {
      if (!isCurrent()) return;
      if (lightningNwcRes.status === "rejected") {
        log.warn(`[Background] ${source} — Lightning reconnect failed:`, lightningNwcRes.reason);
      }
      if (rgbL1Res?.status === "rejected") {
        log.error(`[Background] ${source} — RGB-L1 connect failed:`, rgbL1Res.reason);
      }
      if (liquidRes?.status === "rejected") {
        log.error(`[Background] ${source} — Liquid connect failed:`, liquidRes.reason);
      }
      if (sparkRes.status === "rejected") {
        log.error(`[Background] ${source} — SPARK connect failed:`, sparkRes.reason);
        scheduleProtocolRetry("SPARK", sparkConnectConfig, generation);
      } else if (sparkEnabled) {
        // Keep the periodic background sweep running for this session so
        // deposits that confirm while the popup is closed still get claimed.
        void startSparkDepositSweepAlarm();
        // Best-effort: sweep deposits sent to addresses from earlier sessions
        // that the deposit-screen poller would otherwise miss. Fire-and-forget
        // so a slow sweep doesn't block the unlock UX.
        const sweepJob = (async () => {
          const claimed = await sweepSparkDeposits(protocolManager);
          if (isCurrent() && claimed > 0) {
            log.info(`[Background] ${source} — swept ${claimed} stuck Spark L1 deposit(s)`);
            broadcastWalletStateChanged(buildWalletStatePayload());
          }
        })();
        trackWalletLifecycle(generation, sweepJob);
      }
      if (arkadeRes.status === "rejected") {
        log.error(`[Background] ${source} — ARKADE connect failed:`, arkadeRes.reason);
        scheduleProtocolRetry("ARKADE", arkadeConnectConfig, generation);
      }
      if (rgbRes.status === "rejected" && rgbConfigured) {
        log.warn(`[Background] ${source} — RGB connect failed:`, rgbRes.reason);
      }

      const arkadeAdapter = (() => {
        try {
          return protocolManager.getAdapter("ARKADE");
        } catch {
          return null;
        }
      })();
      if (isCurrent() && arkadeAdapter?.isConnected()) {
        onArkadeConnected();
      }
      if (isCurrent() && (rgbRes.status === "fulfilled" || rgbL1Res?.status === "fulfilled")) {
        void startRgbPendingSendsAlarm();
      }

      // Restore the active protocol from storage, falling back to the
      // first connected protocol if the stored one didn't connect.
      await restoreActiveProtocol(isCurrent);
      if (!isCurrent()) return;

      broadcastWalletStateChanged(buildWalletStatePayload());
    })
    .catch((err) => {
      if (isCurrent()) {
        log.error(`[Background] ${source} — connect phase error:`, err);
      }
    });
}

// ============================================================================
// Message Handler
// ============================================================================

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name || "Error";
    const message = error.message || "(no message)";
    return `${name}: ${message}`;
  }
  if (error == null) return "(null)";
  if (typeof error === "object") {
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

function sanitizeLightningNwcBalance(balance: LightningNwcBalanceView): LightningNwcBalanceView {
  return {
    balanceMsat: balance.balanceMsat,
    balanceSats: balance.balanceSats,
  };
}

function sanitizeLightningNwcInvoice(invoice: LightningNwcInvoiceView): LightningNwcInvoiceView {
  return {
    paymentHash: invoice.paymentHash,
    ...(invoice.amountMsat != null ? { amountMsat: invoice.amountMsat } : {}),
    ...(invoice.amountSats != null ? { amountSats: invoice.amountSats } : {}),
    ...(invoice.description != null ? { description: invoice.description } : {}),
    status: invoice.status,
    ...(invoice.createdAtUnixSeconds != null
      ? { createdAtUnixSeconds: invoice.createdAtUnixSeconds }
      : {}),
    ...(invoice.expiresAtUnixSeconds != null
      ? { expiresAtUnixSeconds: invoice.expiresAtUnixSeconds }
      : {}),
    ...(invoice.settledAtUnixSeconds != null
      ? { settledAtUnixSeconds: invoice.settledAtUnixSeconds }
      : {}),
  };
}

function sanitizeLightningNwcCreatedInvoice(
  invoice: LightningNwcCreatedInvoiceView,
): LightningNwcCreatedInvoiceView {
  const sanitized = sanitizeLightningNwcInvoice(invoice);
  return {
    bolt11: invoice.bolt11,
    ...sanitized,
    createdAtUnixSeconds: invoice.createdAtUnixSeconds,
    expiresAtUnixSeconds: invoice.expiresAtUnixSeconds,
  };
}

function sanitizeLightningNwcPayment(payment: LightningNwcPaymentView): LightningNwcPaymentView {
  return {
    paymentHash: payment.paymentHash,
    ...(payment.amountMsat != null ? { amountMsat: payment.amountMsat } : {}),
    ...(payment.amountSats != null ? { amountSats: payment.amountSats } : {}),
    ...(payment.feeMsat != null ? { feeMsat: payment.feeMsat } : {}),
    ...(payment.feeSats != null ? { feeSats: payment.feeSats } : {}),
    status: payment.status,
    ...(payment.createdAtUnixSeconds != null
      ? { createdAtUnixSeconds: payment.createdAtUnixSeconds }
      : {}),
    ...(payment.settledAtUnixSeconds != null
      ? { settledAtUnixSeconds: payment.settledAtUnixSeconds }
      : {}),
    ...(payment.failureReason != null ? { failureReason: payment.failureReason } : {}),
  };
}

function sanitizeLightningNwcHistory(history: LightningNwcHistoryView): LightningNwcHistoryView {
  return {
    supported: history.supported === true,
    complete: history.complete === true,
    items: history.items.flatMap((item): LightningNwcHistoryItem[] => {
      if (item.direction === "incoming") {
        return [{ direction: "incoming", ...sanitizeLightningNwcInvoice(item) }];
      }
      if (item.direction === "outgoing") {
        // Only history carries the preimage, as proof of payment in Activity.
        const preimage =
          typeof item.preimage === "string" && /^[0-9a-f]{64}$/.test(item.preimage)
            ? item.preimage
            : undefined;
        return [
          {
            direction: "outgoing",
            ...sanitizeLightningNwcPayment(item),
            ...(preimage ? { preimage } : {}),
          },
        ];
      }
      return [];
    }),
  };
}

type ExternalWalletLightningService = Pick<
  typeof lightningNwcService,
  "getBalance" | "createInvoice" | "payInvoice" | "lookupInvoice" | "lookupPayment" | "listHistory"
>;

async function getSelectedExternalLightningWalletService(): Promise<ExternalWalletLightningService> {
  const selection = await getExternalLightningNodeState();
  if (selection.selectionIssue) {
    throw new LightningNwcError(
      "NOT_CONNECTED",
      "Choose one external Lightning node in Settings before continuing",
    );
  }
  if (selection.selectedNode === "nwc") return lightningNwcService;
  if (selection.selectedNode === "lnd") return lightningLndService;
  throw new LightningNwcError(
    "NOT_CONNECTED",
    "Select an external Lightning wallet before continuing",
  );
}

async function getLightningStatusView() {
  const [selection, nwcStatus, lndStatus] = await Promise.all([
    getExternalLightningNodeState(),
    Promise.resolve(lightningNwcService.getStatus()),
    Promise.resolve(lightningLndService.getStatus()),
  ]);
  const rlnConnected = (() => {
    try {
      return protocolManager.getAdapter("RGB_LN").isConnected();
    } catch {
      return false;
    }
  })();
  const nwcConnected =
    !selection.selectionIssue && selection.selectedNode === "nwc" && nwcStatus.connected;
  const lndConnected =
    !selection.selectionIssue && selection.selectedNode === "lnd" && lndStatus.connected;
  const selectedWalletDetails =
    selection.selectedNode === "nwc" && !selection.selectionIssue
      ? {
          ...(nwcStatus.network ? { network: nwcStatus.network } : {}),
          ...(nwcStatus.capabilities ? { capabilities: nwcStatus.capabilities } : {}),
          ...(nwcStatus.errorCode ? { errorCode: nwcStatus.errorCode } : {}),
        }
      : selection.selectedNode === "lnd" && !selection.selectionIssue
        ? {
            ...(lndStatus.network ? { network: lndStatus.network } : {}),
            ...(lndStatus.alias ? { alias: lndStatus.alias } : {}),
            ...(lndStatus.publicKey ? { publicKey: lndStatus.publicKey } : {}),
            ...(lndStatus.errorCode ? { errorCode: lndStatus.errorCode } : {}),
          }
        : {};

  return {
    configured:
      selection.selectedNode === "lnd"
        ? selection.lndConfigured
        : selection.selectedNode === "nwc"
          ? selection.nwcConfigured
          : selection.nwcConfigured || selection.lndConfigured,
    connected: selection.selectedNode === "lnd" ? lndConnected : nwcConnected,
    selectedConnected:
      selection.selectedNode === "rln"
        ? rlnConnected
        : selection.selectedNode === "nwc"
          ? nwcConnected
          : selection.selectedNode === "lnd"
            ? lndConnected
            : false,
    ...selectedWalletDetails,
    ...selection,
  };
}

async function disconnectRlnRuntime(): Promise<void> {
  await enqueueRgbLifecycleOperation(async () => {
    await Promise.resolve(protocolManager.disconnect("RGB_LN"));
    resetRgbClientForReconnect();
  });
}

function withRgbBackingFlags(
  rawProtocols: unknown,
  flags: { rlnConnected: boolean; rgbL1Connected: boolean },
): Record<string, Record<string, unknown>> {
  const protocols =
    rawProtocols && typeof rawProtocols === "object"
      ? { ...(rawProtocols as Record<string, Record<string, unknown>>) }
      : {};
  protocols.rgb = { ...(protocols.rgb ?? {}), connected: flags.rlnConnected };
  protocols.rgbL1 = { ...(protocols.rgbL1 ?? {}), connected: flags.rgbL1Connected };
  return protocols;
}

async function prepareSavedRln(mnemonic: string): Promise<void> {
  const before = await chrome.storage.local.get([STORAGE_KEYS.RGB_MODE, STORAGE_KEYS.PROTOCOLS]);
  const beforeProtocols = before[STORAGE_KEYS.PROTOCOLS] as
    Record<string, Record<string, unknown>> | undefined;
  const beforeFlags = {
    rlnConnected: beforeProtocols?.rgb?.connected === true,
    rgbL1Connected: beforeProtocols?.rgbL1?.connected === true,
  };
  await chrome.storage.local.set({
    [STORAGE_KEYS.RGB_MODE]: "rln",
    [STORAGE_KEYS.PROTOCOLS]: withRgbBackingFlags(beforeProtocols, {
      rlnConnected: true,
      rgbL1Connected: beforeFlags.rgbL1Connected,
    }),
  });
  try {
    await connectRgbFamilyAfterUnlock({
      protocolManager,
      mnemonic,
      allowStagedRlnSelection: true,
    });
    if (!protocolManager.getAdapter("RGB_LN").isConnected()) {
      throw new Error("Saved RGB Lightning node could not be connected");
    }
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    await chrome.storage.local.set({
      [STORAGE_KEYS.RGB_MODE]: "rln",
      [STORAGE_KEYS.PROTOCOLS]: withRgbBackingFlags(stored[STORAGE_KEYS.PROTOCOLS], {
        rlnConnected: true,
        rgbL1Connected: false,
      }),
    });
    rgbL1ConfiguredCache = false;
  } catch (error) {
    const current = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: withRgbBackingFlags(current[STORAGE_KEYS.PROTOCOLS], beforeFlags),
    });
    if (before[STORAGE_KEYS.RGB_MODE] === undefined) {
      await chrome.storage.local.remove(STORAGE_KEYS.RGB_MODE);
    } else {
      await chrome.storage.local.set({
        [STORAGE_KEYS.RGB_MODE]: before[STORAGE_KEYS.RGB_MODE],
      });
    }
    if (before[STORAGE_KEYS.RGB_MODE] !== "rln") {
      await connectRgbFamilyAfterUnlock({ protocolManager, mnemonic }).catch((restoreError) =>
        log.warn(
          "[Background] Could not restore node-less RGB after RLN switch failure:",
          restoreError,
        ),
      );
    }
    throw error;
  }
}

async function prepareNodeLessRgbForNwc(mnemonic: string): Promise<void> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.RGB_MODE, STORAGE_KEYS.PROTOCOLS]);
  if (((stored[STORAGE_KEYS.RGB_MODE] as string | undefined) ?? "l1") !== "rln") {
    return;
  }
  await chrome.storage.local.set({
    [STORAGE_KEYS.RGB_MODE]: "l1",
    [STORAGE_KEYS.PROTOCOLS]: withRgbBackingFlags(stored[STORAGE_KEYS.PROTOCOLS], {
      rlnConnected: false,
      rgbL1Connected: true,
    }),
  });
  rgbL1ConfiguredCache = true;
  await connectRgbFamilyAfterUnlock({ protocolManager, mnemonic }).catch((error) =>
    log.warn("[Background] Node-less RGB reconnect after Lightning switch failed:", error),
  );
}

async function switchExternalLightningRuntime(params: {
  targetNode: ExternalLightningNode;
  mnemonic: string;
  prepareTarget: () => Promise<unknown>;
}): Promise<void> {
  const current = await getExternalLightningNodeState();
  const prepareTarget = async () => {
    await params.prepareTarget();
    if (params.targetNode === "nwc" || params.targetNode === "lnd") {
      await prepareNodeLessRgbForNwc(params.mnemonic);
    }
  };
  if (current.selectedNode === params.targetNode && !current.selectionIssue) {
    await prepareTarget();
    await setExternalLightningNodeSelection(params.targetNode);
    return;
  }

  await switchExternalLightningNode({
    currentNode: current.selectedNode,
    targetNode: params.targetNode,
    clearSelection: () => setExternalLightningNodeSelection(null),
    deactivateCurrent: async () => {
      if (current.selectedNode === "rln") await disconnectRlnRuntime();
      if (current.selectedNode === "nwc") {
        await lightningNwcService.disconnect({ forget: false });
      }
      if (current.selectedNode === "lnd") {
        await lightningLndService.disconnect({ forget: false });
      }
    },
    prepareTarget,
    commitTarget: () => setExternalLightningNodeSelection(params.targetNode),
    rollbackTarget: async () => {
      if (params.targetNode === "rln") await disconnectRlnRuntime();
      if (params.targetNode === "nwc") {
        await lightningNwcService.disconnect({ forget: true });
      }
      if (params.targetNode === "lnd") {
        await lightningLndService.disconnect({ forget: true });
      }
    },
    restoreCurrent: async () => {
      if (current.selectedNode === "rln") {
        try {
          await prepareSavedRln(params.mnemonic);
        } finally {
          await setExternalLightningNodeSelection("rln");
        }
      } else if (current.selectedNode === "nwc") {
        try {
          await lightningNwcService.restore(params.mnemonic);
        } finally {
          await setExternalLightningNodeSelection("nwc");
        }
      } else if (current.selectedNode === "lnd") {
        try {
          await lightningLndService.restore(params.mnemonic);
        } finally {
          await setExternalLightningNodeSelection("lnd");
        }
      } else {
        await setExternalLightningNodeSelection(null);
      }
    },
  });
}

async function restoreExternalLightningWalletIfSelected(mnemonic: string) {
  const selection = await getExternalLightningNodeState();
  if (selection.selectionIssue) {
    await lightningNwcService.disconnect({ forget: false });
    return lightningLndService.disconnect({ forget: false });
  }
  if (selection.selectedNode === "nwc") {
    await lightningLndService.disconnect({ forget: false });
    return lightningNwcService.restore(mnemonic);
  }
  if (selection.selectedNode === "lnd") {
    await lightningNwcService.disconnect({ forget: false });
    return lightningLndService.restore(mnemonic);
  }
  await lightningNwcService.disconnect({ forget: false });
  return lightningLndService.disconnect({ forget: false });
}

/**
 * Bring the wallet UI up after a URI click. Prefers the side panel (the
 * extension's primary surface) and falls back to the popup on browsers that
 * lack the API. Never throws — both opens are gesture-gated and may be refused,
 * and a failure here must not turn into an error at the calling page.
 */
async function openWalletForUri(tabId: number | undefined): Promise<void> {
  try {
    if (chrome.sidePanel && tabId !== undefined) {
      await chrome.sidePanel.open({ tabId });
      return;
    }
    await chrome.action?.openPopup?.();
  } catch (error) {
    log.info("[Background] Could not surface wallet for URI intent:", describeError(error));
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const action = message?.action;
  if (!isBackgroundAction(action)) {
    log.warn("[Background] Rejected unknown message action");
    sendResponse({ error: "Unknown background action" });
    return false;
  }

  log.info(`[Background] Received message:`, action);

  // Content scripts may call only the explicitly public bridge actions.
  if (requiresExtensionInternalSender(action) && !isExtensionInternalSender(sender)) {
    log.warn(`[Background] Rejected ${action} from non-internal sender`, sender?.id, sender?.url);
    sendResponse({ error: `${action} is extension-internal only` });
    return false;
  }

  const lifecycleGeneration =
    action === "WALLET_UNLOCK" ||
    action === "WALLET_UNLOCK_SESSION" ||
    action === "REFRESH_NOSTR_IDENTITY"
      ? walletLifecycle.generation
      : undefined;
  const responsePromise = handleMessage(message as BackgroundRequest, sender, lifecycleGeneration);
  if (lifecycleGeneration !== undefined) {
    trackWalletLifecycle(lifecycleGeneration, responsePromise);
  }

  responsePromise
    .then((result) => {
      log.info(`[Background] Sending response for ${message.action}`);
      sendResponse(result);
    })
    .catch((error) => {
      log.error(
        `[Background] Message handling error (${message.action}):`,
        describeError(error),
        error,
      );
      if (error instanceof ProtocolError) {
        sendResponse({
          error: error.message,
          code: error.code,
          protocol: error.protocol,
          data: (error as ProtocolError & { data?: unknown }).data,
        });
      } else if (error instanceof LightningNwcError) {
        sendResponse({
          error: error.message,
          code: error.code,
          data: { retryable: error.retryable, ambiguous: error.ambiguous },
        });
      } else {
        sendResponse({
          error: error?.message ?? describeError(error),
          code: providerRequestErrorCode(error),
          data: (error as { data?: unknown } | null | undefined)?.data,
        });
      }
    });

  return true; // Keep message channel open for async response
});

async function handleMessage(
  message: BackgroundRequest,
  sender?: chrome.runtime.MessageSender,
  lifecycleGeneration?: WalletLifecycleGeneration,
): Promise<unknown> {
  const action = message.action;
  await orphanedStoresChecked;
  if (action === "WALLET_RESET") {
    return resetWalletLifecycle();
  }
  if (walletLifecycle.resetFailed && action !== "GET_WALLET_STATE") {
    await walletLifecycle.retryFailedStoreWipe();
  }
  if (walletLifecycle.resetInProgress) {
    if (action === "GET_WALLET_STATE") return buildResetWalletState();
    if (walletLifecycle.resetFailed) {
      return {
        success: false,
        error:
          "The previous wallet's data could not be deleted from this browser. Close other KaleidoSwap windows, or restart the browser, and try again.",
      };
    }
    // Reset already invalidated the session and started teardown, so locking is
    // a no-op; letting it succeed unblocks onboarding ("Create" / "Import")
    // immediately after a wallet reset instead of rejecting on cleanup in flight.
    if (action === "WALLET_LOCK") return buildResetWalletState();
    return {
      success: false,
      error: "Wallet reset cleanup is in progress",
    };
  }
  const invalidatedUnlockResponse = {
    success: false,
    error: "Wallet lifecycle was invalidated",
  };
  const unlockIsCurrent = () =>
    lifecycleGeneration === undefined || isWalletLifecycleCurrent(lifecycleGeneration);
  if (!unlockIsCurrent()) return invalidatedUnlockResponse;

  // Await full storage/protocol restoration on ordinary MV3 worker activation.
  await ensureInitialized();
  if (!unlockIsCurrent()) return invalidatedUnlockResponse;
  // Guarantee the in-memory wallet secret is rehydrated after a SW cold start
  // before any handler reads getWalletMnemonic() synchronously. Idempotent and
  // memoized, so concurrent requests all await the same hydration; resolves
  // immediately once hydrated (or when the wallet was never unlocked).
  await ensureSessionHydrated();
  if (!unlockIsCurrent()) return invalidatedUnlockResponse;
  if (
    action !== "WALLET_UNLOCK" &&
    action !== "WALLET_UNLOCK_SESSION" &&
    action !== "WALLET_LOCK"
  ) {
    // Alarms can be delayed by the browser. Treat every background message as
    // a second deadline-enforcement point before dispatching wallet work.
    await enforceWalletAutoLock();
  }
  const rawData = "data" in message ? message.data : undefined;
  // Unschematized actions still require an object payload.
  const validated = validateBackgroundPayload(action, rawData);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- handlers narrow `data` per action at runtime; validated for schematized actions
  const data = validated as any;
  const deps: MiddlewareDeps = { protocolManager, ensureAdapterConnected };

  try {
    // rgb-lib holds the VSS backup config IN MEMORY, so a service-worker
    // eviction (or a failed configure-on-connect) can leave the recreated
    // node-less RGB-L1 wallet unconfigured — then vssBackup/vssBackupInfo throw
    // "VSS backup not configured". Re-apply it (idempotent, best-effort) right
    // before any VSS op so the recreated wallet is always configured first.
    const vssAction =
      action === "VSS_BACKUP" || action === "VSS_BACKUP_INFO" || action === "VSS_RESTORE_BACKUP";
    const runVssAction = async () => {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
      const rgbL1 = stored[STORAGE_KEYS.PROTOCOLS]?.rgbL1;
      if (rgbL1?.vssEnabled === false) throw new Error("RGB cloud backup is disabled");
      const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
      if (!mnemonic) throw new Error("Wallet is locked");
      await configureRgbL1VssBackup({
        protocolManager,
        mnemonic,
        required: true,
        network: String(rgbL1?.network ?? DEFAULT_RGB_L1_NETWORK),
        vssServerUrl: rgbL1?.vssServerUrl,
      });
      return handleRouteMessage({ action, data, deps });
    };
    const restoring =
      action === "VSS_RESTORE_BACKUP" ||
      (action === "RGB_RESTORE_BACKUP" &&
        (await chrome.storage.local.get(STORAGE_KEYS.RGB_MODE))[STORAGE_KEYS.RGB_MODE] !== "rln");
    if (restoring) {
      const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
      if (!mnemonic) throw new Error("Wallet is locked");
      // Opened without a check when the saved state is the one to replace.
      await ensureAdapterConnected("RGB_L1").catch(() => undefined);
      const restored = await restoreRgbL1Backup({
        protocolManager,
        mnemonic,
        acceptOutdated: data?.acceptOutdated === true,
        restore: () => (vssAction ? runVssAction() : handleRouteMessage({ action, data, deps })),
      });
      broadcastWalletStateChanged(buildWalletStatePayload());
      return restored;
    }
    if (vssAction) {
      await ensureAdapterConnected("RGB_L1");
      return await enqueueRgbLifecycleOperation(runVssAction);
    }

    const assetMessageResult = await handleAssetMessage({
      action,
      data,
      deps,
      ensureArkadeConnected,
      ensureSparkConnected,
    });
    if (!unlockIsCurrent()) return invalidatedUnlockResponse;
    if (assetMessageResult !== UNHANDLED_ASSET_MESSAGE) {
      return assetMessageResult;
    }

    const routeMessageResult = await handleRouteMessage({
      action,
      data,
      deps,
      getExternalLightning: getSelectedExternalLightningWalletService,
      getArkadeLightning,
    });
    if (!unlockIsCurrent()) return invalidatedUnlockResponse;
    if (routeMessageResult !== UNHANDLED_ROUTE_MESSAGE) {
      return routeMessageResult;
    }

    switch (action) {
      // ====================================================================
      // Service Worker Keep-Alive
      // ====================================================================

      case "KEEP_ALIVE":
      case "PING":
        // Simple keep-alive mechanism to prevent service worker termination
        return { success: true, timestamp: Date.now() };

      // ====================================================================
      // Protocol Management
      // ====================================================================

      // ====================================================================
      // Wallet Lifecycle
      // ====================================================================

      case "GET_WALLET_STATE":
        return buildWalletStatePayload();

      case "WALLET_UNLOCK": {
        if (lifecycleGeneration === undefined || !isWalletLifecycleCurrent(lifecycleGeneration)) {
          return invalidatedUnlockResponse;
        }
        if (isUnlockingInProgress() || passwordUnlockCheckInFlight) {
          return { success: false, error: "Unlock already in progress" };
        }
        // Set before the first await: one password check at a time, so guesses
        // sent together cannot all pass the backoff check below.
        passwordUnlockCheckInFlight = true;
        setUnlockingInProgress(true);
        // Track whether we've handed the in-progress flag off to the
        // protocol-connect promise; the early-return failure paths must
        // release it explicitly, the success path lets the connect chain do it.
        let releaseOnReturn = true;
        try {
          // A lock still tearing down would end after this unlock and announce
          // "locked" over it, which sends the popup back to the lock screen.
          await walletLifecycle.whenLockSettled();
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          // Reload the persisted throttle first: this worker may have been
          // evicted and restarted mid-backoff, which would otherwise hand the
          // caller a fresh in-memory counter.
          await hydrateUnlockThrottle();
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          const backoffMs = getUnlockBackoffRemainingMs();
          if (backoffMs > 0) {
            return {
              success: false,
              error: `Too many unlock attempts. Try again in ${Math.ceil(backoffMs / 1000)}s.`,
              retryAfterMs: backoffMs,
            };
          }
          const password: string = data?.password;
          if (!password) throw new Error("password is required");

          const unlockStored = await chrome.storage.local.get([
            STORAGE_KEYS.PASSWORD_HASH,
            STORAGE_KEYS.PASSWORD_SALT,
            STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
            STORAGE_KEYS.MASTER_MNEMONIC_SALT,
            STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
            STORAGE_KEYS.SAVED_NODE_URL,
            STORAGE_KEYS.SAVED_MAKER_URL,
            STORAGE_KEYS.SAVED_RGB_TRANSPORT,
            STORAGE_KEYS.RGB_MODE,
            STORAGE_KEYS.ARKADE_SERVER_URL,
            STORAGE_KEYS.ARKADE_DELEGATOR_URL,
            STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
            STORAGE_KEYS.ARKADE_VTXO_THRESHOLD,
            STORAGE_KEYS.PROTOCOLS,
          ]);
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }

          const pwHash: string | undefined = unlockStored[STORAGE_KEYS.PASSWORD_HASH];
          const pwSalt: string | undefined = unlockStored[STORAGE_KEYS.PASSWORD_SALT];
          if (!pwHash || !pwSalt) return { success: false, error: "No password configured" };

          const isValid = await verifyPasswordArgon2(password, pwHash, pwSalt);
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          if (!isValid) {
            recordUnlockFailure();
            return { success: false, error: "Incorrect password" };
          }

          // Decrypt master mnemonic
          const encryptedJson: string | undefined =
            unlockStored[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED];
          const mnemonicSalt: string | undefined = unlockStored[STORAGE_KEYS.MASTER_MNEMONIC_SALT];
          if (!encryptedJson || !mnemonicSalt)
            return { success: false, error: "No master mnemonic stored" };

          const encKey = await deriveEncryptionKey(password, mnemonicSalt);
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          const mnemonic = await decryptData(JSON.parse(encryptedJson), encKey);
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }

          // Stamp the mnemonic fingerprint so WALLET_UNLOCK_SESSION can verify
          // later attempts. Idempotent; legacy installs get one on first unlock.
          const fingerprint = await computeMnemonicFingerprint(mnemonic);
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          if (unlockStored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT] !== fingerprint) {
            await chrome.storage.local.set({
              [STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT]: fingerprint,
            });
            if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
              return invalidatedUnlockResponse;
            }
          }

          resetUnlockFailures();
          // Load the imported Nostr identity (if any) — wrapped with a
          // mnemonic-derived key, so it decrypts from the mnemonic we just
          // recovered. Held in memory + packed into the session vault.
          const importedNostrSecret = await loadImportedNostrIdentitySecret(mnemonic);
          const nostrIdentityRemoved = await isNostrIdentityRemoved();
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          setWalletMnemonic(mnemonic);
          setNostrIdentitySecret(importedNostrSecret);
          setNostrIdentityRemovedInSession(nostrIdentityRemoved);
          if (
            !(await cacheSession(
              { mnemonic, nostrIdentitySecret: importedNostrSecret, nostrIdentityRemoved },
              () => isWalletLifecycleCurrent(lifecycleGeneration),
            ))
          ) {
            return invalidatedUnlockResponse;
          }
          await markWalletActive();
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }

          // Hand the in-progress flag off to the connect chain — clear it when
          // protocols settle, not before. Keeping it set during the connect
          // window prevents a concurrent unlock from racing protocol setup.
          releaseOnReturn = false;
          const connectJob = trackWalletLifecycle(
            lifecycleGeneration,
            connectProtocolsAfterUnlock({
              mnemonic,
              stored: unlockStored,
              source: "WALLET_UNLOCK",
              generation: lifecycleGeneration,
            }),
          );
          // Site payments wait until this restores the wallet used by sites.
          trackSiteWalletRestore(connectJob);
          const releaseIfCurrent = () => {
            if (isWalletLifecycleCurrent(lifecycleGeneration)) {
              setUnlockingInProgress(false);
              // Protocols that never connected now read as failed, not pending.
              broadcastWalletStateChanged(buildWalletStatePayload());
            }
          };
          void connectJob.then(releaseIfCurrent, releaseIfCurrent);
          // Learn the maker's status for open swaps and keep a refund to take
          // (a chain swap the maker refunded on its side) watched and surfaced.
          void connectJob
            .then(() => scanMakerV2RefundsAfterUnlock(mnemonic))
            .catch(() => undefined);

          const unlockState = buildWalletStatePayload({ unlocking: true });
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          broadcastWalletStateChanged(unlockState);
          return { success: true, state: unlockState };
        } finally {
          passwordUnlockCheckInFlight = false;
          if (releaseOnReturn && isWalletLifecycleCurrent(lifecycleGeneration)) {
            setUnlockingInProgress(false);
          }
        }
      }

      // ----------------------------------------------------------------
      // WALLET_UNLOCK_SESSION — called by the popup after it has already
      // verified the password and decrypted the mnemonic locally (using
      // hash-wasm in the popup process, where WASM works reliably).
      // The background stores the mnemonic and kicks off protocol connections
      // without needing to run any Argon2id WASM itself.
      // ----------------------------------------------------------------
      case "WALLET_UNLOCK_SESSION": {
        if (lifecycleGeneration === undefined || !isWalletLifecycleCurrent(lifecycleGeneration)) {
          return invalidatedUnlockResponse;
        }
        if (!isExtensionInternalSender(sender)) {
          return { success: false, error: "WALLET_UNLOCK_SESSION is extension-internal only" };
        }
        if (isUnlockingInProgress()) return { success: false, error: "Unlock already in progress" };
        setUnlockingInProgress(true);
        let releaseOnReturn = true;
        try {
          const mnemonic: string = data?.mnemonic;
          if (!mnemonic) throw new Error("mnemonic is required");

          // See WALLET_UNLOCK: an unlock waits for a lock that is still ending.
          await walletLifecycle.whenLockSettled();
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }

          const sessionStored = await chrome.storage.local.get([
            STORAGE_KEYS.SAVED_NODE_URL,
            STORAGE_KEYS.SAVED_MAKER_URL,
            STORAGE_KEYS.SAVED_RGB_TRANSPORT,
            STORAGE_KEYS.RGB_MODE,
            STORAGE_KEYS.ARKADE_SERVER_URL,
            STORAGE_KEYS.ARKADE_DELEGATOR_URL,
            STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
            STORAGE_KEYS.ARKADE_VTXO_THRESHOLD,
            STORAGE_KEYS.PROTOCOLS,
            STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
          ]);
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }

          // Verify the supplied mnemonic against the fingerprint stamped at
          // password-set / WALLET_UNLOCK time. Without this, any
          // extension-internal sender (options page, future devtool, a
          // misconfigured component) could hand the background arbitrary
          // bytes and we'd cache them as the active wallet.
          //
          // We MUST NOT trust-on-first-use stamp here: stamping from
          // caller-supplied bytes would let any extension-internal sender
          // racing LockScreen permanently bind the wallet to attacker-chosen
          // entropy. Installs without a fingerprint are migrated at popup-side
          // `unlock()` time, which proves password possession by successfully
          // decrypting MASTER_MNEMONIC_ENCRYPTED (AES-GCM auth tag) before
          // stamping.
          const expectedFingerprint: string | undefined =
            sessionStored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT];
          if (!expectedFingerprint) {
            return {
              success: false,
              error:
                "Wallet fingerprint not stamped. Unlock with password (WALLET_UNLOCK) to migrate.",
            };
          }
          const fingerprint = await computeMnemonicFingerprint(mnemonic);
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          if (fingerprint !== expectedFingerprint) {
            return { success: false, error: "Mnemonic does not match this wallet." };
          }

          // The popup only hands us the mnemonic; load the imported Nostr
          // identity here (wrapped with a mnemonic-derived key) so the signing
          // identity is correct without threading any secret through the RPC.
          const importedNostrSecret = await loadImportedNostrIdentitySecret(mnemonic);
          const nostrIdentityRemoved = await isNostrIdentityRemoved();
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          setWalletMnemonic(mnemonic);
          setNostrIdentitySecret(importedNostrSecret);
          setNostrIdentityRemovedInSession(nostrIdentityRemoved);
          if (
            !(await cacheSession(
              { mnemonic, nostrIdentitySecret: importedNostrSecret, nostrIdentityRemoved },
              () => isWalletLifecycleCurrent(lifecycleGeneration),
            ))
          ) {
            return invalidatedUnlockResponse;
          }
          await markWalletActive();
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }

          releaseOnReturn = false;
          const connectJob = trackWalletLifecycle(
            lifecycleGeneration,
            connectProtocolsAfterUnlock({
              mnemonic,
              stored: sessionStored,
              source: "WALLET_UNLOCK_SESSION",
              generation: lifecycleGeneration,
            }),
          );
          // Site payments wait until this restores the wallet used by sites.
          trackSiteWalletRestore(connectJob);
          const releaseIfCurrent = () => {
            if (isWalletLifecycleCurrent(lifecycleGeneration)) {
              setUnlockingInProgress(false);
              // Protocols that never connected now read as failed, not pending.
              broadcastWalletStateChanged(buildWalletStatePayload());
            }
          };
          void connectJob.then(releaseIfCurrent, releaseIfCurrent);
          // Learn the maker's status for open swaps and keep a refund to take
          // (a chain swap the maker refunded on its side) watched and surfaced.
          void connectJob
            .then(() => scanMakerV2RefundsAfterUnlock(mnemonic))
            .catch(() => undefined);

          const unlockState = buildWalletStatePayload({ unlocking: true });
          if (!isWalletLifecycleCurrent(lifecycleGeneration)) {
            return invalidatedUnlockResponse;
          }
          broadcastWalletStateChanged(unlockState);
          return { success: true, state: unlockState };
        } finally {
          if (releaseOnReturn && isWalletLifecycleCurrent(lifecycleGeneration)) {
            setUnlockingInProgress(false);
          }
        }
      }

      case "WALLET_LOCK": {
        await lockWalletRuntime();
        return { success: true };
      }

      case "CONNECT_PROTOCOL": {
        const { switchExternalNode = false, ...protocolConfig } = data.config as Record<
          string,
          unknown
        > & { switchExternalNode?: boolean };
        const switchExternalNodeRequested = switchExternalNode === true;
        const connectOnce = () =>
          connectProtocolWithStorage({
            protocolManager,
            protocol: data.protocol,
            config: protocolConfig,
            defaultMakerUrl: DEFAULT_MAKER_URL,
            getMnemonic: async () => getWalletMnemonic() ?? (await getSessionMnemonic()),
            onRgbConfiguredChange: (configured) => {
              rgbConfiguredCache = configured;
            },
            onLiquidConfiguredChange: (configured) => {
              liquidConfiguredCache = configured;
            },
          });
        const connectPromise =
          data.protocol === "RGB_LN"
            ? enqueueExternalLightningNodeOperation(async () => {
                const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
                if (!mnemonic) throw new Error("Wallet is locked");
                const selection = await getExternalLightningNodeState();
                if (
                  (selection.selectedNode === "nwc" || selection.selectionIssue === "conflict") &&
                  !switchExternalNodeRequested
                ) {
                  throw new Error(
                    "Confirm switching the external Lightning node from Settings before connecting RLN",
                  );
                }
                let connectedResult: Awaited<ReturnType<typeof connectOnce>> | null = null;
                await switchExternalLightningRuntime({
                  targetNode: "rln",
                  mnemonic,
                  prepareTarget: async () => {
                    connectedResult = await connectOnce();
                  },
                });
                if (!connectedResult)
                  throw new Error("RGB Lightning node connection did not finish");
                return connectedResult;
              })
            : connectOnce();
        // LIQUID has no dedicated reconnect loop to gate on (see
        // ensureAdapterConnected in accounts.ts) — track this explicit,
        // user-triggered connect so a concurrent message handler waits for
        // it instead of racing an immediate isConnected() check.
        if (data.protocol === "LIQUID") {
          trackConnectInFlight(
            "LIQUID",
            connectPromise.then(() => undefined),
          );
        }
        const result = await connectPromise;
        // RGB backings are mutually exclusive: connecting L1 marks it the active
        // (configured) RGB mode; connecting the RLN node switches mode away from L1.
        if (data.protocol === "RGB_L1") {
          rgbL1ConfiguredCache = true;
          const selection = await getExternalLightningNodeState();
          if (selection.selectedNode === "rln") {
            await setExternalLightningNodeSelection(null);
          }
        } else if (data.protocol === "RGB_LN") rgbL1ConfiguredCache = false;
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { ...result, state };
      }

      case "RGB_L1_REPAIR_STORE": {
        const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
        if (!mnemonic) throw new Error("Wallet is locked");
        await repairRgbL1Store({ protocolManager, mnemonic, config: data });
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { success: true, state };
      }

      case "RGB_L1_START_NEW_WALLET": {
        const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
        if (!mnemonic) throw new Error("Wallet is locked");
        await startNewRgbL1Wallet({ protocolManager, mnemonic });
        broadcastWalletStateChanged(buildWalletStatePayload());
        return { success: true };
      }

      case "RGB_L1_CONTINUE_OUTDATED": {
        const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
        if (!mnemonic) throw new Error("Wallet is locked");
        await continueWithOutdatedRgbL1({ protocolManager, mnemonic });
        broadcastWalletStateChanged(buildWalletStatePayload());
        return { success: true };
      }

      case "RGB_L1_REPLACE_CLOUD_BACKUP": {
        const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
        if (!mnemonic) throw new Error("Wallet is locked");
        await ensureAdapterConnected("RGB_L1");
        const result = await replaceRgbL1CloudBackup({
          protocolManager,
          mnemonic,
          confirmedVersion: data.serverVersion,
        });
        broadcastWalletStateChanged(buildWalletStatePayload());
        return result;
      }

      case "RGB_L1_RESTORE_COPY": {
        const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
        if (!mnemonic) throw new Error("Wallet is locked");
        await ensureAdapterConnected("RGB_L1").catch(() => undefined);
        const rgbAssetCount = await restoreRgbL1Copy({
          protocolManager,
          mnemonic,
          id: data.id,
          acceptOutdated: data.acceptOutdated === true,
        });
        broadcastWalletStateChanged(buildWalletStatePayload());
        return { rgbAssetCount };
      }

      case "RGB_L1_SET_VSS_ENABLED": {
        if (typeof data?.enabled !== "boolean") throw new Error("Invalid VSS backup setting");
        const enabled = data.enabled;
        await updateRgbL1VssSettings(
          protocolManager,
          async () => getWalletMnemonic() ?? (await getSessionMnemonic()),
          { enabled },
        );
        return { success: true, enabled };
      }
      case "RGB_L1_SET_VSS_SERVER": {
        if (data?.serverUrl != null && typeof data.serverUrl !== "string") {
          throw new Error("Invalid VSS server URL");
        }
        const serverUrl = data?.serverUrl?.trim() || "";
        await updateRgbL1VssSettings(
          protocolManager,
          async () => getWalletMnemonic() ?? (await getSessionMnemonic()),
          { serverUrl },
        );
        return { success: true, serverUrl: serverUrl || null };
      }

      case "DISCONNECT_PROTOCOL": {
        if (data.protocol === "ARKADE") {
          // The expiry sentinel keeps running: the VTXOs still expire on the server.
          stopVtxoLifecycleAlarm();
        }
        const result = await disconnectProtocolWithStorage({
          protocolManager,
          protocol: data.protocol,
          onRgbConfiguredChange: (configured) => {
            rgbConfiguredCache = configured;
          },
          onLiquidConfiguredChange: (configured) => {
            liquidConfiguredCache = configured;
          },
        });
        if (result.success && (data.protocol === "SPARK" || data.protocol === "ARKADE")) {
          const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
          const configs = stored[STORAGE_KEYS.PROTOCOLS] as StoredProtocolsConfig | undefined;
          sparkEnabledCache = isOptionalAccountEnabled(configs?.spark);
          arkadeEnabledCache = isOptionalAccountEnabled(configs?.arkade);
        }
        if (data.protocol === "RGB_LN") {
          const selection = await getExternalLightningNodeState();
          if (selection.selectedNode === "rln") await setExternalLightningNodeSelection(null);
        }
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { ...result, state };
      }

      case "ENABLE_ACCOUNT": {
        const key = data.protocol === "SPARK" ? "spark" : "arkade";
        await updateStoredProtocols((protocols) => {
          protocols[key] = { ...(protocols[key] ?? {}), enabled: true };
        });
        if (data.protocol === "SPARK") sparkEnabledCache = true;
        else arkadeEnabledCache = true;
        await ensureAdapterConnected(data.protocol);
        if (data.protocol === "SPARK") void startSparkDepositSweepAlarm();
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { success: true, state };
      }

      case "SET_ACTIVE_PROTOCOL": {
        if (!isSiteWalletProtocol(data.protocol)) {
          throw new Error(`${data.protocol} cannot pay for sites`);
        }
        if (protocolManager.getActiveProtocol() !== data.protocol) invalidateDappWalletAuthority();
        await ensureAdapterConnected(data.protocol);
        await protocolManager.setActiveProtocol(data.protocol);
        await saveActiveProtocol(data.protocol);
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { success: true, state };
      }

      case "UPDATE_PROTOCOL_NETWORK": {
        const result = await updateProtocolNetworkWithStorage({
          protocolManager,
          // The popup names the Lightning account by its UI id; the engine
          // registers the adapter as RGB_LN.
          protocol: data.protocol === "RGB" ? "RGB_LN" : data.protocol,
          network: data.network,
          walletMnemonic: getWalletMnemonic(),
          getSessionMnemonic,
          defaultMakerUrl: DEFAULT_MAKER_URL,
          defaultArkadeServerUrl: DEFAULT_ARKADE_SERVER_URL,
        });
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { ...result, state };
      }

      case "UPDATE_ARKADE_LIFECYCLE_SETTINGS": {
        const result = await updateArkadeLifecycleSettingsWithStorage({
          protocolManager,
          delegationEnabled: !!data?.delegationEnabled,
          delegatorUrl: String(data?.delegatorUrl ?? ""),
          vtxoThresholdSeconds: Number(data?.vtxoThresholdSeconds),
          walletMnemonic: getWalletMnemonic(),
          getSessionMnemonic,
          onArkadeConnected: onArkadeConnected,
        });
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { ...result, state };
      }

      case "UPDATE_ARKADE_WALLET_MODE": {
        const result = await updateArkadeWalletModeWithStorage({
          protocolManager,
          walletMode: data?.walletMode === "hd" ? "hd" : "static",
          walletMnemonic: getWalletMnemonic(),
          getSessionMnemonic,
          onArkadeConnected,
        });
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { ...result, state };
      }

      case "CLEAR_RLN_CONFIG": {
        const selectionBeforeClear = await getExternalLightningNodeState();
        const result = await clearRgbConfigWithStorage({
          protocolManager,
          onRgbConfiguredChange: (configured) => {
            rgbConfiguredCache = configured;
          },
        });
        if (selectionBeforeClear.selectedNode === "rln") {
          await setExternalLightningNodeSelection(null);
        }
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { ...result, state };
      }

      case "GET_ACTIVE_PROTOCOL":
        return protocolManager.getActiveProtocol();

      case "GET_SUPPORTED_PROTOCOLS":
        return protocolManager.getSupportedProtocols();

      case "GET_ALL_CONNECTION_INFO": {
        const infoMap = await protocolManager.getAllConnectionInfo();
        return Object.fromEntries(infoMap);
      }

      // ====================================================================
      // Legacy Support (for backward compatibility)
      // ====================================================================

      case "CONNECT_MAKER": {
        const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
        if (!mnemonic) throw new Error("Wallet is locked");
        const selection = await getExternalLightningNodeState();
        if (selection.selectedNode === "nwc" || selection.selectionIssue === "conflict") {
          throw new Error("Choose the RGB Lightning node in Settings before connecting it");
        }
        let connectedResult: Awaited<ReturnType<typeof connectProtocolWithStorage>> | null = null;
        await enqueueExternalLightningNodeOperation(() =>
          switchExternalLightningRuntime({
            targetNode: "rln",
            mnemonic,
            prepareTarget: async () => {
              connectedResult = await connectProtocolWithStorage({
                protocolManager,
                protocol: "RGB_LN",
                config: {
                  protocol: "RGB",
                  nodeUrl: data.nodeUrl,
                  jwt: data.jwt,
                },
                defaultMakerUrl: DEFAULT_MAKER_URL,
                getMnemonic: async () => mnemonic,
                onRgbConfiguredChange: (configured) => {
                  rgbConfiguredCache = configured;
                },
              });
            },
          }),
        );
        const legacyConnectResult = connectedResult as Awaited<
          ReturnType<typeof connectProtocolWithStorage>
        > | null;
        if (!legacyConnectResult) {
          throw new Error("RGB Lightning node connection did not finish");
        }
        const state = buildWalletStatePayload();
        broadcastWalletStateChanged(state);
        return { ...legacyConnectResult, state };
      }

      case "DISCONNECT": {
        const activeProtocol = protocolManager.getActiveProtocol();
        if (activeProtocol) {
          const result = await disconnectProtocolWithStorage({
            protocolManager,
            protocol: activeProtocol,
            onRgbConfiguredChange: (configured) => {
              rgbConfiguredCache = configured;
            },
            onLiquidConfiguredChange: (configured) => {
              liquidConfiguredCache = configured;
            },
          });
          const state = buildWalletStatePayload();
          broadcastWalletStateChanged(state);
          return { ...result, state };
        }
        return { success: true };
      }

      case "GET_CONNECTION_STATUS": {
        const active = protocolManager.getActiveProtocol();
        if (!active) {
          return { connected: false };
        }
        const statusAdapter = protocolManager.getAdapter(active);
        const info = await statusAdapter.getConnectionInfo();
        return {
          connected: statusAdapter.isConnected(),
          makerUrl: info.network,
          hasNode: statusAdapter.supportsSwaps(),
          nodeUrl: info.nodeId,
        };
      }

      // Web app integration (for websites using the extension)
      case "WEBAPP_REQUEST": {
        const senderContext = getWebAppSenderContext(sender);
        return await backgroundMessageHandlers.handleWebAppRequest({
          ...data,
          domain: senderContext.domain,
          origin: senderContext.origin,
          requestedOrigin: data?.params?.origin,
          dappQueue:
            sender?.tab?.id !== undefined &&
            typeof data.queueRequestId === "string" &&
            data.queueRequestId.length > 0 &&
            data.queueRequestId.length <= 128
              ? {
                  tabId: sender.tab.id,
                  documentId: sender.documentId,
                  origin: senderContext.origin,
                  requestId: data.queueRequestId,
                }
              : undefined,
        });
      }

      // Confirmation popup response (from confirmation-popup.js)
      case "CONFIRMATION_RESPONSE":
        return await backgroundMessageHandlers.handleConfirmationResponse(data);

      // kaleidoswap.me Lightning Address registry
      case "KALEIDOSWAP_ME_CHECK":
        return await kaleidoswapMeCheck(String(data?.name ?? ""));

      case "KALEIDOSWAP_ME_CLAIM":
        return await kaleidoswapMeClaim({
          name: String(data?.name ?? ""),
          nostrPubkey: typeof data?.nostrPubkey === "string" ? data.nostrPubkey : undefined,
        });

      case "KALEIDOSWAP_ME_GET_HANDLE":
        return await kaleidoswapMeGetHandle();

      case "KALEIDOSWAP_ME_REFRESH_TARGET":
        return await kaleidoswapMeRefreshTarget();

      case "KALEIDOSWAP_ME_RELEASE":
        return await kaleidoswapMeRelease();

      case "KALEIDOSWAP_ME_LOOKUP":
        return await kaleidoswapMeLookup();

      case "NWC_CONNECT":
        return await nwcConnect({
          relayUrl: typeof data?.relayUrl === "string" ? data.relayUrl : undefined,
          protocolManager,
          showUserConfirmation: showUserConfirmationDetailed,
        });

      case "NWC_DISCONNECT":
        return await nwcDisconnect(String(data?.pubkey ?? ""));

      case "NWC_GET_CONNECTIONS":
        return await nwcGetConnections();

      case "NWC_GET_ACTIVITY":
        return await getNostrDappActivity();

      case "NWC_UPDATE_CONNECTION":
        return await nwcUpdateConnection(String(data?.pubkey ?? ""), {
          label: typeof data?.label === "string" ? data.label : undefined,
          attributedOrigin:
            data?.attributedOrigin === null
              ? null
              : typeof data?.attributedOrigin === "string"
                ? data.attributedOrigin
                : undefined,
        });

      case "LIGHTNING_NWC_CONNECT": {
        const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
        if (!mnemonic) {
          throw new LightningNwcError(
            "CREDENTIAL_UNAVAILABLE",
            "Unlock the wallet before connecting Lightning",
          );
        }
        return enqueueExternalLightningNodeOperation(async () => {
          const selection = await getExternalLightningNodeState();
          if (
            (selection.selectedNode === "rln" ||
              selection.selectedNode === "lnd" ||
              selection.selectionIssue === "conflict") &&
            data?.switchExternalNode !== true
          ) {
            throw new LightningNwcError(
              "INVALID_REQUEST",
              "Confirm switching the external Lightning node before connecting this wallet",
            );
          }
          await switchExternalLightningRuntime({
            targetNode: "nwc",
            mnemonic,
            prepareTarget: () =>
              lightningNwcService.connect({
                connectionUri: String(data?.connectionUri ?? ""),
                mnemonic,
              }),
          });
          const walletState = buildWalletStatePayload();
          broadcastWalletStateChanged(walletState);
          return getLightningStatusView();
        });
      }

      case "LIGHTNING_LND_CONNECT": {
        const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
        if (!mnemonic) {
          throw new LightningLndError(
            "CREDENTIAL_UNAVAILABLE",
            "Unlock the wallet before connecting Lightning",
          );
        }
        return enqueueExternalLightningNodeOperation(async () => {
          const selection = await getExternalLightningNodeState();
          if (
            (selection.selectedNode === "rln" ||
              selection.selectedNode === "nwc" ||
              selection.selectionIssue === "conflict") &&
            data?.switchExternalNode !== true
          ) {
            throw new LightningLndError(
              "INVALID_REQUEST",
              "Confirm switching the external Lightning node before connecting this wallet",
            );
          }
          await switchExternalLightningRuntime({
            targetNode: "lnd",
            mnemonic,
            prepareTarget: () =>
              lightningLndService.connect({
                baseUrl: String(data?.baseUrl ?? ""),
                macaroon: String(data?.macaroon ?? ""),
                mnemonic,
              }),
          });
          const walletState = buildWalletStatePayload();
          broadcastWalletStateChanged(walletState);
          return getLightningStatusView();
        });
      }

      case "LIGHTNING_NWC_DISCONNECT":
        return enqueueExternalLightningNodeOperation(async () => {
          const selection = await getExternalLightningNodeState();
          await lightningNwcService.disconnect({ forget: true });
          if (selection.selectedNode === "nwc") await setExternalLightningNodeSelection(null);
          return getLightningStatusView();
        });

      case "LIGHTNING_LND_DISCONNECT":
        return enqueueExternalLightningNodeOperation(async () => {
          const selection = await getExternalLightningNodeState();
          await lightningLndService.disconnect({ forget: true });
          if (selection.selectedNode === "lnd") await setExternalLightningNodeSelection(null);
          return getLightningStatusView();
        });

      case "LIGHTNING_NWC_SELECT_NODE": {
        const mnemonic = getWalletMnemonic() ?? (await getSessionMnemonic());
        if (!mnemonic) {
          throw new LightningNwcError(
            "CREDENTIAL_UNAVAILABLE",
            "Unlock the wallet before switching Lightning nodes",
          );
        }
        const targetNode = data.node as ExternalLightningNode;
        return enqueueExternalLightningNodeOperation(async () => {
          const selection = await getExternalLightningNodeState();
          if (targetNode === "rln" && !selection.rlnConfigured) {
            throw new LightningNwcError("CREDENTIAL_UNAVAILABLE", "No RGB Lightning node is saved");
          }
          if (targetNode === "nwc" && !selection.nwcConfigured) {
            throw new LightningNwcError("CREDENTIAL_UNAVAILABLE", "No Lightning wallet is saved");
          }
          if (targetNode === "lnd" && !selection.lndConfigured) {
            throw new LightningNwcError("CREDENTIAL_UNAVAILABLE", "No direct LND node is saved");
          }
          if (selection.selectedNode === targetNode && !selection.selectionIssue) {
            if (targetNode === "rln") {
              await prepareSavedRln(mnemonic);
            } else if (targetNode === "nwc") {
              const restored = await lightningNwcService.restore(mnemonic);
              if (!restored.connected) throw new Error("Saved Lightning wallet is offline");
            } else {
              const restored = await lightningLndService.restore(mnemonic);
              if (!restored.connected) throw new Error("Saved Lightning node is offline");
            }
            const walletState = buildWalletStatePayload();
            broadcastWalletStateChanged(walletState);
            return getLightningStatusView();
          }
          await switchExternalLightningRuntime({
            targetNode,
            mnemonic,
            prepareTarget: async () => {
              if (targetNode === "rln") {
                await prepareSavedRln(mnemonic);
                return;
              }
              if (targetNode === "nwc") {
                const restored = await lightningNwcService.restore(mnemonic);
                if (!restored.connected) throw new Error("Saved Lightning wallet is offline");
                return;
              }
              const restored = await lightningLndService.restore(mnemonic);
              if (!restored.connected) throw new Error("Saved Lightning node is offline");
            },
          });
          const walletState = buildWalletStatePayload();
          broadcastWalletStateChanged(walletState);
          return getLightningStatusView();
        });
      }

      case "LIGHTNING_NWC_GET_BALANCE":
        return sanitizeLightningNwcBalance(
          await (await getSelectedExternalLightningWalletService()).getBalance(),
        );

      case "LIGHTNING_NWC_CREATE_INVOICE":
        return sanitizeLightningNwcCreatedInvoice(
          await (
            await getSelectedExternalLightningWalletService()
          ).createInvoice({
            amountSats: data.amountSats,
            ...(data.description != null ? { description: data.description } : {}),
            ...(data.expirySeconds != null ? { expirySeconds: data.expirySeconds } : {}),
            requestId: data.requestId,
          }),
        );

      case "LIGHTNING_NWC_PAY_INVOICE":
        return sanitizeLightningNwcPayment(
          await (
            await getSelectedExternalLightningWalletService()
          ).payInvoice({
            bolt11: data.bolt11,
            ...(data.amountSats != null ? { amountSats: data.amountSats } : {}),
            requestId: data.requestId,
          }),
        );

      case "LIGHTNING_NWC_LOOKUP_INVOICE":
        return sanitizeLightningNwcInvoice(
          await (
            await getSelectedExternalLightningWalletService()
          ).lookupInvoice({
            paymentHash: data.paymentHash,
          }),
        );

      case "LIGHTNING_NWC_LOOKUP_PAYMENT":
        return sanitizeLightningNwcPayment(
          await (
            await getSelectedExternalLightningWalletService()
          ).lookupPayment({
            paymentHash: data.paymentHash,
          }),
        );

      case "LIGHTNING_NWC_LIST_HISTORY":
        return sanitizeLightningNwcHistory(
          await (
            await getSelectedExternalLightningWalletService()
          ).listHistory({
            limit: data.limit ?? 20,
            ...(data.offset != null ? { offset: data.offset } : {}),
          }),
        );

      case "LIGHTNING_NWC_STATUS":
        return getLightningStatusView();

      case "NIP46_GENERATE":
        return await nip46Generate({
          relayUrl: typeof data?.relayUrl === "string" ? data.relayUrl : undefined,
          getWalletSecret: getActiveNostrSecret,
          showUserConfirmation: showNostrSignerConfirmation,
        });

      case "NIP46_DISCONNECT":
        return await nip46Disconnect();

      case "NIP46_GET_SESSION":
        return await nip46GetSession();

      case "NIP46_REVOKE_CLIENT": {
        const clientPubkey = String(data?.clientPubkey ?? "");
        if (!/^[0-9a-f]{64}$/.test(clientPubkey)) {
          return { success: false, error: "Invalid client pubkey" };
        }
        return await nip46RevokeClient(clientPubkey);
      }

      // Re-sync the background's active Nostr identity after the user imports,
      // replaces, or removes it in Settings (the wallet stays unlocked, so the
      // mnemonic is in memory). Persist the new identity and revoke any saved
      // bunker that belongs to the previous signer.
      case "REFRESH_NOSTR_IDENTITY": {
        if (!isExtensionInternalSender(sender)) {
          return { success: false, error: "REFRESH_NOSTR_IDENTITY is extension-internal only" };
        }
        const mnemonic = getWalletMnemonic();
        if (!mnemonic) return { success: false, error: "Wallet is locked" };
        const refreshIsCurrent = () => unlockIsCurrent() && getWalletMnemonic() === mnemonic;
        const payload = data as { mode?: "import" | "revert"; secret?: string } | undefined;
        let updatedKeys: { npub: string; nsec: string } | null = null;
        if (payload?.mode === "import") {
          const secret = typeof payload.secret === "string" ? payload.secret.trim() : "";
          const parsed = importNostrPrivateKey(secret);
          if (!parsed) {
            return { success: false, error: "Invalid key. Expected nsec1… or 64-char hex." };
          }
          await saveImportedNostrIdentity(secret, mnemonic);
          if (!refreshIsCurrent()) return invalidatedUnlockResponse;
          updatedKeys = { npub: parsed.npub, nsec: parsed.nsec };
        } else if (payload?.mode === "revert") {
          await clearImportedNostrIdentity();
          await clearNostrIdentityRemoved();
          if (!refreshIsCurrent()) return invalidatedUnlockResponse;
          const derived = resolveNostrKeysFromWalletSecret(mnemonic);
          updatedKeys = { npub: derived.npub, nsec: derived.nsec };
        }
        const importedNostrSecret = await loadImportedNostrIdentitySecret(mnemonic);
        const nostrIdentityRemoved = await isNostrIdentityRemoved();
        if (!refreshIsCurrent()) return invalidatedUnlockResponse;
        const previousNostrPubkey = activeNostrPubkey(mnemonic) ?? null;
        const nostrPubkey = nostrIdentityRemoved
          ? null
          : resolveActiveNostrKeys({ mnemonic, importedIdentitySecret: importedNostrSecret })
              .publicKey;
        // Site consent not yet tied to an identity stays with the previous one.
        if (previousNostrPubkey !== nostrPubkey) {
          await settleUnboundNostrConsents(previousNostrPubkey);
          if (!refreshIsCurrent()) return invalidatedUnlockResponse;
        }
        setNostrIdentitySecret(importedNostrSecret);
        setNostrIdentityRemovedInSession(nostrIdentityRemoved);
        if (
          !(await cacheSession(
            { mnemonic, nostrIdentitySecret: importedNostrSecret, nostrIdentityRemoved },
            refreshIsCurrent,
          ))
        ) {
          return invalidatedUnlockResponse;
        }
        // A removed account signs nothing, so a saved bunker goes with it.
        if (nostrIdentityRemoved) await nip46Disconnect();
        else await nip46DisconnectIfSignerChanged(getActiveNostrSecret);
        // Point the kaleidoswap.me NIP-05 handle at the identity now in use.
        await kaleidoswapMeSyncNostrPubkey(nostrPubkey).catch((err) =>
          log.warn("[Background] NIP-05 handle sync failed:", err),
        );
        return updatedKeys ? { success: true, ...updatedKeys } : { success: true };
      }

      case "TEST_FAUCET_DRIP": {
        if (!isExtensionInternalSender(sender)) {
          return { error: "TEST_FAUCET_DRIP is extension-internal only" };
        }
        const mnemonic = getWalletMnemonic();
        if (!mnemonic) throw new Error("Wallet is locked");
        if (isNostrIdentityRemovedInSession()) throw nostrAccountRemovedError();
        const { privateKey } = resolveActiveNostrKeys({
          mnemonic,
          importedIdentitySecret: getNostrIdentitySecret(),
        });
        return await runTestFaucetDrip({
          deps,
          rgb: data?.rgb === true,
          liquid: data?.liquid === true,
          nostrSecretKeyHex: privateKey,
        });
      }

      case "HANDLE_URI_INTENT": {
        const uri = String(data?.uri ?? "");
        await parkPendingUri(uri);
        return { handled: true, uri };
      }

      // Content-script-callable: forward bitcoin:/lightning:/lnurl: clicks
      // from any page. Stricter than HANDLE_URI_INTENT — only the allowed
      // schemes pass and the URI is length-capped so a malicious page can't
      // stuff junk into storage.
      case "OPEN_URI_INTENT_FROM_PAGE": {
        const raw = String(data?.uri ?? "");
        if (raw.length > 4096) {
          throw new Error("URI too long");
        }
        const schemeMatch = raw.match(/^([a-z+]+):/i);
        if (!schemeMatch) throw new Error("Missing URI scheme");
        const scheme = schemeMatch[1].toLowerCase();
        const ALLOWED = new Set(["bitcoin", "lightning", "web+lightning", "lnurl"]);
        if (!ALLOWED.has(scheme)) {
          throw new Error(`URI scheme not handled: ${scheme}`);
        }
        // eslint-disable-next-line no-control-regex
        if (/[\x00-\x1f\x7f]/.test(raw)) {
          throw new Error("URI contains control characters");
        }
        await parkPendingUri(raw);
        // Surface the wallet so the click has a visible effect. The page click
        // that triggered this message is the user gesture `sidePanel.open()`
        // requires; if the browser refuses anyway the URI stays parked and the
        // send flow picks it up when the user opens the wallet themselves.
        await openWalletForUri(sender?.tab?.id);
        return { handled: true, uri: raw };
      }

      // LNURL flows initiated from the extension UI (not from dApps).
      // These skip dApp origin validation — they are called by the popup
      // directly, not via WEBAPP_REQUEST.
      case "UI_LNURL_AUTH": {
        const lnurl = String(data?.lnurl ?? "");
        const resolved = await resolveLnurlAuth(lnurl);
        const mnemonic = getWalletMnemonic();
        if (!mnemonic) throw new Error("Wallet is locked");
        const linking = deriveLnurlAuthKey(mnemonic, resolved.host);
        await performLnurlAuth(resolved, hexToBytes(linking.privateKey));
        return { success: true, domain: resolved.host, key: linking.publicKey };
      }

      case "UI_LNURL_WITHDRAW": {
        const lnurl = String(data?.lnurl ?? "");
        const resolved = await resolveLnurlWithdraw(lnurl);
        const requestedSats =
          typeof data?.amountSats === "number"
            ? data.amountSats
            : Math.floor(resolved.maxWithdrawable / 1000);
        const requestedMsat = requestedSats * 1000;
        if (requestedMsat < resolved.minWithdrawable || requestedMsat > resolved.maxWithdrawable) {
          throw new Error(
            `Withdraw amount ${requestedSats} sat outside service range ` +
              `[${Math.ceil(resolved.minWithdrawable / 1000)}, ` +
              `${Math.floor(resolved.maxWithdrawable / 1000)}]`,
          );
        }
        // Create an invoice via the active adapter, then call the LNURL callback.
        const active = protocolManager.getActiveProtocol();
        await ensureAdapterConnected(active).catch(() => {});
        const adapter = protocolManager.getActiveAdapter();
        const invoiceResult = await adapter.createInvoice({
          amount: requestedSats,
          description: resolved.defaultDescription || undefined,
        });
        await requestLnurlWithdraw(resolved, invoiceResult.invoice, requestedMsat);
        return {
          success: true,
          invoice: invoiceResult.invoice,
          amountSats: requestedSats,
          domain: resolved.domain,
          minWithdrawableSats: Math.ceil(resolved.minWithdrawable / 1000),
          maxWithdrawableSats: Math.floor(resolved.maxWithdrawable / 1000),
          description: resolved.defaultDescription,
        };
      }

      // Returns the resolved LNURL-withdraw metadata so the UI can show the
      // amount range before committing.
      case "UI_LNURL_WITHDRAW_RESOLVE": {
        const lnurl = String(data?.lnurl ?? "");
        const resolved = await resolveLnurlWithdraw(lnurl);
        return {
          domain: resolved.domain,
          minWithdrawableSats: Math.ceil(resolved.minWithdrawable / 1000),
          maxWithdrawableSats: Math.floor(resolved.maxWithdrawable / 1000),
          description: resolved.defaultDescription,
        };
      }

      // Returns the resolved LNURL-auth metadata so the UI can show the domain.
      case "UI_LNURL_AUTH_RESOLVE": {
        const lnurl = String(data?.lnurl ?? "");
        const resolved = await resolveLnurlAuth(lnurl);
        return { domain: resolved.host, k1: resolved.k1 };
      }

      default:
        throw new Error(`Unknown action: ${action}`);
    }
  } catch (error: unknown) {
    log.error(`[Background] Error handling ${action}:`, describeError(error), error);
    throw error;
  }
}

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Get protocol manager instance (for debugging)
 */
globalThis.getProtocolManager = () => protocolManager;

// QA-only hooks. Compiled in only when the build was produced with
// VITE_ENABLE_RGB_L1_QA_HOOKS=true in a non-production mode (see the `define`
// blocks in build-scripts.js / vite.config.ts) — normal shipped builds replace
// the flag with '' and this whole block is dead-code-eliminated.
if (process.env.VITE_ENABLE_RGB_L1_QA_HOOKS === "true") {
  /**
   * QA helper for on-device RGB-L1 (node-less, rgb-lib WASM) validation. Connects
   * the RGB_L1 adapter with the unlocked session mnemonic, then reports the BTC
   * address, balance and assets. Defaults to KaleidoSwap custom signet (Mutinynet)
   * with our indexer + proxy, so a bare call works:
   *   await testRgbL1()
   *   await testRgbL1({ network: 'regtest', indexerUrl: '…' })
   * The 13 MB wasm is fetched + instantiated on this first call (lazy).
   */
  globalThis.testRgbL1 = async (opts?: {
    indexerUrl?: string;
    network?: string;
    transportEndpoints?: string[];
  }) => {
    return enqueueRgbLifecycleOperation(async () => {
      const mnemonic = getWalletMnemonic();
      if (!mnemonic) throw new Error("wallet is locked — unlock first");
      const network = (opts?.network ?? DEFAULT_RGB_L1_NETWORK) as
        "mainnet" | "signet" | "regtest" | "testnet";
      await protocolManager.connect("RGB_L1", {
        protocol: "RGB_L1",
        mnemonic,
        indexerUrl: opts?.indexerUrl ?? getDefaultRgbL1Indexer(network),
        network,
        transportEndpoints: opts?.transportEndpoints ?? [getDefaultRgbL1Proxy(network)],
        ...(await resolveRgbL1BfaOptions(network)),
      } as unknown as ProtocolConfig);
      const adapter = protocolManager.getAdapter("RGB_L1");
      const [address, btcBalance, assets] = await Promise.all([
        adapter.getReceiveAddress(),
        adapter.getBtcBalance(),
        adapter.listAssets(),
      ]);
      log.info("[testRgbL1] connected", { address, btcBalance, assetCount: assets.length });
      return { address, btcBalance, assets };
    });
  };

  (
    globalThis as unknown as {
      qaRgbL1IssueNia?: (opts?: {
        ticker?: string;
        name?: string;
        precision?: number;
        amounts?: number[];
      }) => Promise<Record<string, unknown>>;
    }
  ).qaRgbL1IssueNia = async (opts?: {
    ticker?: string;
    name?: string;
    precision?: number;
    amounts?: number[];
  }) => {
    await globalThis.testRgbL1?.({ network: DEFAULT_RGB_L1_NETWORK });
    const lazyAdapter = protocolManager.getAdapter("RGB_L1") as unknown as {
      getLoadedAdapter?: () => Promise<{
        qaIssueAssetNia?: (params?: typeof opts) => Promise<Record<string, unknown>>;
      }>;
    };
    const adapter = await lazyAdapter.getLoadedAdapter?.();
    if (!adapter?.qaIssueAssetNia) throw new Error("RGB-L1 QA issue hook is unavailable");
    const result = await adapter.qaIssueAssetNia(opts);
    log.info("[qaRgbL1IssueNia] issued test asset", { ticker: result.ticker });
    return result;
  };
}

// ============================================================================
// Service Worker Keep-Alive Mechanism
// ============================================================================

// Chrome's Manifest V3 service workers can be terminated by Chrome to save resources.
// We implement a keep-alive mechanism to maintain connection state and respond quickly.

// Method 1: Keep service worker awake during active connections
let keepAliveInterval: NodeJS.Timeout | null = null;

function startKeepAlive() {
  if (keepAliveInterval) clearInterval(keepAliveInterval); // Prevent stacking if called multiple times

  log.info("[Background] Starting keep-alive mechanism");

  // Send periodic messages to self to keep worker active — but only while
  // something genuinely needs a live worker:
  //  - unlocked wallet: in-memory funds listeners (Arkade incoming funds,
  //    Spark events) die if the worker sleeps;
  //  - live NWC wallet-service subscriptions: raw relay WebSocket frames do
  //    not reliably extend the SW lifetime on their own;
  //  - an open approval popup: the page's request lives in this worker, so a
  //    restart while the user decides would drop the answer.
  // A locked wallet with no NWC session lets the worker sleep (alarms still
  // fire for sweeps/lifecycle).
  keepAliveInterval = setInterval(() => {
    const needsLiveWorker =
      getWalletMnemonic() !== null ||
      hasLiveNwcSubscriptions() ||
      hasPendingIntents() ||
      hasPendingConfirmations();

    if (needsLiveWorker) {
      // Keep worker alive by triggering a lightweight operation
      chrome.runtime.sendMessage({ action: "KEEP_ALIVE" }).catch(() => {
        // Ignore errors - this is just a keep-alive ping
      });
    }
  }, 20000); // Every 20 seconds
}

// One registration is sufficient: the setInterval below survives the SW
// lifetime, and onStartup/onInstalled wake the SW which restarts this
// top-level code anyway.
startKeepAlive();

// ============================================================================
// Side Panel Support (Manifest V3)
// ============================================================================

// Open side panel when user clicks the extension icon
if (chrome.sidePanel) {
  chrome.action.onClicked.addListener(async (tab) => {
    if (tab.id) {
      try {
        await chrome.sidePanel.open({ tabId: tab.id });
        log.info("[Background] Side panel opened for tab:", tab.id);
      } catch (error) {
        log.warn("[Background] Failed to open side panel:", error);
        // Fallback: open popup if side panel fails (e.g., on unsupported browsers)
        chrome.action.setPopup({ popup: POPUP_VIEW_URL });
      }
    }
  });
  log.info("[Background] Side panel support enabled");
} else {
  // Fallback for browsers that don't support sidePanel API yet
  log.info("[Background] Side panel API not available, using popup fallback");
  chrome.action.setPopup({ popup: POPUP_VIEW_URL });
}

// Deep-link handler for bitcoin: / lightning: URIs that open in a tab
// instead of routing through protocol_handlers.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url || tab.url;
  if (!url) return;
  const lower = url.toLowerCase();
  if (
    lower.startsWith("bitcoin:") ||
    lower.startsWith("lightning:") ||
    lower.startsWith("web+lightning:") ||
    lower.startsWith("lnurl:")
  ) {
    void parkPendingUri(url)
      .then(() => openWalletForUri(tabId))
      .catch(() => {});
  }
});

log.info("[Background] Multi-protocol service worker ready");
log.info("[Background] Tip: Use getProtocolManager() in console for debugging");
