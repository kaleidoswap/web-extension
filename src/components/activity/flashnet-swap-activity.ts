import type { ActivityItem } from "./types";

/** Drop the plain Spark send/receive rows an Orchestra order's legs also produced. */
export function removeFlashnetCoveredLegs(
  items: ActivityItem[],
  coveredTransferIds: Set<string>,
): void {
  if (coveredTransferIds.size === 0) return;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if ((item.type === "send" || item.type === "receive") && coveredTransferIds.has(item.txid)) {
      items.splice(i, 1);
    }
  }
}
