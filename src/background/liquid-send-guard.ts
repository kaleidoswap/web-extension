/**
 * The send guard for Liquid, background-side like the RGB one in
 * `transfer-verdict.ts`, but with Liquid's own evidence: a snapshot of the
 * wallet history before the send, and a rescanned history after a failure.
 * A failure that the history proves went nowhere is retryable; one the
 * history shows on the network, or cannot rule out, blocks the next send of
 * that asset until a later rescan proves nothing new was sent.
 */
import { log } from "@/lib/log";
import { isLiquidConfidentialAddress } from "@/lib/wallet/networks";
import {
  assessLiquidSendOutcome,
  classifyLiquidSendError,
  liquidHistoryTxids,
  type LiquidSendSnapshot,
} from "@/lib/transfers/liquid-send-outcome";
import { decideRecovery, type RecoveryDecision } from "@/lib/transfers/submission-state";
import { ownSpendTxids } from "@/background/own-spends";
import type { TransferVerdict } from "@/background/transfer-verdict";

interface LiquidGuardableAdapter {
  protocolName: string;
  listTransfers?: (options?: { asset_id?: string }) => Promise<unknown>;
  refreshBalances?: () => Promise<unknown>;
  listAssets?: () => Promise<unknown>;
}

const UNRESOLVED_KEY_PREFIX = "unresolved_liquid_send:";

/** L-BTC sends are keyed under this; every Liquid send spends L-BTC for its fee. */
export const LIQUID_LBTC_SEND_KEY = "L-BTC";

function unresolvedKey(assetKey: string): string {
  return `${UNRESOLVED_KEY_PREFIX}${assetKey}`;
}

interface StoredBlock {
  at: number;
  snapshot: LiquidSendSnapshot;
  category: string;
  /** The amount the held send asked for, to recognise it in the history. */
  amount?: number;
  /** When a successful rescan last showed nothing new; a second one, later, lifts. */
  cleanRescanAt?: number;
}

/** A hold lifts only after two clean rescans this far apart, past the minimum age. */
export const LIQUID_UNRESOLVED_RECHECK_MS = 30_000;

/**
 * How long an unresolved outcome is held before a rescan that shows nothing
 * new may lift it. Right after a send the account's forced sync is skipped
 * inside its freshness window and a broadcast takes a moment to be indexed,
 * so an early "nothing new" is not evidence; after this long it is.
 */
export const LIQUID_UNRESOLVED_MIN_AGE_MS = 60_000;

/**
 * The history as it stands now, rescanned so a mempool send is in it.
 * `refreshed` says whether the rescan itself succeeded: only then can an
 * absence in the history mean anything.
 */
async function rescannedHistory(
  adapter: LiquidGuardableAdapter,
): Promise<{ rows: unknown; refreshed: boolean }> {
  if (!adapter.listTransfers) return { rows: null, refreshed: false };
  let refreshed = false;
  if (adapter.refreshBalances) {
    refreshed = await adapter.refreshBalances().then(
      () => true,
      () => false,
    );
  }
  const rows = await adapter.listTransfers().catch(() => null);
  return { rows, refreshed: refreshed && rows !== null };
}

/** Take the pre-send snapshot. Null when the adapter cannot list history. */
export async function snapshotLiquidHistory(
  adapter: LiquidGuardableAdapter,
): Promise<LiquidSendSnapshot | null> {
  if (!adapter.listTransfers) return null;
  const rows = await adapter.listTransfers().catch(() => null);
  return rows === null ? null : { txids: liquidHistoryTxids(rows) };
}

/**
 * The pre-send snapshot, or no send at all: without it a failure could not
 * be judged and the send would run unguarded.
 */
export async function requireLiquidHistorySnapshot(
  adapter: LiquidGuardableAdapter,
): Promise<LiquidSendSnapshot> {
  const snapshot = await snapshotLiquidHistory(adapter);
  if (!snapshot) {
    throw new Error(
      "Could not read the Liquid wallet history before sending, so the send's outcome could not be verified. Try again.",
    );
  }
  return snapshot;
}

async function readBlock(assetKey: string): Promise<StoredBlock | null> {
  const key = unresolvedKey(assetKey);
  const stored = await chrome.storage.local.get(key).catch(() => ({}) as Record<string, unknown>);
  const value = (stored as Record<string, unknown>)[key];
  return value && typeof value === "object" ? (value as StoredBlock) : null;
}

export async function clearUnresolvedLiquidOutcome(assetKey: string): Promise<void> {
  await chrome.storage.local.remove(unresolvedKey(assetKey)).catch(() => undefined);
}

/**
 * Classify a failed Liquid send, read the rescanned history against the
 * pre-send snapshot, and ride the verdict on the error's `data` the way the
 * RGB guard does, so the popup reads one shape. An outcome the history does
 * not rule out is remembered, with the snapshot, until a later check does.
 */
export async function attachLiquidTransferVerdict(
  adapter: LiquidGuardableAdapter,
  error: unknown,
  assetKey: string,
  snapshot: LiquidSendSnapshot | null,
  amount: number,
): Promise<TransferVerdict> {
  const classification = classifyLiquidSendError(error);
  const assetId = assetKey === LIQUID_LBTC_SEND_KEY ? undefined : assetKey;
  // A pre-broadcast failure needs no rescan: lwk raised it before the
  // transaction existed. Anything else is answered by the history — but only
  // in one direction right now. A transaction already in it is the send, on
  // the network. One missing proves nothing yet: the account's forced sync is
  // skipped inside its freshness window after the send's own, and a broadcast
  // takes a moment to reach the indexer. Clearing waits for the next attempt.
  let assessment = null;
  if (classification.retryability !== "safe" && snapshot) {
    assessment = assessLiquidSendOutcome({
      before: snapshot,
      after: (await rescannedHistory(adapter)).rows,
      assetId,
      amount,
      ownTxids: await ownSpendTxids(),
    });
    if (assessment.state === "not-submitted") {
      assessment = { state: "unknown" as const, requiresCleanup: false };
    }
  }
  const decision = decideRecovery(classification, assessment);
  const verdict: TransferVerdict = { classification, assessment, decision };

  log.warn("[Background] Liquid send failed; recovery assessed", {
    asset: assetKey,
    category: classification.category,
    retryability: classification.retryability,
    submission: assessment?.state ?? "unavailable",
    txid: assessment?.txid,
    action: decision.action,
  });

  if (decision.action === "inspect" && snapshot) {
    const block: StoredBlock = {
      at: Date.now(),
      snapshot,
      category: classification.category,
      amount,
    };
    await chrome.storage.local.set({ [unresolvedKey(assetKey)]: block }).catch(() => undefined);
  }

  if (error && typeof error === "object") {
    const carrier = error as { data?: unknown };
    const existingData = carrier.data;
    carrier.data = {
      ...(existingData && typeof existingData === "object" ? existingData : {}),
      transferError: verdict,
    };
  }
  return verdict;
}

/**
 * Refuse a new Liquid send of an asset whose previous send is unresolved.
 * The hold resolves one of two ways: the history shows the earlier send on
 * the network, in which case this attempt is refused with its txid and the
 * hold is cleared (the outcome is known; the next send is a new payment); or
 * a rescan that succeeded, taken once the hold is old enough for its absence
 * to mean something, shows nothing new spending the asset, and the hold
 * lifts. Until then every attempt is refused.
 */
export async function assertNoUnresolvedLiquidOutcome(
  adapter: LiquidGuardableAdapter,
  assetKey: string,
  { keepHold = false }: { /** The user will not see this refusal. */ keepHold?: boolean } = {},
): Promise<void> {
  const block = await readBlock(assetKey);
  if (!block) return;

  const assetId = assetKey === LIQUID_LBTC_SEND_KEY ? undefined : assetKey;
  const { rows, refreshed } = await rescannedHistory(adapter);
  let assessment = assessLiquidSendOutcome({
    before: block.snapshot,
    after: rows,
    assetId,
    amount: block.amount,
    ownTxids: await ownSpendTxids(),
  });
  const now = Date.now();
  const oldEnough = now - block.at >= LIQUID_UNRESOLVED_MIN_AGE_MS;
  const clean = assessment.state === "not-submitted" && refreshed;
  if (clean && oldEnough) {
    // Absence has to hold across two successful rescans spaced apart: one
    // listing can still be behind the broadcast it is meant to show.
    if (
      block.cleanRescanAt !== undefined &&
      now - block.cleanRescanAt >= LIQUID_UNRESOLVED_RECHECK_MS
    ) {
      log.info("[Background] unresolved Liquid send lifted: two rescans show nothing new", {
        asset: assetKey,
      });
      await clearUnresolvedLiquidOutcome(assetKey);
      return;
    }
    if (block.cleanRescanAt === undefined) {
      await chrome.storage.local
        .set({ [unresolvedKey(assetKey)]: { ...block, cleanRescanAt: now } })
        .catch(() => undefined);
    }
  }
  if (assessment.state === "not-submitted") {
    // Too soon, the rescan did not happen, or only one clean rescan so far:
    // absence proves nothing yet.
    assessment = { state: "unknown", requiresCleanup: false };
  }
  if (assessment.state === "submitted" && !keepHold) {
    // Known now: the earlier send is on the network. Refuse this attempt so
    // the user sees it, and let the next send through as a new payment.
    await clearUnresolvedLiquidOutcome(assetKey);
  }

  const error = new Error(
    assessment.state === "submitted"
      ? `A previous Liquid send of this asset is on the network (${assessment.txid ?? "txid unknown"}). Check Activity before sending again.`
      : "A previous Liquid send of this asset has an unresolved outcome. Check Activity before sending again.",
  );
  (error as Error & { data?: unknown }).data = {
    transferError: {
      classification: classifyLiquidSendError(error),
      assessment,
      decision: {
        action: "inspect",
        allowsResend: false,
        reason: "An earlier send of this asset may still be on the wire.",
      } satisfies RecoveryDecision,
    },
  };
  throw error;
}

/** The L-BTC the Liquid account holds now, as its asset listing reports it. */
async function liquidLbtcBalanceSat(adapter: LiquidGuardableAdapter): Promise<number | null> {
  if (!adapter.listAssets) return null;
  const assets = await adapter.listAssets().catch(() => null);
  if (!Array.isArray(assets)) return null;
  const lbtc = assets.find(
    (asset) =>
      asset &&
      typeof asset === "object" &&
      (asset as { protocol?: unknown }).protocol === "LIQUID" &&
      (asset as { layer?: unknown }).layer === "BTC_LIQUID",
  ) as { balance?: { total?: unknown } } | undefined;
  const total = Number(lbtc?.balance?.total);
  return Number.isFinite(total) ? total : null;
}

/**
 * A drain sweeps whatever the account holds when the transaction is built,
 * not the figure the review showed. Before one goes out, the amount the user
 * approved must still be the whole balance, and the recipient must be a
 * confidential address (an explicit one has no output for lwk to blind, and
 * the popup only offers Max for a confidential one). Either mismatch refuses
 * the send: the user reviews again, with the figure that would actually move.
 */
export async function assertLiquidDrainMatchesReview(
  adapter: LiquidGuardableAdapter,
  address: string,
  amountSat: number,
): Promise<void> {
  if (!isLiquidConfidentialAddress(address)) {
    throw new Error("Max can only drain the account to a confidential Liquid address.");
  }
  const balance = await liquidLbtcBalanceSat(adapter);
  if (balance === null) {
    throw new Error(
      "Could not read the L-BTC balance before draining the account, so the amount could not be confirmed. Try again.",
    );
  }
  if (balance !== amountSat) {
    throw new Error(
      `The L-BTC balance changed since you reviewed this send (${balance.toLocaleString()} sats now, ${amountSat.toLocaleString()} reviewed). Review it again.`,
    );
  }
}
