/**
 * Reading and rescuing corridor swaps.
 *
 * The venue persists every swap as a plain-JSON record, but its store port
 * only exposes `listPending()` — records in `prepared` or `funded`. That is
 * the right surface for the reconcile loop and the wrong one for a user: it
 * hides both the swaps that ended (nothing to show in history) and the ones
 * that got stuck with funds locked (`needs_recovery`), which are exactly the
 * two a person asks about.
 *
 * So we read the records directly. The layout is the engine store's:
 * `arkade:intents:<network>:<walletId>:swap:<rfq_id>` → the record's JSON, one key each, on the
 * same `chrome.storage.local` the engine platform was given. That is a
 * coupling to another package's key namespace, and it is deliberate — the
 * alternative is a second index in this extension that drifts from the
 * records the venue actually acts on. `tests/unit/arkade-intents-swaps.test.ts`
 * writes through the engine's own store and asserts we still find it, so a
 * renamed prefix fails a test here instead of silently emptying the list.
 */

import { ArkadeIntentsStore } from "@kaleidoswap/wallet-engine/swap";
import { arkadeClientManager } from "@/protocols/arkade/client-manager";
import { requireArkadeIntentsVenue } from "./arkade-intents-session";
import type { ArkadeSwapPhase, ArkadeSwapRecord } from "kaleidoswap/arkade";
import { log } from "@/lib/log";
import type { IntentsLockup } from "@/lib/intents/locked-balance";

/** Legacy namespace, retained only for migration tests. Never scan it as current history. */
export const SWAP_KEY_PREFIX = "arkade:intents:swap:";

/**
 * Marker written right before `wallet.send()` for an Intents send, cleared once
 * `notifyFunded()` records the funded swap. If the send throws after broadcast
 * or the SW restarts mid-flight, the swap record stays in `prepared`, and this
 * marker tells outcome checks, balance adjustment, and Activity that funds may
 * already be on the wire.
 */
export const FUNDING_ATTEMPTED_PREFIX = "arkade:intents:funding-attempted:";

export async function markArkadeIntentsFundingAttempted(rfqId: string): Promise<void> {
  await chrome.storage.local
    .set({ [`${FUNDING_ATTEMPTED_PREFIX}${rfqId}`]: Date.now() })
    .catch(() => undefined);
  invalidateArkadeIntentsLockups();
}

export async function clearArkadeIntentsFundingAttempted(rfqId: string): Promise<void> {
  await chrome.storage.local.remove(`${FUNDING_ATTEMPTED_PREFIX}${rfqId}`).catch(() => undefined);
}

/** Match the engine's wallet/network scope, including its ownership-checked legacy adoption. */
async function currentSwapPrefix(): Promise<string | null> {
  if (!arkadeClientManager.isInitialized()) return null;
  const wallet = arkadeClientManager.getWallet();
  const network = String((await wallet.arkProvider.getInfo()).network ?? "");
  if (!network) throw new Error("Arkade network unavailable");
  const scope = await ArkadeIntentsStore.scopeOf(wallet, network);
  await ArkadeIntentsStore.forWallet(wallet, network);
  // A wallet switch while resolving the scope must not expose the old wallet's records.
  if (!arkadeClientManager.isInitialized() || arkadeClientManager.getWallet() !== wallet)
    return null;
  return `arkade:intents:${scope.network}:${scope.walletId.toLowerCase()}:swap:`;
}

/** A corridor swap as the UI needs it — no live objects, no covenant guts. */
export interface ArkadeIntentsSwapView {
  id: string;
  /** Which way the money went, derived from the route. */
  direction: "send" | "receive";
  phase: ArkadeSwapPhase;
  createdAt: number;
  /** What the user gives up, sats. */
  fromAmountSats: number;
  /** What the user gets, sats. */
  toAmountSats: number;
  /** The solver's spread. Intents quotes carry no separate fee field. */
  feeSats: number;
  /** When the trader's unilateral refund becomes pushable, unix seconds. */
  refundLocktime?: number;
  /** Terminal evidence — the Arkade txid that settled or refunded it. */
  resolvedTxid?: string;
  fundingTxid?: string;
  /** True when `wallet.send()` was started for this send before `notifyFunded` completed. */
  fundingAttempted?: boolean;
  /** Why the manager gave up on this swap, when `phase === "failed"`. */
  failureReason?: string;
  /** The solver that signed the quote (x-only pubkey hex). */
  solverPubkey?: string;
  /** Receive route: the hold invoice the payer was given, and its deadline. */
  invoice?: string;
  invoiceExpiresAt?: number;
  /**
   * The swap manager's own state once armed: on a receive "pending" means the
   * solver has not funded yet (payer has not paid), "claimable"/"claimed"
   * means it has and our claim is due / in flight.
   */
  managerState?: string;
  /**
   * Set when the user has funds at stake and something to do about it:
   * `refund` once the window has opened, `wait` until it does, `recover`
   * when the lockup's batch was swept and VTXO recovery has to run first —
   * whether the SDK flagged it (`needs_recovery`) or arkd refused the push
   * (`VTXO_RECOVERABLE`).
   */
  stuck?: "refund" | "wait" | "recover";
}

function isTerminal(phase: ArkadeSwapPhase): boolean {
  return phase === "settled" || phase === "refunded" || phase === "cancelled";
}

/**
 * arkd's refusal to spend a swept or expired VTXO offchain:
 * `VTXO_RECOVERABLE (8): <outpoint> is recoverable`. The SDK's indexer-backed
 * sweep check raises this before the push and the record lands in
 * `needs_recovery`; when the indexer has not flagged the VTXO yet, arkd
 * rejects the submitted refund instead and the manager keeps the raw error as
 * a plain `failed` reason. Either way the remediation is the wallet's VTXO
 * recovery, so both must classify as `recover`.
 */
const VTXO_RECOVERABLE = /VTXO_RECOVERABLE/i;

function recoverableFailure(record: ArkadeSwapRecord): boolean {
  return typeof record.failureReason === "string" && VTXO_RECOVERABLE.test(record.failureReason);
}

/**
 * What the user can do about a swap that hasn't ended.
 *
 * Only the send route can strand the user's own money: they funded a lockup
 * and the solver may never claim it. On a receive the payer's hold invoice is
 * never captured unless we claim, so a failure costs them nothing and there
 * is nothing to refund — listing those as actionable would be inventing an
 * emergency.
 */
function classifyStuck(
  record: ArkadeSwapRecord,
  nowSeconds: number,
): ArkadeIntentsSwapView["stuck"] {
  if (record.phase === "needs_recovery") return "recover";
  if (isTerminal(record.phase)) return undefined;
  if (record.route !== "arkade:BTC->lightning:BTC") return undefined;
  // `prepared` means nothing was funded, so there is nothing at stake yet.
  // `failed` is the opposite: the manager gave up retrying an action after
  // funding, so the lockup is still out there and the refund is ours to retry.
  if (record.phase !== "funded" && record.phase !== "failed") return undefined;
  // arkd already refused the offchain spend of the lockup VTXO: a refund
  // retry cannot succeed until the wallet's VTXO recovery has run.
  if (recoverableFailure(record)) return "recover";
  const locktime = record.quote?.refund_locktime;
  if (typeof locktime !== "number") return "wait";
  return locktime <= nowSeconds ? "refund" : "wait";
}

/**
 * `@arkade-os/swap` 0.0.20 types quote amounts `number | string`, the string
 * being an asset leg's decimal. Both routes are sats, and this is display
 * only, so anything else reads as 0 rather than failing the whole list.
 */
function quoteSats(value: number | string | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

function toView(
  record: ArkadeSwapRecord,
  nowSeconds: number,
  fundingAttempted = false,
): ArkadeIntentsSwapView {
  const fromAmountSats = quoteSats(record.quote?.from_amount);
  const toAmountSats = quoteSats(record.quote?.to_amount);
  return {
    id: record.id,
    direction: record.route === "arkade:BTC->lightning:BTC" ? "send" : "receive",
    phase: record.phase,
    createdAt: record.createdAt,
    fromAmountSats,
    toAmountSats,
    // The wire quote has no fee field — the spread IS the difference between
    // the two legs, which is why the SDK's own summary computes it too.
    feeSats: Math.max(0, fromAmountSats - toAmountSats),
    refundLocktime: record.quote?.refund_locktime,
    resolvedTxid: record.resolvedTxid,
    fundingTxid: record.fundingTxid,
    ...(fundingAttempted ? { fundingAttempted: true } : {}),
    failureReason: record.failureReason,
    solverPubkey:
      typeof record.quote?.solver_pubkey === "string" ? record.quote.solver_pubkey : undefined,
    invoice: record.invoice,
    invoiceExpiresAt: record.invoiceExpiresAt,
    managerState: typeof record.managerState === "string" ? record.managerState : undefined,
    stuck: classifyStuck(record, nowSeconds),
  };
}

/**
 * Every corridor swap this wallet has records for, newest first — including
 * the terminal ones history is made of.
 *
 * A record that will not parse is skipped rather than thrown on: one corrupt
 * key must not empty the whole list, and the reconcile loop reads its own
 * copies through the venue regardless.
 */
export async function listArkadeIntentsSwaps(): Promise<ArkadeIntentsSwapView[]> {
  const prefix = await currentSwapPrefix();
  if (!prefix) return [];
  const all = await chrome.storage.local.get(null);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const views: ArkadeIntentsSwapView[] = [];
  for (const [key, value] of Object.entries(all ?? {})) {
    if (!key.startsWith(prefix) || typeof value !== "string") continue;
    try {
      const record = JSON.parse(value) as ArkadeSwapRecord;
      const fundingAttempted =
        !isTerminal(record.phase) && Boolean(all?.[`${FUNDING_ATTEMPTED_PREFIX}${record.id}`]);
      views.push(toView(record, nowSeconds, fundingAttempted));
    } catch (error) {
      log.warn(`[ArkadeIntents] Skipping unreadable swap record ${key}:`, error);
    }
  }
  return views.sort((a, b) => b.createdAt - a.createdAt);
}

const lockupPrefixByWallet = new WeakMap<object, string>();

/**
 * Funded sends whose lockup may still hold the user's sats, for the balance
 * read. The prefix is cached per wallet: resolving it asks arkd for the
 * network, and the balance is polled.
 */
const LOCKUP_READ_TTL_MS = 1_000;
let lockupRead: { prefix: string; at: number; result: Promise<IntentsLockup[]> } | null = null;

/** Drop the short-lived lockup read, so the next balance sees a fresh funding. */
export function invalidateArkadeIntentsLockups(): void {
  lockupRead = null;
}

export async function listArkadeIntentsLockups(): Promise<IntentsLockup[]> {
  if (!arkadeClientManager.isInitialized()) return [];
  const wallet = arkadeClientManager.getWallet();
  let prefix = lockupPrefixByWallet.get(wallet) ?? null;
  if (!prefix) {
    prefix = await currentSwapPrefix();
    if (!prefix) return [];
    if (arkadeClientManager.getWallet() === wallet) lockupPrefixByWallet.set(wallet, prefix);
  }
  // One dashboard render reads the balance several times; share one storage scan.
  const now = Date.now();
  if (lockupRead && lockupRead.prefix === prefix && now - lockupRead.at < LOCKUP_READ_TTL_MS) {
    return lockupRead.result;
  }
  const result = readLockups(prefix);
  lockupRead = { prefix, at: now, result };
  result.catch(() => {
    if (lockupRead?.result === result) lockupRead = null;
  });
  return result;
}

async function readLockups(prefix: string): Promise<IntentsLockup[]> {
  const all = await chrome.storage.local.get(null);
  const lockups: IntentsLockup[] = [];
  for (const [key, value] of Object.entries(all ?? {})) {
    if (!key.startsWith(prefix) || typeof value !== "string") continue;
    let record: ArkadeSwapRecord;
    try {
      record = JSON.parse(value) as ArkadeSwapRecord;
    } catch {
      continue;
    }
    if (record.route !== "arkade:BTC->lightning:BTC" || isTerminal(record.phase)) continue;
    const hasTxid = typeof record.fundingTxid === "string" && record.fundingTxid.length > 0;
    const fundingAttempted = Boolean(all?.[`${FUNDING_ATTEMPTED_PREFIX}${record.id}`]);
    const hasAmbiguousOrReconciledLockup =
      record.phase === "funded" || (record.phase === "prepared" && fundingAttempted);
    if (!hasTxid && !hasAmbiguousOrReconciledLockup) continue;
    const amountSats =
      typeof record.fundAmountSats === "number"
        ? record.fundAmountSats
        : quoteSats(record.quote?.from_amount);
    if (amountSats > 0) {
      lockups.push({ fundingTxid: hasTxid ? record.fundingTxid! : record.id, amountSats });
    }
  }
  return lockups;
}

/**
 * What became of this wallet's corridor sends of `paymentHash`, for a reverse
 * swap it paid through Intents: `succeeded` once one settled, `pending` while
 * one is funded and still open, `failed` when none moved any money or every
 * funded one was refunded, so paying again is safe.
 */
export async function arkadeIntentsSendOutcome(
  paymentHash: string,
): Promise<"succeeded" | "failed" | "pending"> {
  const prefix = await currentSwapPrefix();
  if (!prefix) throw new Error("Unlock the Arkade wallet to check this payment");
  const all = await chrome.storage.local.get(null);
  const wanted = paymentHash.toLowerCase();
  let pending = false;
  for (const [key, value] of Object.entries(all ?? {})) {
    if (!key.startsWith(prefix) || typeof value !== "string") continue;
    let record: ArkadeSwapRecord;
    try {
      record = JSON.parse(value) as ArkadeSwapRecord;
    } catch {
      continue;
    }
    if (record.route !== "arkade:BTC->lightning:BTC") continue;
    const hash = (record.quote?.profile as { payment_hash?: unknown } | undefined)?.payment_hash;
    if (typeof hash !== "string" || hash.toLowerCase() !== wanted) continue;
    if (record.phase === "settled") return "succeeded";
    if (record.phase === "prepared") {
      if (all?.[`${FUNDING_ATTEMPTED_PREFIX}${record.id}`]) pending = true;
    } else if (!["refunded", "cancelled"].includes(record.phase)) {
      pending = true;
    }
  }
  return pending ? "pending" : "failed";
}

/**
 * What a refund press achieved. The venue's `refundSend` never throws for a
 * failed push (the manager polls with `allSettled` and keeps the error to
 * itself), so the outcome is read back from the persisted record instead.
 */
export type ArkadeIntentsRefundOutcome =
  | { kind: "refunded"; txid?: string }
  | { kind: "settled" }
  | { kind: "not_yet"; availableAt: number }
  | { kind: "recover" }
  | { kind: "pending"; reason?: string }
  | { kind: "failed"; reason?: string };

export interface ArkadeIntentsRefundResult {
  swap: ArkadeIntentsSwapView;
  outcome: ArkadeIntentsRefundOutcome;
}

async function readRecord(id: string): Promise<ArkadeSwapRecord> {
  const prefix = await currentSwapPrefix();
  if (!prefix) throw new Error("Unlock the Arkade wallet to read this swap");
  const raw = await chrome.storage.local.get(prefix + id);
  const value = raw?.[prefix + id];
  if (typeof value !== "string") {
    throw new Error(`No stored record for swap ${id}`);
  }
  return JSON.parse(value) as ArkadeSwapRecord;
}

function outcomeOf(record: ArkadeSwapRecord, nowSeconds: number): ArkadeIntentsRefundOutcome {
  switch (record.phase) {
    case "refunded":
      return { kind: "refunded", txid: record.resolvedTxid };
    case "settled":
      return { kind: "settled" };
    case "needs_recovery":
      return { kind: "recover" };
    case "failed":
      // arkd refused the lockup VTXO's offchain spend: no refund push can
      // succeed until the VTXO recovery has confirmed.
      if (recoverableFailure(record)) return { kind: "recover" };
      return { kind: "failed", reason: record.failureReason };
    default: {
      if (recoverableFailure(record)) return { kind: "recover" };
      const locktime = record.quote?.refund_locktime;
      if (typeof locktime === "number" && locktime > nowSeconds) {
        return { kind: "not_yet", availableAt: locktime };
      }
      // Still funded after a push: either the chain's median time has not
      // caught up with the locktime yet, or the push threw and the manager
      // kept the error. Either way the reconcile alarm retries.
      return { kind: "pending", reason: record.failureReason };
    }
  }
}

/**
 * Push the refund for a stalled send and report what actually happened.
 *
 * A press before `refund_locktime` does not reach the venue: the operator
 * would refuse the transaction, and the user needs the time, not an error.
 */
export async function refundArkadeIntentsSwap(
  id: string,
  ensureVenue: () => Promise<boolean>,
): Promise<ArkadeIntentsRefundResult> {
  const wallet = arkadeClientManager.getWallet();
  const before = await readRecord(id);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const early = outcomeOf(before, nowSeconds);
  if (early.kind !== "pending" && early.kind !== "failed") {
    return { swap: toView(before, nowSeconds), outcome: early };
  }
  if (!(await ensureVenue())) {
    throw new Error("Arkade Intents is not available: unlock the wallet and enable Intents.");
  }
  await requireArkadeIntentsVenue(wallet).refundSend(id);
  if (arkadeClientManager.getWallet() !== wallet) throw new Error("Arkade wallet changed");
  // Re-read rather than convert the return value: the venue hands back the
  // engine's narrower mirror of the record, and what the user should see is
  // what was persisted.
  const after = await readRecord(id);
  const now = Math.floor(Date.now() / 1000);
  const outcome = outcomeOf(after, now);
  if (outcome.kind === "pending" || outcome.kind === "failed") {
    log.warn(
      `[ArkadeIntents] Refund for ${id} did not complete (${outcome.kind}):`,
      outcome.reason,
    );
  }
  return { swap: toView(after, now), outcome };
}
