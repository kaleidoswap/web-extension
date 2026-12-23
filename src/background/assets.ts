import { assertArkadeSwapEnvironment } from "./swap-environments";
import { fetchPrices, getPrice } from "@/lib/assets/price-service";
import {
  getFlashnetBalanceWire,
  getFlashnetRewardsPayoutsWire,
  getFlashnetRewardsWire,
} from "@/background/flashnet";
import { getErrorMessage } from "@/lib/error";
import { findListedRgbContract, rgbContractMetadata } from "@/lib/assets/rgb-contract-metadata";
import type { RgbL1DappExtensions } from "@/protocols/rgb-l1/dapp-extensions";
import { log } from "@/lib/log";
import { sweepExpiredRgbL1Transfers, type RgbExpirySweepAdapter } from "./rgb-expiry-sweep";
import { arkadeClientManager } from "@/protocols/arkade/client-manager";
import { hasArkadeIntentsVenue, requireArkadeIntentsVenue } from "./arkade-intents-session";
import {
  ensureArkadeIntentsInitialized,
  getArkadeIntentsConfig,
  currentArkadeNetwork,
  getArkadeIntentsCard,
  resolveEffectiveProvider,
  resolveSolverEndpoint,
  resolveSolvers,
  setArkadeIntentsConfig,
} from "@/background/arkade-intents";
import { fundArkadeIntentsSend, quoteArkadeIntentsSend } from "@/background/arkade-intents-send";
import {
  claimArkadeIntentsReceive,
  quoteArkadeIntentsReceive,
} from "@/background/arkade-intents-receive";
import {
  invalidateArkadeIntentsLockups,
  listArkadeIntentsSwaps,
  refundArkadeIntentsSwap,
} from "@/background/arkade-intents-swaps";
import { kaleidoClientManager } from "@/protocols/rgb/client-manager";
import { sparkClientManager } from "@/protocols/spark/client-manager";
import {
  WALLET_ENGINE_BACKEND,
  type WalletEngineBackend,
} from "@/lib/runtime/wallet-engine-backend";
import { getLightningSpendableBalanceSat } from "@/lib/wallet/node-info";
import { scheduleRgbL1VssBackup } from "@/background/vss";
import type {
  IProtocolAdapter,
  ProtocolType,
  TransactionFilter,
  UnifiedAsset,
} from "@/protocols/types/base";
import { CapabilityError, ConfigurationError, ValidationError } from "@/protocols/types/base";
import {
  type MiddlewareDeps,
  withProtocolAdapter,
  withResolvedAdapter,
} from "@/background/middleware";
import { withTimeout } from "@/protocols/spark/helpers";
import { bigintToWireInteger, toCloneSafe } from "@/lib/runtime/integer-wire";
import { asRgbMintOperations } from "@kaleidoswap/wallet-engine";
import { flagReceivedMintLocks, mapRgbLibTransfers } from "@/lib/transfers/rgb-lib-transfers";
import type { NodeSwap } from "@/lib/runtime/background-api-protocol";
import { colorableSatsByTxid } from "@/lib/transfers/onchain-btc-movement";
import { recordDelegationResult } from "./arkade-vtxo-guard";
import { delegatableVtxos } from "./arkade-vtxo-lifecycle";
import { readArkadeSendTerms, readArkadeTxConfirmed } from "./arkade-send-terms";
import { readCancelledRgbSends } from "./rgb-cancel-send";
import {
  DEFAULT_RGB_L1_NETWORK,
  getDefaultRgbL1Indexer,
  resolveRgbL1TransportEndpoints,
} from "@/lib/config";
import { buildRgbL1Snapshot, writeRgbL1Snapshot } from "@/lib/rgb-l1-diagnostics";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

export const UNHANDLED_ASSET_MESSAGE = Symbol("UNHANDLED_ASSET_MESSAGE");

export interface NodeSwapHistory {
  maker: NodeSwap[];
  taker: NodeSwap[];
}

function normalizeNodeSwapHistory(value: unknown): NodeSwapHistory {
  const history =
    value && typeof value === "object" ? (value as { maker?: unknown; taker?: unknown }) : {};
  return {
    maker: Array.isArray(history.maker) ? (history.maker as NodeSwap[]) : [],
    taker: Array.isArray(history.taker) ? (history.taker as NodeSwap[]) : [],
  };
}

export async function listRgbLnSwaps(
  adapter: IProtocolAdapter,
  backend: WalletEngineBackend = WALLET_ENGINE_BACKEND,
  listLegacySwaps: () => Promise<unknown> = async () => {
    const swapClient = kaleidoClientManager.getClient();
    if (!swapClient.hasNode()) return { maker: [], taker: [] };
    return swapClient.rln.listSwaps();
  },
): Promise<NodeSwapHistory> {
  if (backend === "legacy") {
    return normalizeNodeSwapHistory(await listLegacySwaps());
  }

  if (!adapter.executeProtocolOperation) {
    throw new CapabilityError("RGB_LN operation not supported", "RGB_LN", "listSwaps");
  }
  return normalizeNodeSwapHistory(await adapter.executeProtocolOperation("listSwaps", undefined));
}

/**
 * Normalize rgb-lib (WASM) unified transactions → the `NodeTransaction` shape.
 * The engine (RgbLibWasmAdapter, beta.24+) already maps rgb-lib's raw type to a
 * stable `protocolData.transactionType` ("User", "RgbSend" or "CreateUtxos")
 * so the activity view can label wallet-internal RGB transactions; the
 * `?? "User"` keeps us safe against an older engine.
 */
function mapRgbLibTransactions(raw: unknown): Record<string, unknown>[] {
  const list = Array.isArray(raw) ? raw : [];
  return (list as Record<string, unknown>[]).map((t) => {
    const protocolData = (t.protocolData ?? {}) as Record<string, unknown>;
    const confTime = (protocolData.confirmationTime ?? protocolData.confirmation_time) as
      { height?: number; timestamp?: number } | undefined;
    const isReceive = t.type === "receive";
    const rawAmount = t.amount ?? 0;
    const amount = typeof rawAmount === "bigint" ? bigintToWireInteger(rawAmount) : rawAmount;
    return toCloneSafe({
      transaction_type: protocolData.transactionType ?? protocolData.transaction_type ?? "User",
      txid: t.id ?? protocolData.txid,
      received: isReceive ? amount : 0,
      sent: isReceive ? 0 : amount,
      fee: protocolData.fee,
      confirmation_time: confTime,
    });
  });
}

/**
 * Attach `colorable_sats` to CreateUtxos rows so the activity view can count
 * the sats moved out of the spendable balance, not just the fee. Best effort:
 * rows pass through unchanged when the unspents can't be read.
 */
async function withColorableSats(
  adapter: IProtocolAdapter,
  transactions: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  if (!adapter.listRgbUnspents) return transactions;
  if (!transactions.some((t) => t.transaction_type === "CreateUtxos")) return transactions;
  try {
    const byTxid = colorableSatsByTxid(await adapter.listRgbUnspents());
    return transactions.map((t) => {
      const sats =
        t.transaction_type === "CreateUtxos" ? byTxid.get(String(t.txid ?? "")) : undefined;
      return sats ? { ...t, colorable_sats: sats } : t;
    });
  } catch (err) {
    log.warn("LIST_NODE_TRANSACTIONS: could not read colorable UTXOs:", err);
    return transactions;
  }
}

/**
 * Infer the owning protocol from an asset ID's prefix when the caller didn't
 * pass one explicitly. RGB asset IDs always start with "rgb:" — routing them
 * to the active adapter (which may be SPARK/ARKADE) results in spurious
 * "Asset not found" errors.
 */
function inferProtocolFromAssetId(assetId: unknown): ProtocolType | undefined {
  if (typeof assetId !== "string") return undefined;
  if (assetId.startsWith("rgb:")) return "RGB_LN";
  return undefined;
}

/**
 * Sync the node-less RGB-L1 wallet (if connected) before a read. rgb-lib only
 * learns of incoming RGB transfers / on-chain UTXOs after a refresh, so asset,
 * transfer and tx lists are stale until this runs. Best-effort + no-op for RLN.
 *
 * rgb-lib's refresh+sync is heavy and serialized through the single-threaded
 * wasm queue, yet one popup open fires several reads (assets, transfers,
 * on-chain balance) that each want a fresh sync. Coalesce them: run at most one
 * sync per window, and let concurrent callers await the same in-flight sync, so
 * the dashboard hydrates after a single sync instead of N back-to-back ones. An
 * explicit user refresh passes `{ force: true }` to bypass the window.
 */
const RGB_L1_REFRESH_COALESCE_MS = 8_000;
let lastRgbL1RefreshAt = 0;
let inFlightRgbL1Refresh: Promise<void> | null = null;

/**
 * Store the raw state of every unsettled RGB-L1 transfer for the diagnostics
 * export. Best-effort: a failure here must not turn a good refresh into a bad one.
 */
async function recordRgbL1Snapshot(adapter: {
  listTransfers?: (opts?: { asset_id?: string }) => Promise<unknown>;
}): Promise<void> {
  try {
    const raw = await adapter.listTransfers?.();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const l1 =
      (stored?.[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined)
        ?.rgbL1 ?? {};
    const network = String(l1.network ?? DEFAULT_RGB_L1_NETWORK) as
      "mainnet" | "signet" | "regtest" | "testnet";
    await writeRgbL1Snapshot(
      buildRgbL1Snapshot(raw, {
        network,
        indexerUrl: String(l1.indexerUrl ?? getDefaultRgbL1Indexer(network)),
        transportEndpoints: resolveRgbL1TransportEndpoints(l1.transportEndpoints, network),
      }),
    );
  } catch (e) {
    log.warn("[RGB-L1] could not record diagnostics snapshot:", getErrorMessage(e));
  }
}

export async function refreshRgbL1(
  deps: MiddlewareDeps,
  opts?: { force?: boolean },
): Promise<void> {
  let adapter;
  try {
    adapter = deps.protocolManager.getAdapter("RGB_L1");
  } catch {
    log.info("[RGB-L1] refreshRgbL1: adapter not registered");
    return; // not registered
  }
  if (!adapter?.isConnected()) {
    log.info("[RGB-L1] refreshRgbL1: adapter not connected");
    return;
  }
  if (inFlightRgbL1Refresh) return inFlightRgbL1Refresh;
  if (!opts?.force && Date.now() - lastRgbL1RefreshAt < RGB_L1_REFRESH_COALESCE_MS) return;
  inFlightRgbL1Refresh = (async () => {
    try {
      // Expired transfers first, so the refresh below does not retry them.
      await sweepExpiredRgbL1Transfers(adapter as RgbExpirySweepAdapter);
      await adapter.refreshBalances();
      // A refresh can settle an incoming transfer (RGB-L1 state cannot be rebuilt
      // from the seed), so back up whenever we sync — not just on explicit
      // REFRESH_BALANCES. Debounced + `backupRequired`-gated, so read-path polls
      // that settle nothing never upload.
      scheduleRgbL1VssBackup(deps.protocolManager);
      await recordRgbL1Snapshot(adapter);
    } catch (e) {
      // Best-effort: callers read stale data rather than fail. But never silent;
      // a stuck transfer is undiagnosable without the sync/refresh error.
      log.warn("[RGB-L1] refreshRgbL1 failed:", getErrorMessage(e));
    } finally {
      lastRgbL1RefreshAt = Date.now();
      inFlightRgbL1Refresh = null;
    }
  })();
  return inFlightRgbL1Refresh;
}

// Node-backed RGB_LN needs the same treatment as RGB_L1: an RLN node only learns
// about new incoming/outgoing transfers (BTC + RGB assets) after a sync, and its
// read endpoints (balance/transfers/payments) return stale data until then. The
// deposit-detection poller and the activity view read those endpoints, so without
// a sync-before-read an incoming RLN payment or a settled withdrawal is never
// reflected. `refreshBalances()` on the WDK adapter runs `refreshTransfers`
// (full node sync). Coalesced so the 5s deposit poll doesn't sync back-to-back.
const RGB_LN_REFRESH_COALESCE_MS = 8_000;
let lastRgbLnRefreshAt = 0;
let inFlightRgbLnRefresh: Promise<void> | null = null;

export async function refreshRgbLn(
  deps: MiddlewareDeps,
  opts?: { force?: boolean },
): Promise<void> {
  let adapter;
  try {
    adapter = deps.protocolManager.getAdapter("RGB_LN");
  } catch {
    return; // not registered
  }
  if (!adapter?.isConnected()) return;
  if (inFlightRgbLnRefresh) return inFlightRgbLnRefresh;
  if (!opts?.force && Date.now() - lastRgbLnRefreshAt < RGB_LN_REFRESH_COALESCE_MS) return;
  inFlightRgbLnRefresh = (async () => {
    try {
      await adapter.refreshBalances();
    } catch {
      /* best-effort */
    } finally {
      lastRgbLnRefreshAt = Date.now();
      inFlightRgbLnRefresh = null;
    }
  })();
  return inFlightRgbLnRefresh;
}

const LIQUID_SNAPSHOT_TTL_MS = 30_000;
const PER_PROTOCOL_ASSET_TIMEOUT_MS = 8_000;
const LIQUID_RATE_LIMIT_COOLDOWN_MS = 120_000;
// Min interval between FORCED Liquid rescans requested by deposit detection.
// The deposit screen polls every 5s; without this bound each poll would run a
// full Esplora scan back-to-back. With it, detection sees fresh chain state
// every ~10s while awaiting funds, instead of riding the 20s/30s read TTLs.
const LIQUID_DETECT_REFRESH_MIN_MS = 10_000;
let lastLiquidDetectRefreshAt = 0;
type LiquidSnapshot = {
  assets: UnifiedAsset[];
  balance: { confirmed: number; unconfirmed: number; total: number };
  fetchedAt: number;
};
let liquidSnapshot: LiquidSnapshot | null = null;
let inFlightLiquidSnapshot: Promise<LiquidSnapshot> | null = null;
let liquidRateLimitedUntil = 0;
// After a Liquid broadcast the local wallet still holds the pre-send state:
// the wdk applies nothing locally and coalesces forced syncs inside a short
// window after the send's own. The next snapshot therefore rescans first,
// once that window has passed, instead of stamping stale state as fresh.
const LIQUID_POST_SEND_RESCAN_DELAY_MS = 3_000;
let liquidRescanDueAt = 0;
// The due time also lives in local storage: a worker evicted before the
// rescan ran must still rescan on its first read, not list the spent inputs.
const LIQUID_RESCAN_DUE_KEY = "liquid_rescan_due_at";
// The load is single-flight: every read awaits the same promise, so no read
// can run ahead of it and build a snapshot from the pre-send state the marker
// says to rescan first.
let liquidRescanMarkerLoad: Promise<void> | null = null;

function loadPersistedLiquidRescanMarker(): Promise<void> {
  if (!liquidRescanMarkerLoad) {
    liquidRescanMarkerLoad = (async () => {
      const stored = await chrome.storage.local
        .get(LIQUID_RESCAN_DUE_KEY)
        .catch(() => ({}) as Record<string, unknown>);
      const dueAt = Number((stored as Record<string, unknown>)[LIQUID_RESCAN_DUE_KEY] ?? 0);
      if (dueAt > 0 && liquidRescanDueAt === 0) {
        liquidRescanDueAt = dueAt;
        liquidSnapshot = null;
      }
    })();
  }
  return liquidRescanMarkerLoad;
}

/** Whether a rescan a broadcast asked for is still owed. */
export function isLiquidRescanPending(): boolean {
  return liquidRescanDueAt > 0;
}

/** Remember how to reach the adapters, so a later broadcast with no deps can still schedule its rescan. */
export function rememberLiquidSnapshotDeps(deps: MiddlewareDeps): void {
  liquidSnapshotDeps = deps;
}
// Bumped on every broadcast. A snapshot build that started before a
// broadcast read state the broadcast has since changed, and must not be
// cached as fresh however far it got.
let liquidBroadcastGeneration = 0;
let liquidPostSendTimer: ReturnType<typeof setTimeout> | null = null;
let liquidSnapshotDeps: MiddlewareDeps | null = null;

/**
 * A Liquid transaction from this wallet was just broadcast: drop the cached
 * snapshot, make the next read rescan the chain, and schedule that rescan in
 * the worker so it happens even when the popup that sent has already closed.
 */
export function noteLiquidTransactionBroadcast(deps?: MiddlewareDeps): void {
  liquidSnapshot = null;
  liquidBroadcastGeneration++;
  liquidRescanDueAt = Date.now() + LIQUID_POST_SEND_RESCAN_DELAY_MS;
  // This broadcast is newer than anything persisted: nothing to load.
  liquidRescanMarkerLoad = Promise.resolve();
  chrome.storage.local.set({ [LIQUID_RESCAN_DUE_KEY]: liquidRescanDueAt }).catch(() => undefined);
  if (deps) liquidSnapshotDeps = deps;
  scheduleLiquidPostSendRescan(deps ?? liquidSnapshotDeps, LIQUID_POST_SEND_RESCAN_DELAY_MS);
}

function scheduleLiquidPostSendRescan(deps: MiddlewareDeps | null, delayMs: number): void {
  if (!deps) return;
  if (liquidPostSendTimer) clearTimeout(liquidPostSendTimer);
  liquidPostSendTimer = setTimeout(() => {
    liquidPostSendTimer = null;
    getLiquidSnapshot(deps, { force: true }).catch(() => null);
  }, delayMs);
}

/**
 * The rescan a broadcast asked for, once its due time has passed. Clears the
 * request only when it succeeded and no newer broadcast has replaced it; on
 * failure it stays pending, the worker retries, and the error propagates so
 * no snapshot is built from state the rescan was meant to replace.
 */
async function performDueLiquidRescan(adapter: IProtocolAdapter, deps: MiddlewareDeps) {
  // Re-read the due time after every wait: a broadcast during the wait
  // pushes it out, and that later send deserves its own window too.
  for (;;) {
    const wait = liquidRescanDueAt - Date.now();
    if (wait <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const dueAt = liquidRescanDueAt;
  try {
    await adapter.refreshBalances();
  } catch (err) {
    log.warn("[Liquid] post-send rescan failed; keeping it pending", err);
    scheduleLiquidPostSendRescan(deps, LIQUID_POST_SEND_RESCAN_DELAY_MS);
    throw err;
  }
  if (liquidRescanDueAt === dueAt) {
    liquidRescanDueAt = 0;
    await chrome.storage.local.remove(LIQUID_RESCAN_DUE_KEY).catch(() => undefined);
  }
}

function isLiquidRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /429|too many requests|rate limit/i.test(message);
}

function getLiquidAdapter(deps: MiddlewareDeps): IProtocolAdapter | null {
  try {
    const adapter = deps.protocolManager.getAdapter("LIQUID");
    return adapter?.isConnected() ? adapter : null;
  } catch {
    return null;
  }
}

function deriveLiquidBtcBalance(assets: UnifiedAsset[]): {
  confirmed: number;
  unconfirmed: number;
  total: number;
} {
  const lbtc = assets.find((asset) => asset.protocol === "LIQUID" && asset.layer === "BTC_LIQUID");
  const total = Number(lbtc?.balance?.total ?? lbtc?.balance?.available ?? 0);
  const pending = Number(lbtc?.balance?.pending ?? 0);
  return {
    confirmed: Math.max(0, total - pending),
    unconfirmed: pending,
    total,
  };
}

async function getLiquidSnapshot(
  deps: MiddlewareDeps,
  opts?: { force?: boolean },
): Promise<LiquidSnapshot | null> {
  liquidSnapshotDeps = deps;
  await loadPersistedLiquidRescanMarker();
  const adapter = getLiquidAdapter(deps);
  if (!adapter) {
    liquidSnapshot = null;
    inFlightLiquidSnapshot = null;
    return null;
  }

  if (Date.now() < liquidRateLimitedUntil) {
    if (liquidSnapshot) return liquidSnapshot;
    log.warn("[Liquid] Esplora rate-limit cooldown active; skipping Liquid scan");
    return null;
  }

  if (
    !opts?.force &&
    liquidSnapshot &&
    // A snapshot inside its TTL still yields to an owed rescan: it was built
    // from state a broadcast has since changed.
    liquidRescanDueAt === 0 &&
    Date.now() - liquidSnapshot.fetchedAt < LIQUID_SNAPSHOT_TTL_MS
  ) {
    return liquidSnapshot;
  }
  if (inFlightLiquidSnapshot) {
    // A build that started before a broadcast is answering with state the
    // broadcast has changed. Let it finish (it will not cache), then build
    // again rather than hand its answer out.
    if (liquidRescanDueAt === 0) return inFlightLiquidSnapshot;
    await inFlightLiquidSnapshot.catch(() => null);
    if (inFlightLiquidSnapshot) return inFlightLiquidSnapshot;
  }

  inFlightLiquidSnapshot = (async () => {
    const t0 = Date.now();
    try {
      for (;;) {
        const generation = liquidBroadcastGeneration;
        if (liquidRescanDueAt > 0) {
          // A send went out: rescan before reading, past the wdk's coalescing
          // window, so spent inputs and change are in the state this reads.
          await performDueLiquidRescan(adapter, deps);
        }
        const assets = await adapter.listAssets();
        if (generation !== liquidBroadcastGeneration) {
          // A broadcast landed while this was listing: what it read is
          // already stale. Go round again instead of caching it.
          continue;
        }
        const snapshot = {
          assets,
          balance: deriveLiquidBtcBalance(assets),
          fetchedAt: Date.now(),
        };
        liquidSnapshot = snapshot;
        liquidRateLimitedUntil = 0;
        log.info(`[Liquid] snapshot refreshed in ${Date.now() - t0}ms (${assets.length} assets)`);
        return snapshot;
      }
    } catch (error) {
      if (isLiquidRateLimitError(error)) {
        liquidRateLimitedUntil = Date.now() + LIQUID_RATE_LIMIT_COOLDOWN_MS;
        log.warn(
          `[Liquid] Esplora rate limited; using stale snapshot for ${Math.round(
            LIQUID_RATE_LIMIT_COOLDOWN_MS / 1000,
          )}s`,
          error,
        );
        if (liquidSnapshot) return liquidSnapshot;
      }
      throw error;
    }
  })().finally(() => {
    inFlightLiquidSnapshot = null;
  });

  return inFlightLiquidSnapshot;
}

async function withAssetTimeout(adapter: IProtocolAdapter): Promise<UnifiedAsset[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      adapter.listAssets(),
      new Promise<UnifiedAsset[]>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `listAssets(${adapter.protocolName}) timed out after ${PER_PROTOCOL_ASSET_TIMEOUT_MS}ms`,
              ),
            ),
          PER_PROTOCOL_ASSET_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function listAllAssetsWithLiquidSnapshot(deps: MiddlewareDeps): Promise<UnifiedAsset[]> {
  const protocols: ProtocolType[] = ["RGB_LN", "RGB_L1", "SPARK", "ARKADE", "LIQUID"];
  const tasks: Array<Promise<UnifiedAsset[]>> = [];

  for (const protocol of protocols) {
    let adapter: IProtocolAdapter;
    try {
      adapter = deps.protocolManager.getAdapter(protocol);
    } catch {
      continue;
    }
    if (!adapter.isConnected()) continue;

    if (protocol === "LIQUID") {
      tasks.push(getLiquidSnapshot(deps).then((snapshot) => snapshot?.assets ?? []));
    } else {
      tasks.push(withAssetTimeout(adapter));
    }
  }

  const results = await Promise.allSettled(tasks);
  const assets: UnifiedAsset[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") assets.push(...result.value);
    else log.warn("[Background] listAllAssets partial failure:", result.reason);
  }
  return assets;
}

const SPARK_TOKEN_BALANCES_TIMEOUT_MS = 8_000;

interface SparkWalletTokenBalances {
  tokenBalances?: Map<
    string,
    {
      ownedBalance?: bigint;
      tokenMetadata?: { tokenTicker?: string; tokenName?: string };
    }
  >;
}

/** Spark token balance in exact base units, as a decimal string. */
export interface SparkTokenBalanceWire {
  id: string;
  ticker: string;
  name: string;
  amount: string;
}

/**
 * Token balances straight from the Spark wallet: no Flashnet merge, and no
 * Number conversion, so high-precision amounts compare exactly.
 */
async function readSparkTokenBalances(): Promise<SparkTokenBalanceWire[]> {
  const wallet = sparkClientManager.getWallet();
  const { tokenBalances } = await withTimeout<SparkWalletTokenBalances>(
    wallet.getBalance(),
    SPARK_TOKEN_BALANCES_TIMEOUT_MS,
    "spark.getBalance",
  );
  const balances: SparkTokenBalanceWire[] = [];
  for (const [id, info] of tokenBalances ?? []) {
    balances.push({
      id,
      ticker: info.tokenMetadata?.tokenTicker ?? "",
      name: info.tokenMetadata?.tokenName ?? "",
      amount: String(info.ownedBalance ?? 0),
    });
  }
  return balances;
}

export async function handleAssetMessage(params: {
  action: string;
  data: Record<string, unknown>;
  deps: MiddlewareDeps;
  ensureArkadeConnected: () => Promise<void>;
  ensureSparkConnected: () => Promise<void>;
}): Promise<unknown | typeof UNHANDLED_ASSET_MESSAGE> {
  const { action, data, deps, ensureArkadeConnected, ensureSparkConnected } = params;
  const { protocolManager } = deps;
  rememberLiquidSnapshotDeps(deps);

  switch (action) {
    case "LIST_ASSETS": {
      const requested = data?.protocol as ProtocolType | undefined;
      // Per-protocol list (used by the dashboard's progressive per-layer load).
      // Liquid must go through its snapshot cache, not a raw adapter read.
      if (requested) {
        if (requested === "LIQUID") {
          const snapshot = await getLiquidSnapshot(deps);
          return snapshot?.assets ?? [];
        }
        const adapter = await withResolvedAdapter(deps, requested);
        // Both Spark adapters list native BTC and BTKN balances.
        return await adapter.listAssets();
      }
      return await protocolManager.listAssets();
    }

    case "LIST_ALL_ASSETS": {
      await refreshRgbL1(deps);
      return await listAllAssetsWithLiquidSnapshot(deps);
    }

    case "LIST_RGB_WALLET_ASSETS":
    case "GET_RGB_CONTRACT_METADATA": {
      // Inspect only the selected connection. Reading metadata must not connect
      // another wallet or fall back to a different RGB backend.
      const protocol = data.protocol as "RGB_L1" | "RGB_LN";
      const adapter = protocolManager.getAdapter(protocol);
      if (!adapter.isConnected()) throw new Error("RGB wallet is offline");
      if (action === "LIST_RGB_WALLET_ASSETS") return adapter.listAssets();
      const assetId = data.assetId as string;
      let raw: unknown;
      if (protocol === "RGB_L1") {
        const wallet = adapter as Partial<RgbL1DappExtensions>;
        if (!wallet.getRgbAssetMetadataRaw) return null;
        raw = await wallet.getRgbAssetMetadataRaw(assetId);
      } else if (
        WALLET_ENGINE_BACKEND === "legacy" ||
        kaleidoClientManager.getConfig()?.transport === "nwc"
      ) {
        const node = kaleidoClientManager.getClient().rln;
        raw =
          typeof node.getAssetMetadata === "function"
            ? await node.getAssetMetadata({ asset_id: assetId })
            : findListedRgbContract(assetId, await node.listAssets());
      } else {
        if (!adapter.executeProtocolOperation) return null;
        raw = await adapter.executeProtocolOperation("getAssetMetadata", assetId);
      }
      return raw ? rgbContractMetadata(assetId, raw) : null;
    }

    case "GET_ASSET": {
      // RGB asset IDs always belong to the RGB adapter — guard against
      // active-adapter routing when no explicit protocol is provided.
      const inferredProtocol =
        (data?.protocol as ProtocolType | undefined) ?? inferProtocolFromAssetId(data.assetId);
      if (inferredProtocol) {
        const adapter = await withResolvedAdapter(deps, inferredProtocol);
        return await adapter.getAsset(data.assetId as string);
      }
      return await protocolManager.getAsset(data.assetId as string);
    }

    case "LIQUID_CAN_ISSUE_ASSET": {
      const liquidAdapter = getLiquidAdapter(deps) as { canIssueAssets?: () => boolean } | null;
      return { supported: liquidAdapter?.canIssueAssets?.() === true };
    }

    case "LIQUID_ISSUE_ASSET": {
      const liquidAdapter = getLiquidAdapter(deps) as {
        issueAsset?: (p: Record<string, unknown>) => Promise<{ assetId: string; txid: string }>;
      } | null;
      if (!liquidAdapter?.issueAsset) {
        throw new CapabilityError("Liquid asset issuance not supported", "LIQUID");
      }
      const result = await liquidAdapter.issueAsset({
        ticker: String(data.ticker),
        name: String(data.name),
        precision: Number(data.precision),
        amount: Number(data.amount),
        domain: String(data.domain),
      });
      liquidSnapshot = null;
      return { assetId: result.assetId, txid: result.txid };
    }

    case "REFRESH_LIQUID_SNAPSHOT": {
      // Deposit-detection freshness: force a Liquid rescan + snapshot rebuild,
      // bounded to once per LIQUID_DETECT_REFRESH_MIN_MS so the 5s detection
      // poll can't run Esplora scans back-to-back. Subsequent reads
      // (GET_ONCHAIN_BALANCE / GET_ASSET_BALANCE / LIST_ALL_ASSETS) then see
      // the fresh state via the snapshot.
      const liquidAdapter = getLiquidAdapter(deps);
      if (!liquidAdapter) return { success: false };
      if (Date.now() < liquidRateLimitedUntil) {
        return { success: false, rateLimited: true };
      }
      if (Date.now() - lastLiquidDetectRefreshAt >= LIQUID_DETECT_REFRESH_MIN_MS) {
        lastLiquidDetectRefreshAt = Date.now();
        try {
          await liquidAdapter.refreshBalances(); // forced lwk rescan (2.5s-coalesced in the wdk)
        } catch {
          /* best-effort — a failed scan falls back to cached reads */
        }
        await getLiquidSnapshot(deps, { force: true }).catch(() => null);
      }
      return { success: true };
    }

    case "REFRESH_BALANCES": {
      // Explicit user refresh. `refreshBalancesWithResults()` syncs every
      // connected adapter in parallel (RGB_LN + RGB_L1 + Liquid + Spark/Arkade),
      // so incoming transfers on any layer are detected — no need to re-sync
      // RGB-L1 separately. The Liquid snapshot
      // is a separate read-cache the balance reads consume, so rebuild it.
      //
      // The *WithResults variant is deliberate: `refreshBalances()` only logs
      // per-adapter failures, so a node that rejects every sync (an RLN whose
      // /refreshtransfers contract moved, say) is indistinguishable from a
      // successful refresh and can only be found in the node's own logs. Return
      // the failures so the caller can tell the user their balances are stale.
      const results = await protocolManager.refreshBalancesWithResults();
      await getLiquidSnapshot(deps, { force: true }).catch(() => null);
      lastRgbL1RefreshAt = Date.now();
      // A refresh can settle an incoming transfer — back the new state up if
      // needed. Debounced + `backupRequired`-gated, so idle polls don't upload.
      scheduleRgbL1VssBackup(deps.protocolManager);
      const failures = results
        .filter((result) => !result.ok)
        .map((result) => ({
          protocol: result.protocol,
          message: getErrorMessage(result.error, "Sync failed"),
        }));
      // `refreshBalances()` logged each failure itself; `refreshBalancesWithResults()`
      // does not, so keep the log here. Callers that ignore the returned failures
      // (the post-action refreshes) would otherwise lose their only diagnostic.
      for (const failure of failures) {
        log.error(
          `[assets] REFRESH_BALANCES: ${failure.protocol} failed to sync:`,
          failure.message,
        );
      }
      return { success: failures.length === 0, failures };
    }

    case "LIST_TRANSACTIONS": {
      try {
        const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
        return await adapter.listTransactions(data.filter as TransactionFilter | undefined);
      } catch {
        return [];
      }
    }

    case "LIST_ALL_TRANSACTIONS":
      await refreshRgbL1(deps);
      return await protocolManager.listAllTransactions(
        data.filter as TransactionFilter | undefined,
      );

    case "GET_TRANSACTION":
      return await protocolManager.getTransaction(data.txId as string, data.assetId as string);

    case "GET_CONNECTED_RGB_NODE_INFO": {
      const adapter = protocolManager.getAdapter("RGB_LN");
      if (!adapter.isConnected()) throw new Error("RGB node is offline");
      const { alias, pubkey, block_height, synced_to_chain } = await adapter.getNodeInfo();
      return {
        alias: typeof alias === "string" ? alias : undefined,
        pubkey: typeof pubkey === "string" ? pubkey : undefined,
        block_height:
          typeof block_height === "number" && Number.isSafeInteger(block_height)
            ? block_height
            : undefined,
        synced_to_chain: typeof synced_to_chain === "boolean" ? synced_to_chain : undefined,
      };
    }

    case "GET_NODE_INFO": {
      const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
      return await adapter.getNodeInfo();
    }

    case "GET_BALANCE": {
      const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
      const nodeInfo = await adapter.getNodeInfo();
      return {
        local_balance_sat: getLightningSpendableBalanceSat(nodeInfo),
        outbound_balance_msat: nodeInfo.outbound_balance_msat,
        num_channels: nodeInfo.num_channels || 0,
      };
    }

    case "GET_ASSET_BALANCE": {
      // RGB asset IDs always belong to the RGB adapter — guard against
      // active-adapter routing when no explicit protocol is provided.
      const inferredProtocol =
        (data?.protocol as ProtocolType | undefined) ?? inferProtocolFromAssetId(data.assetId);
      if (inferredProtocol === "LIQUID") {
        const snapshot = await getLiquidSnapshot(deps);
        const asset = snapshot?.assets.find((a) => a.id === data.assetId);
        if (asset) return asset.balance;
      }
      const adapter = await withResolvedAdapter(deps, inferredProtocol);
      // Sync the RLN node before reading so a freshly-received RGB asset payment
      // is reflected (the deposit-detection poll reads this endpoint).
      if (adapter.protocolName === "RGB_LN") await refreshRgbLn(deps);
      // Spark coalesces balance reads in a short-lived cache; drop it so the
      // poll sees a token that just arrived.
      if (adapter.protocolName === "SPARK") {
        await adapter.refreshBalances().catch(() => undefined);
      }
      return await adapter.getAssetBalance(data.assetId as string);
    }

    case "GET_ONCHAIN_BALANCE": {
      const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
      // Node-less RGB-L1 reads BTC from the local rgb-lib DB, which only learns
      // about new on-chain UTXOs after a sync — refresh before reading so a fresh
      // deposit shows up (coalesced; the RLN node syncs itself).
      if (adapter.protocolName === "RGB_L1") {
        await refreshRgbL1(deps);
        const bal = await adapter.getBtcBalance();
        const detailed =
          typeof adapter.getRgbDetailedBalance === "function"
            ? await adapter.getRgbDetailedBalance().catch(() => null)
            : null;
        const colored = Number(detailed?.colored?.settled ?? 0);
        const coloredFuture = Number(detailed?.colored?.future ?? colored);
        const coloredUnconfirmed = Math.max(0, coloredFuture - colored);
        const result = {
          ...bal,
          ...(colored > 0 ? { colored } : {}),
          ...(coloredUnconfirmed > 0 ? { coloredUnconfirmed } : {}),
        };
        log.info(`[RGB-L1] GET_ONCHAIN_BALANCE ok`, { hasColored: colored > 0 });
        return result;
      }
      // Node-backed RGB_LN: the RLN node's BTC balance only updates after a sync.
      // Refresh first so an incoming on-chain deposit is detected by the poller.
      if (adapter.protocolName === "RGB_LN") {
        await refreshRgbLn(deps);
        const bal = await adapter.getBtcBalance();
        const detailed =
          typeof adapter.getRgbDetailedBalance === "function"
            ? await adapter.getRgbDetailedBalance().catch(() => null)
            : null;
        const colored = Number(detailed?.colored?.settled ?? 0);
        const coloredFuture = Number(detailed?.colored?.future ?? colored);
        const coloredUnconfirmed = Math.max(0, coloredFuture - colored);
        return {
          ...bal,
          ...(colored > 0 ? { colored } : {}),
          ...(coloredUnconfirmed > 0 ? { coloredUnconfirmed } : {}),
        };
      }
      if (adapter.protocolName === "LIQUID") {
        const snapshot = await getLiquidSnapshot(deps);
        if (snapshot) return snapshot.balance;
        // The adapter's local figure is the pre-send state while a rescan a
        // broadcast asked for has not run (rate limit, scan failure): refuse
        // rather than serve the inputs the send already spent.
        if (isLiquidRescanPending()) {
          throw new Error("The Liquid balance is being refreshed after a send; try again shortly");
        }
        return await adapter.getBtcBalance();
      }
      // bark reads its balance out of IndexedDB, which only learns about an
      // incoming arkoor payment on a sync. Without this the dashboard shows the
      // balance as of the last 15-minute lifecycle tick.
      if (adapter.protocolName === "BARK") {
        await adapter.refreshBalances();
        return await adapter.getBtcBalance();
      }
      return await adapter.getBtcBalance();
    }

    case "GET_BTC_PRICE": {
      const currency: string = ((data?.currency as string) ?? "USD").toUpperCase();
      return await getPrice(currency);
    }

    case "GET_BTC_PRICE_MULTI": {
      const currencies: string[] = Array.isArray(data?.currencies)
        ? data.currencies.map((c: string) => c.toUpperCase())
        : ["USD"];
      return await fetchPrices(currencies);
    }

    case "LIST_CHANNELS": {
      const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
      return await adapter.listChannels();
    }

    case "LIST_NODE_ASSETS": {
      const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
      return await adapter.listAssets();
    }

    case "GET_ADDRESS":
      return await protocolManager.getReceiveAddress();

    case "LIST_PAYMENTS":
      return await protocolManager.listTransactions();

    case "LIST_NODE_PAYMENTS": {
      try {
        const adapter = await withResolvedAdapter(deps, data?.protocol as ProtocolType | undefined);
        // Sync the RLN node first so received/settled Lightning payments appear.
        if (adapter.protocolName === "RGB_LN") await refreshRgbLn(deps);
        return await adapter.listPayments();
      } catch {
        return { payments: [] };
      }
    }

    case "LIST_NODE_TRANSACTIONS": {
      const targetProtocol = (data?.protocol ||
        protocolManager.getActiveProtocol()) as ProtocolType;
      if (targetProtocol !== "RGB_LN" && targetProtocol !== "RGB_L1") return { transactions: [] };
      try {
        const adapter = await withResolvedAdapter(deps, targetProtocol);
        // Node-less RGB-L1: BTC txs come from the local rgb-lib wallet, not the
        // RLN HTTP client. rgb-lib only learns of on-chain history after a sync,
        // so refresh first (coalesced) — otherwise a fresh deposit/withdrawal is
        // missing from the activity list. Map the unified shape → NodeTransaction.
        if (adapter.protocolName === "RGB_L1") {
          await refreshRgbL1(deps);
          const txs = await adapter.listTransactions();
          const mapped = mapRgbLibTransactions(txs);
          log.info(`[RGB-L1] LIST_NODE_TRANSACTIONS → ${mapped.length} txs`);
          return { transactions: await withColorableSats(adapter, mapped) };
        }
        // Node-backed RGB_LN: sync first so a fresh on-chain deposit/withdrawal
        // appears in the node's BTC transaction history.
        await refreshRgbLn(deps);
        // In WDK mode the RGB_LN adapter is `RlnWdkAdapter`, which owns its own
        // node client — the legacy `kaleidoClientManager` has no node, so reading
        // through it would always return an empty list (on-chain RLN deposits
        // never appeared in history). Read through the connected adapter instead
        // and unwrap the raw node `Transaction` stashed in `protocolData` (the
        // activity view needs the raw received/sent/fee fields the unified shape
        // collapses).
        const unified = await adapter.listTransactions();
        const transactions = unified
          .map((u) => (u as { protocolData?: Record<string, unknown> }).protocolData)
          .filter((t): t is Record<string, unknown> => t != null);
        return { transactions: await withColorableSats(adapter, transactions) };
      } catch (err) {
        log.warn(`[${targetProtocol}] LIST_NODE_TRANSACTIONS failed:`, err);
        return { transactions: [] };
      }
    }

    case "LIST_NODE_TRANSFERS": {
      const targetProtocol = (data?.protocol ?? "RGB_LN") as ProtocolType;
      // RGB transfers come from whichever RGB backing is connected (node-backed
      // RGB_LN or node-less RGB_L1). withResolvedAdapter falls RGB_LN→RGB_L1.
      if (targetProtocol !== "RGB_LN" && targetProtocol !== "RGB_L1") return { transfers: [] };
      try {
        // Sync the connected RGB backing before reading so freshly received /
        // settled transfers appear (RGB_L1 = local rgb-lib; RGB_LN = RLN node).
        if (targetProtocol === "RGB_LN") await refreshRgbLn(deps);
        else await refreshRgbL1(deps);
        const adapter = await withResolvedAdapter(deps, targetProtocol);
        const result = await adapter.listTransfers(data || {});
        // The RLN adapter already returns { transfers: NodeTransfer[] }; the wasm
        // RGB-L1 adapter returns raw rgb-lib transfers — normalize them so the
        // UI renders states (WaitingCounterparty/WaitingConfirmations/Settled/…)
        // uniformly.
        if (adapter.protocolName === "RGB_L1") {
          const mint = asRgbMintOperations(adapter);
          const mapped = mint
            ? await flagReceivedMintLocks(mapRgbLibTransfers(result), (id) =>
                mint.getReceivedMint(id),
              )
            : mapRgbLibTransfers(result);
          log.info(
            `[RGB-L1] LIST_NODE_TRANSFERS(asset=${(data?.asset_id as string) ?? "?"}) → ${mapped.length}`,
          );
          const cancelled = await readCancelledRgbSends();
          return {
            transfers: mapped.map((t) =>
              typeof t.recipient_id === "string" && cancelled.has(t.recipient_id)
                ? { ...t, cancelled_by_user: true }
                : t,
            ),
          };
        }
        return result;
      } catch (err) {
        log.warn("[RGB-L1] LIST_NODE_TRANSFERS failed:", err);
        return { transfers: [] };
      }
    }

    case "LIST_NODE_SWAPS": {
      const targetProtocol = (data?.protocol ?? "RGB") as ProtocolType;
      if (targetProtocol !== "RGB_LN") return { maker: [], taker: [] };
      try {
        const adapter = await withResolvedAdapter(deps, targetProtocol);
        return await listRgbLnSwaps(adapter);
      } catch {
        return { maker: [], taker: [] };
      }
    }

    case "ESTIMATE_FEE":
      return await estimateFeeRates(deps);

    case "GET_PORTFOLIO_SUMMARY":
      return await protocolManager.getPortfolioSummary();

    case "SPARK_GET_TOKEN_BALANCES": {
      await withProtocolAdapter(deps, "SPARK");
      return await readSparkTokenBalances();
    }

    case "ARK_GET_VTXOS": {
      await ensureArkadeConnected();
      const arkAdapter = protocolManager.getAdapter("ARKADE");
      if (!arkAdapter.getVtxos) throw new CapabilityError("getVtxos not supported", "ARKADE");
      return await arkAdapter.getVtxos();
    }

    case "ARK_GET_BOARDING_UTXOS": {
      await ensureArkadeConnected();
      const arkAdapter = protocolManager.getAdapter("ARKADE");
      if (!arkAdapter.getBoardingUtxos)
        throw new CapabilityError("getBoardingUtxos not supported", "ARKADE");
      return await arkAdapter.getBoardingUtxos();
    }

    case "ARK_ONBOARD": {
      await ensureArkadeConnected();
      const arkAdapter = protocolManager.getAdapter("ARKADE");
      if (!arkAdapter.onboard) throw new CapabilityError("onboard not supported", "ARKADE");
      return await arkAdapter.onboard();
    }

    case "ARK_OFFBOARD": {
      await ensureArkadeConnected();
      if (!data?.address) throw new ValidationError("address is required for offboard", "ARKADE");
      if (
        data.amount !== undefined &&
        (!Number.isInteger(data.amount) || (data.amount as number) <= 0)
      ) {
        throw new ValidationError("amount must be a positive integer (sats)", "ARKADE");
      }
      const arkAdapter = protocolManager.getAdapter("ARKADE");
      if (!arkAdapter.offboard) throw new CapabilityError("offboard not supported", "ARKADE");
      return await arkAdapter.offboard(data.address as string, data.amount as number | undefined);
    }

    case "ARK_ISSUE_ASSET": {
      await ensureArkadeConnected();
      const wallet = arkadeClientManager.getWallet();
      const result = await wallet.assetManager.issue({
        amount: BigInt(data.amount as number),
        metadata: {
          ticker: String(data.ticker),
          name: String(data.name),
          decimals: Number(data.precision ?? 0),
        },
      });
      return { assetId: result.assetId, txid: result.arkTxId };
    }

    // --- VTXO Lifecycle: Orphan Recovery ---

    case "ARK_GET_RECOVERABLE_BALANCE": {
      await ensureArkadeConnected();
      const vtxoMgr = arkadeClientManager.getVtxoManager();
      const balance = await vtxoMgr.getRecoverableBalance();
      return {
        recoverable: balance.recoverable.toString(),
        subdust: balance.subdust.toString(),
        includesSubdust: balance.includesSubdust,
        vtxoCount: balance.vtxoCount,
      };
    }

    case "ARK_RECOVER_VTXOS": {
      await ensureArkadeConnected();
      const vtxoMgr = arkadeClientManager.getVtxoManager();
      const txid = await vtxoMgr.recoverVtxos();
      return { txid };
    }

    // --- VTXO Lifecycle: Boarding Expiry ---

    case "ARK_GET_EXPIRED_BOARDING_UTXOS": {
      await ensureArkadeConnected();
      const vtxoMgr = arkadeClientManager.getVtxoManager();
      const expired = await vtxoMgr.getExpiredBoardingUtxos();
      return expired.map((utxo) => ({
        txid: utxo.txid,
        vout: utxo.vout,
        value: Number(utxo.value ?? 0),
      }));
    }

    case "ARK_SWEEP_EXPIRED_BOARDING": {
      await ensureArkadeConnected();
      const vtxoMgr = arkadeClientManager.getVtxoManager();
      const txid = await vtxoMgr.sweepExpiredBoardingUtxos();
      return { txid };
    }

    // --- Arkade Intents ---

    case "ARK_INTENTS_GET_STATE": {
      const config = await getArkadeIntentsConfig();
      const where = await currentArkadeNetwork();
      const endpoint = resolveSolverEndpoint(where, config);
      return {
        config,
        network: where.network,
        effectiveProvider: resolveEffectiveProvider(where, config),
        ...(endpoint.kind === "http" ? { solverUrl: endpoint.url } : {}),
        solvers: resolveSolvers(where, config).map((solver) => ({
          id: solver.id,
          name: solver.name,
          thirdParty: solver.thirdParty,
          endpoint:
            solver.transport.kind === "http" ? solver.transport.url : solver.transport.relays[0],
        })),
        initialized: hasArkadeIntentsVenue(),
      };
    }

    case "ARK_INTENTS_GET_CARD": {
      return await getArkadeIntentsCard();
    }

    case "ARK_INTENTS_LIST_SWAPS": {
      return { swaps: await listArkadeIntentsSwaps() };
    }

    case "ARK_INTENTS_REFUND_SWAP": {
      await ensureArkadeConnected();
      const { id } = data as { id: string };
      return await refundArkadeIntentsSwap(id, async () => {
        await ensureArkadeConnected();
        return ensureArkadeIntentsInitialized();
      });
    }

    case "ARK_INTENTS_SET_CONFIG": {
      const config = await setArkadeIntentsConfig(
        data as Partial<import("./arkade-intents").ArkadeIntentsConfig>,
      );
      if (config.enabled) {
        await ensureArkadeConnected();
        await ensureArkadeIntentsInitialized();
      }
      return {
        config,
        initialized: hasArkadeIntentsVenue(),
      };
    }

    case "ARK_INTENTS_RECONCILE": {
      await ensureArkadeConnected();
      if (!(await ensureArkadeIntentsInitialized())) {
        throw new Error("Arkade Intents is disabled — enable it first");
      }
      return await requireArkadeIntentsVenue().reconcile();
    }

    case "ARK_INTENTS_QUOTE_SEND": {
      await ensureArkadeConnected();
      if (!(await ensureArkadeIntentsInitialized())) {
        throw new Error("Arkade Intents is disabled — enable it in Arkade settings");
      }
      const { invoice } = data as { invoice: string };
      return await quoteArkadeIntentsSend(invoice);
    }

    case "ARK_INTENTS_FUND_SEND": {
      if (data.swapContext)
        await assertArkadeSwapEnvironment(
          data.swapContext as import("@/lib/swap/environments").ArkadeSwapEnvironmentContext,
        );
      await ensureArkadeConnected();
      if (!(await ensureArkadeIntentsInitialized())) {
        throw new Error("Arkade Intents is disabled — enable it in Arkade settings");
      }
      const { rfqId } = data as { rfqId: string };
      const funded = await fundArkadeIntentsSend(rfqId);
      // The send bypassed the adapter: drop its snapshot so the next balance
      // read sees the lockup and excludes it.
      invalidateArkadeIntentsLockups();
      await protocolManager
        .getAdapter("ARKADE")
        .refreshBalances()
        .catch(() => undefined);
      return funded;
    }

    case "ARK_INTENTS_QUOTE_RECEIVE": {
      await ensureArkadeConnected();
      if (!(await ensureArkadeIntentsInitialized())) {
        throw new Error("Arkade Intents is disabled — enable it in Arkade settings");
      }
      const { amountSats } = data as { amountSats: number };
      return await quoteArkadeIntentsReceive(amountSats);
    }

    case "ARK_INTENTS_CLAIM_RECEIVE": {
      await ensureArkadeConnected();
      if (!(await ensureArkadeIntentsInitialized())) {
        throw new Error("Arkade Intents is disabled — enable it in Arkade settings");
      }
      const { rfqId } = data as { rfqId: string };
      return await claimArkadeIntentsReceive(rfqId);
    }

    // --- VTXO Lifecycle: Delegation ---

    case "ARK_DELEGATE_VTXOS": {
      await ensureArkadeConnected();
      const wallet = arkadeClientManager.getWallet();
      const delegatorMgr = await wallet.getDelegateManager();
      if (!delegatorMgr) throw new ConfigurationError("Delegation not configured", "ARKADE");
      const spendable = delegatableVtxos(await wallet.getVtxos());
      if (spendable.length === 0) return { delegated: 0, failed: 0 };
      const ownAddress = await wallet.getAddress();
      const result = await delegatorMgr.delegate(
        spendable as unknown as Parameters<typeof delegatorMgr.delegate>[0],
        ownAddress,
      );
      await recordDelegationResult(spendable, result).catch(() => {});
      return { delegated: result.delegated.length, failed: result.failed.length };
    }

    case "ARK_GET_DELEGATE_INFO": {
      await ensureArkadeConnected();
      const wallet = arkadeClientManager.getWallet();
      const delegatorMgr = await wallet.getDelegateManager();
      if (!delegatorMgr) return { configured: false };
      const info = await delegatorMgr.getDelegateInfo();
      return { configured: true, ...info };
    }

    case "ARK_GET_SEND_TERMS":
      await ensureArkadeConnected();
      return await readArkadeSendTerms({ address: data?.address, amount: data?.amount });

    case "ARK_GET_TX_CONFIRMED":
      await ensureArkadeConnected();
      return await readArkadeTxConfirmed(data?.txids);

    case "ARK_GET_INFO": {
      await ensureArkadeConnected();
      const wallet = arkadeClientManager.getWallet();
      const info = await wallet.arkProvider.getInfo();
      return {
        sessionDuration: info.sessionDuration.toString(),
        scheduledSession: info.scheduledSession
          ? {
              nextStartTime: info.scheduledSession.nextStartTime.toString(),
              nextEndTime: info.scheduledSession.nextEndTime.toString(),
              period: info.scheduledSession.period.toString(),
              duration: info.scheduledSession.duration.toString(),
            }
          : null,
      };
    }

    case "FLASHNET_GET_BALANCE":
      await ensureSparkConnected();
      return await getFlashnetBalanceWire();

    case "FLASHNET_GET_REWARDS":
      await ensureSparkConnected();
      return await getFlashnetRewardsWire();

    case "FLASHNET_GET_REWARDS_PAYOUTS":
      await ensureSparkConnected();
      return await getFlashnetRewardsPayoutsWire({
        limit: data?.limit as number | undefined,
        offset: data?.offset as number | undefined,
      });

    default:
      return UNHANDLED_ASSET_MESSAGE;
  }
}

const FALLBACK_FEE_ESTIMATE = { slow: 1, normal: 3, fast: 6 } as const;
const MAX_ESTIMATED_FEE_RATE = 500;

function normalizeFeeRates(rawSlow: number, rawNormal: number, rawFast: number) {
  const clamp = (v: number) => Math.min(MAX_ESTIMATED_FEE_RATE, Math.max(1, Math.ceil(v)));
  const slow = clamp(rawSlow);
  const normal = Math.max(slow, clamp(rawNormal));
  const fast = Math.max(normal, clamp(rawFast));
  return { slow, normal, fast };
}

function pickEsploraFeeRate(
  estimates: Record<string, unknown>,
  targets: readonly string[],
): number | null {
  for (const target of targets) {
    const value = Number(estimates[target]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

async function fetchEsploraFeeEstimates(): Promise<{
  slow: number;
  normal: number;
  fast: number;
} | null> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const rgbL1 = (
      stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined
    )?.rgbL1;
    const network = String(rgbL1?.network ?? DEFAULT_RGB_L1_NETWORK) as
      "mainnet" | "mutinynet" | "signet" | "regtest" | "testnet";
    const baseUrl = String(rgbL1?.indexerUrl || getDefaultRgbL1Indexer(network)).replace(
      /\/+$/,
      "",
    );
    const response = await fetch(`${baseUrl}/fee-estimates`, {
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) return null;
    const estimates = (await response.json()) as Record<string, unknown>;
    const slow = pickEsploraFeeRate(estimates, ["12", "24", "10", "6"]);
    const normal = pickEsploraFeeRate(estimates, ["6", "3", "2", "1"]);
    const fast = pickEsploraFeeRate(estimates, ["2", "1", "3"]);
    if (slow === null && normal === null && fast === null) return null;
    const base = normal ?? slow ?? fast ?? 1;
    return normalizeFeeRates(slow ?? base, normal ?? base, fast ?? base);
  } catch {
    return null;
  }
}

async function estimateFeeRates(
  deps: Pick<MiddlewareDeps, "protocolManager">,
): Promise<{ slow: number; normal: number; fast: number }> {
  const esplora = await fetchEsploraFeeEstimates();
  if (esplora) return esplora;

  for (const protocol of ["RGB_L1", "RGB_LN"] as const) {
    try {
      const adapter = deps.protocolManager.getAdapter(protocol);
      if (!adapter.isConnected() || !adapter.estimateRgbFee) continue;
      const [slowRes, normalRes, fastRes] = await Promise.all([
        adapter.estimateRgbFee(12).catch(() => null),
        adapter.estimateRgbFee(6).catch(() => null),
        adapter.estimateRgbFee(2).catch(() => null),
      ]);
      const slow = slowRes?.fee_rate;
      const normal = normalRes?.fee_rate;
      const fast = fastRes?.fee_rate;
      const base = normal ?? slow ?? fast;
      if (base && Number.isFinite(base) && base > 0) {
        return normalizeFeeRates(slow ?? base, normal ?? base, fast ?? base);
      }
    } catch {
      // Try next source
    }
  }

  return { ...FALLBACK_FEE_ESTIMATE };
}
