/**
 * Did a failed Liquid send go out? Liquid has no rgb-lib transfer ledger with
 * per-phase statuses, so the RGB assessor cannot answer this: its rows carry
 * neither `status` nor `kind`, and with any history at all it answers
 * "unknown" forever. What Liquid does have is a wallet whose history, after a
 * rescan, lists every transaction that spends from it, mempool included. The
 * evidence is therefore a diff: transactions in the history after the failure
 * that were not there before it, spending the asset that was being sent.
 *
 * Errors are read by where lwk raises them. Everything up to `finish`, `sign`
 * and `finalize` happens before the transaction exists on the network; only
 * `broadcast` and what follows can have put it there.
 */
import { getErrorMessage } from "@/lib/error";
import type { TransferSubmissionAssessment } from "@/lib/transfers/submission-state";
import type { TransferErrorClassification } from "@/lib/transfers/transfer-errors";
import { isLiquidPolicyAsset } from "@/lib/wallet/liquid-assets";

/** A row of the Liquid account's history, as `listTransfers` returns it. */
export interface LiquidHistoryRow {
  txid?: unknown;
  type?: unknown;
  balance?: unknown;
}

/** The outcome evidence stored with an unresolved Liquid send. */
export interface LiquidSendSnapshot {
  /** Every txid the history held before the send was attempted. */
  txids: string[];
}

const PRE_BROADCAST_HINTS: ReadonlyArray<{
  hints: readonly string[];
  category: TransferErrorClassification["category"];
}> = [
  {
    hints: ["Insufficient funds", "InsufficientFunds", "insufficient L-BTC", "not enough"],
    category: "insufficient-balance",
  },
  {
    hints: [
      "whole L-BTC balance",
      "Expected a blinded address",
      "non-blinded",
      "Address must be confidential",
      "unconfidential address",
      "Invalid address",
      "invalid address",
      "InvalidAddress",
      "different network",
      "wrong network",
      "is on Liquid",
      "base58",
      "bech32",
      "blech32",
    ],
    category: "invalid-recipient",
  },
  {
    hints: ["Amount must be", "amount must be", "below the dust", "dust limit", "zero amount"],
    category: "invalid-amount",
  },
  {
    hints: ["not supported", "NOT_SUPPORTED", "unsupported", "addExplicitRecipient"],
    category: "unsupported",
  },
];

/** lwk/engine messages that prove the broadcast stage was reached. */
const POST_BROADCAST_HINTS: readonly string[] = [
  "did not return a transaction ID",
  "broadcast",
  "sendrawtransaction",
  "mempool",
];

const CONNECTION_HINTS: readonly string[] = [
  "network error",
  "Failed to fetch",
  "fetch failed",
  "timed out",
  "timeout",
  "ECONNREFUSED",
  "NOT_CONNECTED",
  "Not connected",
  "status 5",
  "esplora",
  "waterfalls",
];

function includesAny(haystack: string, needles: readonly string[]): boolean {
  const lower = haystack.toLowerCase();
  return needles.some((n) => lower.includes(n.toLowerCase()));
}

/**
 * Classify a Liquid send failure by the stage lwk raises it at. Unknown
 * messages stay `unknown`: the history diff decides, not a guess.
 */
export function classifyLiquidSendError(err: unknown): TransferErrorClassification {
  const rawMessage = getErrorMessage(err, "Liquid send failed");
  if (includesAny(rawMessage, POST_BROADCAST_HINTS)) {
    return {
      category: "broadcast-failed",
      retryability: "unsafe",
      userActionable: false,
      rawMessage,
    };
  }
  for (const { hints, category } of PRE_BROADCAST_HINTS) {
    if (includesAny(rawMessage, hints)) {
      return {
        category,
        retryability: "safe",
        userActionable: category === "insufficient-balance",
        rawMessage,
      };
    }
  }
  if (includesAny(rawMessage, CONNECTION_HINTS)) {
    return { category: "connection", retryability: "unknown", userActionable: true, rawMessage };
  }
  return { category: "unknown", retryability: "unknown", userActionable: false, rawMessage };
}

function readTxid(row: LiquidHistoryRow): string | null {
  return typeof row.txid === "string" && row.txid ? row.txid : null;
}

/** How much of the requested asset (L-BTC by default) the row debits, if any. */
function debitOf(row: LiquidHistoryRow, assetId: string | undefined): number | null {
  if (!Array.isArray(row.balance)) return null;
  const requestedAsset = assetId?.toLowerCase();
  let debit: number | null = null;
  for (const entry of row.balance) {
    if (!entry || typeof entry !== "object") continue;
    const { asset_id, value } = entry as { asset_id?: unknown; value?: unknown };
    const delta = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
    if (!(delta < 0)) continue;
    if (typeof asset_id !== "string") continue;
    const matchesAsset =
      requestedAsset === undefined
        ? isLiquidPolicyAsset(asset_id)
        : asset_id.toLowerCase() === requestedAsset;
    if (!matchesAsset) continue;
    debit = (debit ?? 0) + -delta;
  }
  return debit;
}

/**
 * Whether a history row can be the attempted send: an outgoing transaction
 * that takes the asset out of the wallet, and when the attempted amount is
 * known, takes that much — exactly for an asset, or at least that much for
 * L-BTC, whose debit is the amount plus whatever fee the send paid. The fee
 * is not bounded here: the fee rate is the caller's, and a transaction that
 * paid a large one is still the send. A row that spent less than the amount
 * (an asset send's fee, a redeposit) is another transaction, not this one.
 */
function canBeTheSend(
  row: LiquidHistoryRow,
  assetId: string | undefined,
  amount: number | undefined,
): boolean {
  if (row.type !== "outgoing") return false;
  const debit = debitOf(row, assetId);
  if (debit === null) return false;
  if (amount === undefined) return true;
  return assetId === undefined ? debit >= amount : debit === amount;
}

/**
 * The transaction id a Liquid send returned. The engine adapter reports an
 * L-BTC send as `{ txid }` and an asset send as `{ paymentHash }` (the same
 * transaction hash under the name its common send result uses); a bare
 * string is accepted too. Null when the result names no transaction.
 */
export function liquidSentTxid(sent: unknown): string | null {
  if (typeof sent === "string") return sent || null;
  if (!sent || typeof sent !== "object") return null;
  const { txid, paymentHash } = sent as { txid?: unknown; paymentHash?: unknown };
  if (typeof txid === "string" && txid) return txid;
  if (typeof paymentHash === "string" && paymentHash) return paymentHash;
  return null;
}

/** The txids a history holds, for a snapshot taken before a send. */
export function liquidHistoryTxids(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => readTxid(row as LiquidHistoryRow)).filter((t): t is string => !!t);
}

/**
 * Compare the history after a failed send with the snapshot taken before it.
 * A new transaction spending the asset is the send, on the network; none
 * after a rescan is the evidence that nothing went out.
 */
export function assessLiquidSendOutcome(args: {
  before: LiquidSendSnapshot;
  after: unknown;
  /** The asset that was being sent; undefined for L-BTC. */
  assetId: string | undefined;
  /** The amount that was being sent, in the asset's smallest unit (sats for L-BTC). */
  amount?: number;
  /** Transactions this wallet broadcast through other flows; never the send. */
  ownTxids?: ReadonlySet<string>;
}): TransferSubmissionAssessment {
  const { before, after, assetId, amount, ownTxids } = args;
  if (!Array.isArray(after)) return { state: "unknown", requiresCleanup: false };
  const known = new Set(before.txids);
  const sent = (after as LiquidHistoryRow[]).find((row) => {
    const txid = readTxid(row);
    return !!txid && !known.has(txid) && !ownTxids?.has(txid) && canBeTheSend(row, assetId, amount);
  });
  if (sent) {
    return {
      state: "submitted",
      requiresCleanup: false,
      observedStatus: typeof sent.type === "string" ? sent.type : undefined,
      txid: readTxid(sent) ?? undefined,
    };
  }
  return { state: "not-submitted", requiresCleanup: false };
}
