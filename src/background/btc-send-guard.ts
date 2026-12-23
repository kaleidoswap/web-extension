/**
 * The send guard for on-chain BTC sends from the rgb-lib rails (RGB_LN, RGB
 * and RGB_L1). An accepted send must never come back as a plain failure: the
 * RLN node answers `/sendbtc` with a txid, but a transport that drops it, or
 * a node that does not return one, used to surface as "did not return a
 * transaction ID" — a retryable error for a payment already in the mempool.
 *
 * Like the Liquid guard, evidence is the wallet's own history: a snapshot of
 * txids before the send, and the history after a failure. A new outgoing
 * transaction is the send — its txid is recovered and returned as a pending
 * success. Nothing new proves nothing yet, so the outcome is remembered and
 * the next send is blocked until a fresh listing still shows nothing new.
 */
import { log } from "@/lib/log";
import { getErrorMessage } from "@/lib/error";
import {
  decideRecovery,
  type RecoveryDecision,
  type TransferSubmissionAssessment,
} from "@/lib/transfers/submission-state";
import {
  classifyTransferError,
  type TransferErrorClassification,
} from "@/lib/transfers/transfer-errors";
import { ownSpendTxids } from "@/background/own-spends";
import type { TransferVerdict } from "@/background/transfer-verdict";

interface BtcGuardableAdapter {
  protocolName: string;
  listTransactions?: () => Promise<unknown>;
  refreshBalances?: () => Promise<unknown>;
}

export interface BtcSendSnapshot {
  txids: string[];
}

const UNRESOLVED_KEY_PREFIX = "unresolved_btc_send:";
const GUARDED_PROTOCOLS: ReadonlySet<string> = new Set(["RGB_LN", "RGB", "RGB_L1"]);

/** Whether the route guards BTC sends from this adapter. */
export function isBtcSendGuarded(protocolName: string): boolean {
  return GUARDED_PROTOCOLS.has(protocolName);
}

/** The engine's message when the account accepted the send but returned no txid. */
const MISSING_TXID_HINTS: readonly string[] = ["did not return a transaction ID"];

/** Failures the RLN node raises while validating the request, before signing. */
const RLN_PRE_BROADCAST_HINTS: ReadonlyArray<{
  hints: readonly string[];
  category: TransferErrorClassification["category"];
}> = [
  {
    hints: ["Invalid address", "InvalidAddress", "Unknown address"],
    category: "invalid-recipient",
  },
  { hints: ["Invalid amount", "InvalidAmount", "below the dust"], category: "invalid-amount" },
  { hints: ["Invalid fee rate", "InvalidFeeRate"], category: "invalid-amount" },
];

export function isMissingTxidError(error: unknown): boolean {
  const message = getErrorMessage(error, "").toLowerCase();
  return MISSING_TXID_HINTS.some((hint) => message.includes(hint.toLowerCase()));
}

function classify(error: unknown): TransferErrorClassification {
  const rawMessage = getErrorMessage(error, "BTC send failed");
  if (isMissingTxidError(error)) {
    // Accepted, not traceable: the opposite of safe to retry.
    return {
      category: "broadcast-failed",
      retryability: "unsafe",
      userActionable: false,
      rawMessage,
    };
  }
  const lower = rawMessage.toLowerCase();
  for (const { hints, category } of RLN_PRE_BROADCAST_HINTS) {
    if (hints.some((hint) => lower.includes(hint.toLowerCase()))) {
      return { category, retryability: "safe", userActionable: false, rawMessage };
    }
  }
  return classifyTransferError(error);
}

interface HistoryRow {
  id?: unknown;
  txid?: unknown;
  type?: unknown;
  /** Net debit in sats for a send (amount plus fee), as the adapters map it. */
  amount?: unknown;
}

function rowTxid(row: HistoryRow): string | null {
  const id = typeof row.txid === "string" ? row.txid : typeof row.id === "string" ? row.id : "";
  return id || null;
}

function historyTxids(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => rowTxid(row as HistoryRow)).filter((t): t is string => !!t);
}

/** Take the pre-send snapshot. Null when the adapter cannot list history. */
export async function snapshotBtcHistory(
  adapter: BtcGuardableAdapter,
): Promise<BtcSendSnapshot | null> {
  if (!adapter.listTransactions) return null;
  const rows = await adapter.listTransactions().catch(() => null);
  return rows === null ? null : { txids: historyTxids(rows) };
}

/**
 * The pre-send snapshot, or no send at all: without it a failure could not
 * be judged and the send would run unguarded.
 */
export async function requireBtcHistorySnapshot(
  adapter: BtcGuardableAdapter,
): Promise<BtcSendSnapshot> {
  const snapshot = await snapshotBtcHistory(adapter);
  if (!snapshot) {
    throw new Error(
      "Could not read the wallet history before sending, so the send's outcome could not be verified. Try again.",
    );
  }
  return snapshot;
}

/**
 * How long an unresolved outcome is held before a listing that shows nothing
 * new may lift it. The node's own listing can lag its broadcast, so an early
 * "nothing new" is not evidence; after this long it is.
 */
export const BTC_UNRESOLVED_MIN_AGE_MS = 60_000;

/**
 * Whether a history row's amount can be the send that was attempted: the
 * row's net debit covers the amount, plus at most a plausible fee. Other
 * spends from the same account (a swap lockup, a concurrent send) must not
 * be taken for it.
 */
function amountMatches(row: HistoryRow, amountSat: number | undefined): boolean {
  if (amountSat === undefined) return true;
  const debit = typeof row.amount === "number" ? row.amount : NaN;
  if (!Number.isFinite(debit)) return false;
  if (!Number.isFinite(amountSat) || amountSat <= 0) return false;
  const feeAllowance = Math.max(BTC_MATCH_MIN_FEE_ALLOWANCE_SAT, Math.ceil(amountSat * 0.25));
  return debit >= amountSat && debit <= amountSat + feeAllowance;
}

/** On-chain fees run to tens of thousands of sats during fee spikes; allow 50k sats or 25%. */
export const BTC_MATCH_MIN_FEE_ALLOWANCE_SAT = 50_000;

/**
 * A new outgoing transaction since the snapshot that can be the attempted
 * send, if the history shows one. `undefined` when the history could not be
 * listed, which is no evidence either way. With `sync`, the adapter's history
 * is refreshed first and a refresh that fails is no evidence either: an
 * RGB-L1 listing is a local database a crashed send may never have written.
 */
async function newSendSince(
  adapter: BtcGuardableAdapter,
  snapshot: BtcSendSnapshot,
  amountSat: number | undefined,
  options?: { sync?: boolean },
): Promise<{ txid: string } | null | undefined> {
  if (!adapter.listTransactions) return undefined;
  if (options?.sync && adapter.refreshBalances) {
    const refreshed = await adapter.refreshBalances().then(
      () => true,
      () => false,
    );
    if (!refreshed) return undefined;
  }
  const rows = await adapter.listTransactions().catch(() => null);
  if (!Array.isArray(rows)) return undefined;
  const known = new Set(snapshot.txids);
  const own = await ownSpendTxids();
  for (const row of rows as HistoryRow[]) {
    const txid = rowTxid(row);
    if (
      txid &&
      !known.has(txid) &&
      !own.has(txid) &&
      row.type === "send" &&
      amountMatches(row, amountSat)
    ) {
      return { txid };
    }
  }
  return null;
}

/**
 * After an accepted-without-txid failure: the txid of the send the history
 * now shows for this amount, or null when it shows none (yet).
 */
export async function recoverSentTxid(
  adapter: BtcGuardableAdapter,
  snapshot: BtcSendSnapshot | null,
  amountSat: number,
): Promise<string | null> {
  if (!snapshot) return null;
  const found = await newSendSince(adapter, snapshot, amountSat);
  return found ? found.txid : null;
}

function unresolvedKey(protocolName: string): string {
  return `${UNRESOLVED_KEY_PREFIX}${protocolName}`;
}

interface StoredBlock {
  at: number;
  snapshot: BtcSendSnapshot;
  category: string;
  /** The amount the held send asked for, to recognise it in the history. */
  amountSat?: number;
  /** When a successful listing last showed nothing new; a second one, later, lifts. */
  cleanListingAt?: number;
  /** Set when chrome.storage.local failed to read; forces fail-closed refusal. */
  storageReadError?: boolean;
}

/** In-memory fallback so a storage.local write failure cannot drop an active hold. */
const inMemoryBlocks = new Map<string, StoredBlock>();

/** A hold lifts only after two clean listings this far apart, past the minimum age. */
export const BTC_UNRESOLVED_RECHECK_MS = 30_000;

async function readBlock(protocolName: string): Promise<StoredBlock | null> {
  const key = unresolvedKey(protocolName);
  try {
    const stored = await chrome.storage.local.get(key);
    const value = (stored as Record<string, unknown>)[key];
    if (value && typeof value === "object") return value as StoredBlock;
    return inMemoryBlocks.get(key) ?? null;
  } catch (err) {
    // Fail CLOSED on storage read errors so a transient failure cannot bypass a hold.
    log.warn("[Background] could not read unresolved BTC send hold; failing closed", {
      protocol: protocolName,
      error: err instanceof Error ? err.message : String(err),
    });
    return (
      inMemoryBlocks.get(key) ?? {
        at: Date.now(),
        snapshot: { txids: [] },
        category: "unknown",
        storageReadError: true,
      }
    );
  }
}

export async function clearUnresolvedBtcOutcome(protocolName: string): Promise<void> {
  const key = unresolvedKey(protocolName);
  inMemoryBlocks.delete(key);
  await chrome.storage.local.remove(key).catch(() => undefined);
}

/**
 * Classify a failed BTC send against the pre-send history and ride the
 * verdict on the error's `data`, the shape the popup already reads. An
 * outcome the history does not rule out is remembered with its snapshot.
 */
export async function attachBtcTransferVerdict(
  adapter: BtcGuardableAdapter,
  error: unknown,
  snapshot: BtcSendSnapshot | null,
  amountSat: number,
): Promise<TransferVerdict> {
  const classification = classify(error);
  let assessment: TransferSubmissionAssessment | null = null;
  if (classification.retryability !== "safe" && snapshot) {
    const found = await newSendSince(adapter, snapshot, amountSat);
    // One direction only at failure time: a transaction in the history is the
    // send; none yet is no proof it never went out.
    assessment = found
      ? { state: "submitted", requiresCleanup: false, txid: found.txid }
      : { state: "unknown", requiresCleanup: false };
  }
  const decision = decideRecovery(classification, assessment);
  const verdict: TransferVerdict = { classification, assessment, decision };

  log.warn("[Background] BTC send failed; recovery assessed", {
    protocol: adapter.protocolName,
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
      amountSat,
    };
    const key = unresolvedKey(adapter.protocolName);
    await chrome.storage.local
      .set({ [key]: block })
      .then(() => {
        inMemoryBlocks.delete(key);
      })
      .catch((err) => {
        inMemoryBlocks.set(key, block);
        log.warn("[Background] failed to persist unresolved BTC send hold; keeping in memory", {
          protocol: adapter.protocolName,
          error: err instanceof Error ? err.message : String(err),
        });
      });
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
 * The outcome of an accepted send whose txid was recovered from the history
 * by matching rather than reported by the node: the send screen keeps the
 * destination blocked and points at the transaction to verify, instead of
 * showing a confirmed payment on a txid that was inferred.
 */
export function recoveredSendError(txid: string): Error {
  const error = new Error(
    `The send was accepted but the node did not report its transaction id; the wallet history shows ${txid} as the likely transaction. Verify it in Activity before sending again.`,
  );
  (error as Error & { data?: unknown }).data = {
    transferError: {
      classification: {
        category: "broadcast-failed",
        retryability: "unsafe",
        userActionable: false,
        rawMessage: error.message,
      } satisfies TransferErrorClassification,
      assessment: { state: "submitted", requiresCleanup: false, txid },
      decision: {
        action: "inspect",
        allowsResend: false,
        reason: "The send is on the network under a matched, not reported, transaction id.",
      } satisfies RecoveryDecision,
    } satisfies TransferVerdict,
  };
  return error;
}

/**
 * Refuse a new BTC send from an account whose previous send is unresolved.
 * The hold resolves one of two ways: the history shows the earlier send on
 * the network, in which case this attempt is refused with its txid and the
 * hold is cleared (the outcome is known; the next send is a new payment); or
 * a listing that succeeded, taken once the hold is old enough for its
 * absence to mean something, shows nothing new sent, and the hold lifts.
 * Until then every attempt is refused.
 */
export async function assertNoUnresolvedBtcOutcome(
  adapter: BtcGuardableAdapter,
  { keepHold = false }: { /** The user will not see this refusal. */ keepHold?: boolean } = {},
): Promise<void> {
  const block = await readBlock(adapter.protocolName);
  if (!block) return;
  if (block.storageReadError) {
    const error = new Error(
      "Could not verify whether a previous Bitcoin send completed (storage unavailable). Check Activity before sending again.",
    );
    (error as Error & { data?: unknown }).data = {
      transferError: {
        classification: {
          category: "unknown",
          retryability: "unknown",
          userActionable: false,
          rawMessage: error.message,
        } satisfies TransferErrorClassification,
        assessment: { state: "unknown", requiresCleanup: false },
        decision: {
          action: "inspect",
          allowsResend: false,
          reason: error.message,
        } satisfies RecoveryDecision,
      } satisfies TransferVerdict,
    };
    throw error;
  }

  let found = await newSendSince(adapter, block.snapshot, block.amountSat, { sync: true });
  const now = Date.now();
  const oldEnough = now - block.at >= BTC_UNRESOLVED_MIN_AGE_MS;
  if (found === null && oldEnough) {
    // Absence has to hold across two successful listings spaced apart: one
    // can still be behind the broadcast it is meant to show.
    if (
      block.cleanListingAt !== undefined &&
      now - block.cleanListingAt >= BTC_UNRESOLVED_RECHECK_MS
    ) {
      log.info("[Background] unresolved BTC send lifted: two listings show nothing new sent", {
        protocol: adapter.protocolName,
      });
      await clearUnresolvedBtcOutcome(adapter.protocolName);
      return;
    }
    if (block.cleanListingAt === undefined) {
      await chrome.storage.local
        .set({ [unresolvedKey(adapter.protocolName)]: { ...block, cleanListingAt: now } })
        .catch(() => undefined);
    }
  }
  // Too soon, no sync, or only one clean listing so far: absence proves nothing yet.
  if (found === null) found = undefined;
  if (found && !keepHold) {
    // Known now: the earlier send is on the network. Refuse this attempt so
    // the user sees it, and let the next send through as a new payment.
    await clearUnresolvedBtcOutcome(adapter.protocolName);
  }

  const assessment: TransferSubmissionAssessment = found
    ? { state: "submitted", requiresCleanup: false, txid: found.txid }
    : { state: "unknown", requiresCleanup: false };
  const error = new Error(
    found
      ? `A previous on-chain send from this account is on the network (${found.txid}). Check Activity before sending again.`
      : "A previous on-chain send from this account has an unresolved outcome. Check Activity before sending again.",
  );
  (error as Error & { data?: unknown }).data = {
    transferError: {
      classification: classifyTransferError(error),
      assessment,
      decision: {
        action: "inspect",
        allowsResend: false,
        reason: "An earlier send from this account may still be on the wire.",
      } satisfies RecoveryDecision,
    },
  };
  throw error;
}
