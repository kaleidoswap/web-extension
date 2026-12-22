/**
 * Where a Lightning → Arkade Intents receive stands, from the quote and the
 * venue's record. Pure so the invoice screen and its tests agree.
 *
 * prepared  → the hold invoice is out, the watcher is not armed yet
 * funded    → armed. The manager's own state says whether the payer paid:
 *             "pending" = not yet; "claimable"/"claimed" = the solver locked
 *             the sats for us and the claim is due / in flight
 * settled   → claimed, the sats are on Arkade
 * anything terminal and not settled → the swap did not happen
 */

import type { ArkadeIntentsSwapView } from "@/lib/runtime/background-api-protocol";

export type IntentsReceiveStage =
  | { kind: "awaiting_payment" }
  | { kind: "claiming" }
  | { kind: "completed"; txid?: string }
  | { kind: "expired" }
  | { kind: "failed"; reason?: string };

export function deriveIntentsReceiveStage(
  swap: ArkadeIntentsSwapView | undefined,
  invoiceExpiresAt: number,
  nowSeconds: number = Date.now() / 1000,
): IntentsReceiveStage {
  switch (swap?.phase) {
    case "settled":
      return { kind: "completed", txid: swap.resolvedTxid };
    case "funded":
      if (swap.managerState === "claimable" || swap.managerState === "claimed") {
        return { kind: "claiming" };
      }
      return nowSeconds >= invoiceExpiresAt ? { kind: "expired" } : { kind: "awaiting_payment" };
    case "failed":
    case "cancelled":
    case "refunded":
    case "needs_recovery":
      // An unpaid invoice that ran out is "expired", not a failure.
      if (swap.phase === "cancelled" && nowSeconds >= invoiceExpiresAt) return { kind: "expired" };
      return { kind: "failed", reason: swap.failureReason ?? swap.phase };
    default:
      return nowSeconds >= invoiceExpiresAt ? { kind: "expired" } : { kind: "awaiting_payment" };
  }
}
