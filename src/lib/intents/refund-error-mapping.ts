/**
 * Map raw Intents refund / phase errors to readable copy.
 *
 * The previous surface showed the raw phase (`funded`) as the error. Users
 * need the cause and what to do next, not the state machine label.
 */

export type RefundErrorCause =
  "still_funded" | "not_yet" | "needs_recovery" | "pending" | "settled" | "unknown";

export interface RefundErrorCopy {
  cause: RefundErrorCause;
  /** Headline — e.g. "Unable to refund now". */
  headline: string;
  /** Cause line explaining the phase without jargon. */
  causeDetail: string;
  /** What the user should do. */
  whatToDo: string;
  /** Funds still in lockup. */
  fundsSafe: boolean;
}

const STILL_FUNDED: RefundErrorCopy = {
  cause: "still_funded",
  headline: "Unable to refund now",
  causeDetail: 'The swap is still in the "funded" state',
  whatToDo:
    "The VTXO is funded but the on-chain refund window is not yet available on the Arkade server. Wait a few minutes and try again, or copy details and contact support if this persists for more than an hour.",
  fundsSafe: true,
};

const NOT_YET: RefundErrorCopy = {
  cause: "not_yet",
  headline: "Refund not possible yet",
  causeDetail: "The refund window has not opened",
  whatToDo: "Wait until the refund countdown reaches zero, then try again.",
  fundsSafe: true,
};

const NEEDS_RECOVERY: RefundErrorCopy = {
  cause: "needs_recovery",
  headline: "Recovery required first",
  causeDetail: "The lockup's batch was swept",
  whatToDo: "Recover VTXOs first, then push the refund once recovery confirms.",
  fundsSafe: true,
};

const PENDING: RefundErrorCopy = {
  cause: "pending",
  headline: "Refund not confirmed yet",
  causeDetail: "The refund was submitted but is not confirmed",
  whatToDo: "The wallet keeps retrying every few minutes while it is unlocked.",
  fundsSafe: true,
};

const SETTLED: RefundErrorCopy = {
  cause: "settled",
  headline: "Nothing to refund",
  causeDetail: "The solver already settled this swap",
  whatToDo: "No refund is needed — the Lightning payment completed.",
  fundsSafe: true,
};

const UNKNOWN: RefundErrorCopy = {
  cause: "unknown",
  headline: "Refund failed",
  causeDetail: "The refund could not be completed",
  whatToDo: "Try again in a few minutes. Copy details if the problem persists.",
  fundsSafe: true,
};

/**
 * Map a refund failure (raw phase, outcome kind, or thrown error) to copy.
 */
export function mapRefundError(input: {
  phase?: string;
  outcomeKind?: string;
  reason?: string;
  message?: string;
}): RefundErrorCopy {
  const phase = (input.phase ?? "").toLowerCase();
  const kind = (input.outcomeKind ?? "").toLowerCase();
  const blob = `${phase} ${kind} ${input.reason ?? ""} ${input.message ?? ""}`.toLowerCase();

  if (kind === "settled" || /settled/.test(blob)) return SETTLED;
  if (kind === "recover" || /needs_recovery|recover/.test(blob)) return NEEDS_RECOVERY;
  if (kind === "not_yet" || /not.?yet|locktime|window/.test(blob)) return NOT_YET;
  if (kind === "pending" || /pending|unconfirmed/.test(blob)) return PENDING;
  // Raw phase "funded" was previously shown as the entire error — map it.
  if (phase === "funded" || /still.?funded|\bfunded\b/.test(blob)) return STILL_FUNDED;
  return UNKNOWN;
}

export const REFUND_ERROR_STRINGS: readonly string[] = [
  ...new Set([
    STILL_FUNDED.headline,
    STILL_FUNDED.causeDetail,
    STILL_FUNDED.whatToDo,
    NOT_YET.headline,
    NOT_YET.causeDetail,
    NOT_YET.whatToDo,
    NEEDS_RECOVERY.headline,
    NEEDS_RECOVERY.causeDetail,
    NEEDS_RECOVERY.whatToDo,
    PENDING.headline,
    PENDING.causeDetail,
    PENDING.whatToDo,
    SETTLED.headline,
    SETTLED.causeDetail,
    SETTLED.whatToDo,
    UNKNOWN.headline,
    UNKNOWN.causeDetail,
    UNKNOWN.whatToDo,
    "Funds are safe — sats remain in the lockup",
  ]),
];
