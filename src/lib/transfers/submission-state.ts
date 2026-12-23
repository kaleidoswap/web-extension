/**
 * Deciding whether a transfer reached the network, from rgb-lib's own states.
 *
 * `classifyTransferError` can only say what an error *implies*. When it says
 * "unknown", the answer has to come from evidence instead — and rgb-lib keeps
 * that evidence in the transfer's status, which `listTransfers` returns and this
 * extension has already plumbed end to end (LazyProtocolAdapters.listTransfers →
 * background/messages → background-api-protocol).
 *
 * The states, and why each maps the way it does:
 *
 *   Initiated             A batch transfer exists but has not been sent. Its
 *                         inputs are consumed in the local DB, so a re-send
 *                         would contend with itself — hence `requiresCleanup`
 *                         rather than a plain "go ahead".
 *   WaitingCounterparty   Consignments are posted and the signed PSBT is on
 *                         disk. Nothing is broadcast YET, but the next refresh
 *                         broadcasts it the moment recipients ACK. Treating
 *                         this as "not sent" is the mistake this module exists
 *                         to prevent: by the time a user taps Retry, it may be.
 *   WaitingConfirmations  Broadcast. In a mempool.
 *   WaitingSafeHeight     Broadcast, waiting out a reorg-safety height.
 *   Settled               Broadcast and confirmed.
 *   Failed                Aborted and inputs released. Safe.
 */

import { isInvoiceRefusal } from "@/lib/transfers/transfer-errors";

/** Whether the transaction reached, or will imminently reach, the network. */
export type TransferSubmissionState =
  /** Nothing is on the wire and nothing is scheduled to go. */
  | "not-submitted"
  /** On the wire, or one refresh away from it. Never re-send. */
  | "submitted"
  /** No evidence either way — the query failed, or nothing matched. */
  | "unknown";

export interface TransferSubmissionAssessment {
  state: TransferSubmissionState;
  /**
   * A pre-broadcast transfer is still holding its inputs. Re-sending without
   * failing it first produces "Insufficient total assignments" on the retry,
   * which is the confusing second error users report.
   */
  requiresCleanup: boolean;
  /** The rgb-lib status this verdict came from, for diagnostics. */
  observedStatus?: string;
  txid?: string;
}

/** rgb-lib statuses that mean the transaction is on the wire or about to be. */
const SUBMITTED_STATUSES = [
  "waitingcounterparty",
  "waitingconfirmations",
  "waitingsafeheight",
  "waitingbroadcast",
  "settled",
] as const;

/** rgb-lib statuses that hold inputs without having sent anything. */
const PRE_BROADCAST_STATUSES = ["initiated"] as const;

/** Terminal, inputs released. */
const RELEASED_STATUSES = ["failed", "expired"] as const;

/**
 * Transfer kinds that cannot be an outgoing send — every funded wallet holds
 * settled receive rows, which must never count as submission evidence.
 */
const NON_SEND_KINDS = ["issuance", "receiveblind", "receivewitness"] as const;

interface RawTransfer {
  status?: unknown;
  txid?: unknown;
  kind?: unknown;
}

function readStatus(entry: RawTransfer): string {
  return typeof entry.status === "string" ? entry.status.toLowerCase() : "";
}

function readTxid(entry: RawTransfer): string | undefined {
  return typeof entry.txid === "string" && entry.txid.length > 0 ? entry.txid : undefined;
}

function isNonSendKind(entry: RawTransfer): boolean {
  if (typeof entry.kind !== "string") return false;
  const kind = entry.kind.toLowerCase().replace(/[^a-z]/g, "");
  return (NON_SEND_KINDS as readonly string[]).includes(kind);
}

/**
 * Normalize whatever `listTransfers` returned into an array.
 *
 * The wasm binding returns a bare array; the RLN client wraps it in
 * `{ transfers: [...] }`. Both shapes reach this code depending on backing.
 * Null for any other shape: an answer that cannot be read is not an empty one.
 */
export function extractTransferList(raw: unknown): RawTransfer[] | null {
  if (Array.isArray(raw)) return raw as RawTransfer[];
  if (raw && typeof raw === "object") {
    const wrapped = (raw as { transfers?: unknown }).transfers;
    if (Array.isArray(wrapped)) return wrapped as RawTransfer[];
  }
  return null;
}

/**
 * Assess whether a send was submitted, given the transfers rgb-lib reports.
 *
 * `txid` narrows the search when the failed call got far enough to return one.
 * Without it we fall back to the most alarming state present, because the
 * question being asked is "could anything have gone out?" — and a single
 * submitted transfer answers yes regardless of how many others are idle.
 */
export function assessTransferSubmission(
  rawTransfers: unknown,
  txid?: string,
): TransferSubmissionAssessment {
  if (
    rawTransfers &&
    typeof rawTransfers === "object" &&
    (rawTransfers as { unsupported?: unknown }).unsupported === true
  ) {
    // The transport couldn't run the query (e.g. NWC without
    // rln_list_transfers) — a synthesized empty list is no evidence at all.
    return { state: "unknown", requiresCleanup: false };
  }

  const all = extractTransferList(rawTransfers);
  if (!all) return { state: "unknown", requiresCleanup: false };

  if (all.length === 0) {
    // No transfer rows at all. The send never got far enough to record one,
    // which is the dry-run begin phase failing — nothing was sent.
    return { state: "not-submitted", requiresCleanup: false };
  }

  // With a txid, evidence is whatever rgb-lib recorded under it. Without one,
  // only outgoing non-terminal rows are attributable to the failed send — a
  // settled row cannot be a send that failed seconds ago.
  const candidates = txid
    ? all.filter((t) => readTxid(t) === txid)
    : all.filter((t) => !isNonSendKind(t) && readStatus(t) !== "settled");

  if (txid && candidates.length === 0) {
    // We hold a txid the wallet has no record of. That is not evidence of
    // safety — it is evidence the two disagree.
    return { state: "unknown", requiresCleanup: false, txid };
  }

  if (candidates.length === 0) {
    // History exists, but none of it could be this send.
    return { state: "not-submitted", requiresCleanup: false };
  }

  const submitted = candidates.find((t) =>
    (SUBMITTED_STATUSES as readonly string[]).includes(readStatus(t)),
  );
  if (submitted) {
    return {
      state: "submitted",
      requiresCleanup: false,
      observedStatus: typeof submitted.status === "string" ? submitted.status : undefined,
      txid: readTxid(submitted) ?? txid,
    };
  }

  const stuck = candidates.find((t) =>
    (PRE_BROADCAST_STATUSES as readonly string[]).includes(readStatus(t)),
  );
  if (stuck) {
    return {
      state: "not-submitted",
      requiresCleanup: true,
      observedStatus: typeof stuck.status === "string" ? stuck.status : undefined,
      txid: readTxid(stuck) ?? txid,
    };
  }

  const released = candidates.every((t) =>
    (RELEASED_STATUSES as readonly string[]).includes(readStatus(t)),
  );
  if (released) {
    return { state: "not-submitted", requiresCleanup: false, txid };
  }

  // A status we do not recognise. New rgb-lib states must not silently read as
  // safe, so this falls to unknown and the caller keeps Retry hidden.
  return {
    state: "unknown",
    requiresCleanup: false,
    observedStatus: typeof candidates[0]?.status === "string" ? candidates[0].status : undefined,
    txid,
  };
}

/** What the UI may offer once error and evidence are combined. */
export type RecoveryAction =
  /** Re-send directly. */
  | "retry"
  /** Release the stuck transfer's inputs, then re-send. */
  | "retry-after-cleanup"
  /** Do not re-send. Show status and route to Activity/diagnostics. */
  | "inspect"
  /** Re-sending the same input cannot help; the user must change something. */
  | "edit-input";

export interface RecoveryDecision {
  action: RecoveryAction;
  /** True only when a re-send is being offered. */
  allowsResend: boolean;
  reason: string;
}

/**
 * Combine an error classification with submission evidence into one decision.
 *
 * Evidence outranks the error. A classification of "safe" is an inference from
 * a string; an observed `submitted` status is a fact, and the fact wins.
 */
export function decideRecovery(
  classification: { retryability: "safe" | "unsafe" | "unknown"; category: string },
  assessment: TransferSubmissionAssessment | null,
): RecoveryDecision {
  // An earlier send to the same invoice shows up as "submitted" evidence, but
  // this attempt was refused before it began: reading it as unresolved would
  // block every later send of the asset.
  if (classification.retryability === "safe" && isInvoiceRefusal(classification.category)) {
    return {
      action: "edit-input",
      allowsResend: false,
      reason: "The invoice cannot be paid; the recipient must issue a new one.",
    };
  }

  if (assessment?.state === "submitted") {
    return {
      action: "inspect",
      allowsResend: false,
      reason: "The wallet reports this transfer as submitted; re-sending would pay twice.",
    };
  }

  if (classification.retryability === "unsafe") {
    return {
      action: "inspect",
      allowsResend: false,
      reason: "The failure happened at or after broadcast, so the transfer may be on the network.",
    };
  }

  if (classification.retryability === "unknown") {
    // Only an explicit not-submitted verdict rescues an unknown error. A failed
    // or unavailable status check leaves us exactly as uncertain as before.
    if (assessment?.state === "not-submitted") {
      return {
        action: assessment.requiresCleanup ? "retry-after-cleanup" : "retry",
        allowsResend: true,
        reason: "The wallet has no record of this transfer being sent.",
      };
    }
    return {
      action: "inspect",
      allowsResend: false,
      reason: "It is not established whether this transfer was sent.",
    };
  }

  // retryability === "safe": raised before anything could be written or sent.
  // "unsupported" is safe but pointless to retry unchanged, so it edits input.
  if (
    classification.category === "invalid-recipient" ||
    classification.category === "invalid-amount" ||
    classification.category === "unsupported"
  ) {
    return {
      action: "edit-input",
      allowsResend: false,
      reason: "The same details will fail again.",
    };
  }

  return {
    action: assessment?.requiresCleanup ? "retry-after-cleanup" : "retry",
    allowsResend: true,
    reason: "The failure happened before anything was sent.",
  };
}
