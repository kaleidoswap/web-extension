/**
 * Which screen an Arkade Intents swap record should open on.
 *
 * Pure so the Activity detail and its tests agree on one mapping from the
 * venue's phase (+ the `stuck` classification) to what the user sees:
 * a status timeline while it runs, the refund CTA once refundable, a
 * readable error when the manager gave up, and a plain "refunded" receipt.
 */

import type { ArkadeIntentsSwapView } from "@/lib/runtime/background-api-protocol";
import type { IntentsSwapPhase } from "@/components/intents/IntentsSwapStatus";
import { mapRefundError, type RefundErrorCopy } from "@/lib/intents/refund-error-mapping";

export type IntentsSwapScreen =
  | { kind: "status"; phase: IntentsSwapPhase }
  | { kind: "refund_ready" }
  | { kind: "refunded" }
  | { kind: "cancelled" }
  | { kind: "error"; copy: RefundErrorCopy };

export function deriveIntentsSwapScreen(swap: ArkadeIntentsSwapView): IntentsSwapScreen {
  switch (swap.phase) {
    case "settled":
      return { kind: "status", phase: "paid" };
    case "refunded":
      return { kind: "refunded" };
    case "cancelled":
      return { kind: "cancelled" };
    case "needs_recovery":
      return {
        kind: "error",
        copy: mapRefundError({ phase: swap.phase, reason: swap.failureReason }),
      };
    default:
      break;
  }
  if (swap.stuck === "refund") return { kind: "refund_ready" };
  if (swap.phase === "failed") {
    // A failed send still waiting for its window is a countdown, not an
    // error: the money is in the lockup and the refund will open.
    if (swap.stuck === "wait") return { kind: "status", phase: "waiting_solver" };
    return {
      kind: "error",
      copy: mapRefundError({ phase: swap.phase, reason: swap.failureReason }),
    };
  }
  if (swap.phase === "prepared") return { kind: "status", phase: "quoted" };
  return { kind: "status", phase: "waiting_solver" };
}

/**
 * Whether an open detail screen should drive reconcile passes itself. The
 * background alarm only ticks every few minutes, so a send the solver already
 * paid would otherwise sit on "Waiting for solver" until the next tick.
 */
export function intentsSwapNeedsLiveReconcile(swap: ArkadeIntentsSwapView | null): boolean {
  if (!swap) return true;
  return swap.phase === "prepared" || swap.phase === "funded" || swap.phase === "failed";
}

/** Swaps the user should be told about outside the swap itself. */
export function intentsSwapsNeedingAttention(
  swaps: ArkadeIntentsSwapView[],
): ArkadeIntentsSwapView[] {
  return swaps.filter(
    (swap) =>
      swap.stuck !== undefined ||
      // Funded and still running: money is out, the user wants to see it.
      (swap.direction === "send" && (swap.phase === "funded" || swap.phase === "failed")),
  );
}
