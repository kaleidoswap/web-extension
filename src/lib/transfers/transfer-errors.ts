/**
 * Classification of transfer failures at the wallet-engine → extension boundary.
 *
 * The only question that matters after a failed transfer is whether the
 * transaction reached the network, because that decides whether offering Retry
 * is a convenience or a second payment. Nothing downstream protects us: neither
 * rgb-lib's `send` nor the RLN `/sendrgb` request takes an idempotency key, so
 * duplicate protection is caller-side or it does not exist.
 *
 * WHERE THE BROADCAST ACTUALLY HAPPENS (rgb-lib, and this wallet sends with
 * `donation = false` — see Withdraw.tsx):
 *
 *   sendBegin   builds the PSBT under dry_run, persisting nothing
 *   signPsbt    local
 *   sendEnd     writes the signed PSBT, POSTs consignments to the proxy, then
 *               — because donation is false — only records the transfer as
 *               WaitingCounterparty. It does NOT broadcast. `send_end_impl`
 *               calls `finalize_transfer_end` (which broadcasts) exclusively on
 *               the `donation == true` branch.
 *   refresh     once every recipient has ACKed, `wait_ack` reloads the signed
 *               PSBT and calls `broadcast_and_update_rgb`. THIS is the broadcast.
 *
 * So for this wallet the dangerous window is not the send at all — it is the
 * refresh that follows it. An error raised while building or submitting cannot
 * have broadcast anything; an error raised once a transfer is sitting at
 * WaitingCounterparty with acknowledgements in may have.
 *
 * Note that `@utexo/rgb-lib-wasm`'s own type declaration describes `sendEnd` as
 * "broadcast a signed PSBT", and the wallet-engine adapter comments that the
 * spend is broadcast once it returns. Both are wrong on the donation=false path
 * we actually ship. Do not re-derive this from those comments.
 */

import { getErrorMessage } from "@/lib/error";

/** What the extension is allowed to offer the user after a failure. */
export type Retryability =
  /** Proven not broadcast. Re-sending cannot duplicate a payment. */
  | "safe"
  /** Proven, or strongly indicated, to have reached the broadcast stage. */
  | "unsafe"
  /** Not established either way — treat as possibly-sent until asked. */
  | "unknown";

export type TransferErrorCategory =
  | "insufficient-allocations"
  | "insufficient-assignments"
  | "insufficient-balance"
  | "invalid-recipient"
  | "invoice-already-paid"
  | "invoice-expired"
  | "invalid-amount"
  | "connection"
  | "broadcast-failed"
  | "unsupported"
  | "unknown";

export interface TransferErrorClassification {
  category: TransferErrorCategory;
  retryability: Retryability;
  /**
   * True when the user can resolve this themselves and try again — a missing
   * colorable UTXO, an unreachable node. Distinct from `retryability`, which is
   * only about double-spend safety.
   */
  userActionable: boolean;
  /** The raw engine text, for diagnostics and copy-details. Never rendered as-is. */
  rawMessage: string;
}

/**
 * Matchers for failures raised strictly before anything is written or posted.
 *
 * Each of these is raised inside rgb-lib's begin phase — allocation slot
 * selection, input selection, or PSBT construction — which runs under
 * `dry_run = true` and therefore persists no transfer row and consumes no
 * allocation. The RLN node surfaces the first of them under its own wording
 * ("No uncolored UTXOs are available"), which is the same underlying
 * InsufficientAllocationSlots mapped through `APIError::NoAvailableUtxos`.
 *
 * Adding a matcher here asserts "this cannot have broadcast". Do not add one
 * without confirming where it is raised relative to `broadcast_and_update_rgb`.
 */
const PRE_BROADCAST: ReadonlyArray<{
  readonly hints: readonly string[];
  readonly category: TransferErrorCategory;
}> = [
  {
    hints: [
      "Insufficient allocations",
      "InsufficientAllocationSlots",
      "No uncolored UTXOs are available",
      "call createutxos",
    ],
    category: "insufficient-allocations",
  },
  {
    hints: ["Insufficient total assignments", "Not enough assets"],
    category: "insufficient-assignments",
  },
  {
    hints: [
      "Insufficient funds",
      "Insufficient bitcoin funds",
      "InsufficientBitcoinAmount",
      "Output below the dust limit",
    ],
    category: "insufficient-balance",
  },
  {
    hints: [
      "neither a blinded UTXO or a script",
      "different network than the wallet",
      "Invalid TXID",
      "InvalidRecipient",
      "Recipient ID duplicated",
    ],
    category: "invalid-recipient",
  },
  {
    // rgb-lib refuses a recipient id this wallet (or, via the proxy, another
    // payer) already sent to, before this attempt records anything.
    hints: ["Recipient ID already used", "RecipientIDAlreadyUsed"],
    category: "invoice-already-paid",
  },
  {
    // The engine checks the invoice expiry before it begins the send.
    hints: ["expires too soon to pay"],
    category: "invoice-expired",
  },
  {
    hints: ["Amount 0 is invalid", "Invalid assignment", "requires a positive amount"],
    category: "invalid-amount",
  },
  {
    hints: ["not supported", "NOT_SUPPORTED", "UNSUPPORTED_OVER_NWC", "Transport type is not"],
    category: "unsupported",
  },
];

/**
 * Failures that prove the broadcast stage was reached.
 *
 * "Failed broadcast" is rgb-lib's own error from `broadcast_tx`, raised after
 * `indexer.broadcast(&tx)` returned an error — and rgb-lib only surfaces it
 * once it has re-checked the chain and found no confirmations. The transaction
 * may still be in a mempool somewhere, so this is emphatically not a licence to
 * re-send.
 */
const POST_BROADCAST_HINTS: readonly string[] = ["Failed broadcast", "FailedBroadcast"];

/**
 * Connection failures are their own case: they say nothing about how far the
 * request got. A node that stops answering mid-send may have done everything
 * asked of it. Categorised for messaging, but never marked safe.
 */
const CONNECTION_HINTS: readonly string[] = [
  "Wallet is offline",
  "NOT_CONNECTED",
  "CONNECTION_ERROR",
  "Error building a rest client",
  "network error",
  "Failed to fetch",
  "timed out",
  "timeout",
];

function includesAny(haystack: string, needles: readonly string[]): boolean {
  return needles.some((n) => haystack.toLowerCase().includes(n.toLowerCase()));
}

/**
 * Classify a transfer failure.
 *
 * The default is deliberately `unknown` rather than `safe`. An unrecognised
 * error is one we have not traced to a point in the send sequence, and the cost
 * of guessing "safe" wrongly is a duplicate payment, while the cost of guessing
 * "unknown" wrongly is one extra status check.
 */
export function classifyTransferError(err: unknown): TransferErrorClassification {
  const rawMessage = getErrorMessage(err, "Transfer failed");

  if (includesAny(rawMessage, POST_BROADCAST_HINTS)) {
    return {
      category: "broadcast-failed",
      retryability: "unsafe",
      userActionable: false,
      rawMessage,
    };
  }

  for (const { hints, category } of PRE_BROADCAST) {
    if (includesAny(rawMessage, hints)) {
      return {
        category,
        retryability: "safe",
        // Only the two allocation/assignment cases are things the user can act
        // on directly; the rest are safe to re-send but need the input changed.
        userActionable:
          category === "insufficient-allocations" || category === "insufficient-assignments",
        rawMessage,
      };
    }
  }

  if (includesAny(rawMessage, CONNECTION_HINTS)) {
    return {
      category: "connection",
      retryability: "unknown",
      userActionable: true,
      rawMessage,
    };
  }

  return {
    category: "unknown",
    retryability: "unknown",
    userActionable: false,
    rawMessage,
  };
}

/**
 * Refusals of the invoice itself, raised before the attempt writes anything.
 * The wallet's other transfers say nothing about such an attempt.
 */
export function isInvoiceRefusal(category: string): boolean {
  return category === "invoice-already-paid" || category === "invoice-expired";
}

/**
 * Whether a re-send may be offered without first checking transfer status.
 *
 * The single gate every retry path must pass. `unknown` returns false: the
 * caller must resolve it with a status check rather than assume.
 */
export function canRetryWithoutCheck(classification: TransferErrorClassification): boolean {
  return classification.retryability === "safe";
}
