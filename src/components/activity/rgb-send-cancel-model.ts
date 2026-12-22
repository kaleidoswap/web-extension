import type { ActivityItem } from "./types";

/** An outgoing RGB transfer whose recipient has not accepted it yet. */
export function isCancellableRgbSend(item: ActivityItem): boolean {
  return (
    item.source === "transfer" &&
    item.layer === "RGB-L1" &&
    item.kind === "Send" &&
    item.phase === "awaitingRecipient" &&
    typeof item.batchTransferIdx === "number"
  );
}
