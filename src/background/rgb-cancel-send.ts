import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { normalizeRgbTransfer, rgbTransfersFrom } from "./rgb-dapp-events";

const MAX_CANCELLED_SENDS = 200;

/** Remember a send the user cancelled: rgb-lib marks it Failed with no reason. */
async function recordCancelledSend(recipientId: string | null): Promise<void> {
  if (!recipientId) return;
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_CANCELLED_SENDS);
    const list = stored[STORAGE_KEYS.RGB_L1_CANCELLED_SENDS];
    const ids = Array.isArray(list) ? list.filter((id) => typeof id === "string") : [];
    if (ids.includes(recipientId)) return;
    await chrome.storage.local.set({
      [STORAGE_KEYS.RGB_L1_CANCELLED_SENDS]: [...ids, recipientId].slice(-MAX_CANCELLED_SENDS),
    });
  } catch {
    // Only the explanation is lost: the send still shows as failed.
  }
}

/** Recipient ids of the sends this wallet's user cancelled. */
export async function readCancelledRgbSends(): Promise<Set<string>> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_CANCELLED_SENDS);
    const list = stored[STORAGE_KEYS.RGB_L1_CANCELLED_SENDS];
    return new Set(Array.isArray(list) ? list.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** What happened to a pending RGB send the user asked to cancel. */
export type CancelRgbSendResult =
  /** Discarded: nothing was broadcast and the assets are spendable again. */
  | { outcome: "cancelled" }
  /** The recipient accepted it in the meantime and it went out: it cannot be undone. */
  | { outcome: "accepted" }
  /** Not a send of this wallet still waiting for its recipient. */
  | { outcome: "not-cancellable"; status: string | null };

interface CancellableRgbAdapter {
  listTransfers(options?: { asset_id?: string }): Promise<unknown>;
  failRgbTransfers?(params: {
    batchTransferIdx?: number | null;
    noAssetOnly?: boolean;
  }): Promise<unknown>;
}

function batchIdx(raw: unknown): number | null {
  const t = (raw ?? {}) as Record<string, unknown>;
  const idx = t.batchTransferIdx ?? t.batch_transfer_idx;
  return typeof idx === "number" && Number.isSafeInteger(idx) ? idx : null;
}

async function sendOf(adapter: CancellableRgbAdapter, batchTransferIdx: number) {
  const raw = rgbTransfersFrom(await adapter.listTransfers()).find(
    (t) => batchIdx(t) === batchTransferIdx && normalizeRgbTransfer(t, null).kind === "Send",
  );
  return raw ? normalizeRgbTransfer(raw, null) : null;
}

/**
 * Cancel an outgoing RGB transfer that is still waiting for its recipient:
 * the consignment was posted but nothing was broadcast. rgb-lib refreshes the
 * transfer first and only fails it if it is still waiting, so a recipient who
 * accepted at the last moment wins and the send goes ahead. The outcome is read
 * back from the wallet rather than inferred from the call.
 */
export async function cancelPendingRgbSend(
  adapter: CancellableRgbAdapter,
  batchTransferIdx: number,
): Promise<CancelRgbSendResult> {
  if (typeof adapter.failRgbTransfers !== "function") {
    throw new Error("Cancelling a transfer is not supported by the connected RGB wallet");
  }
  const before = await sendOf(adapter, batchTransferIdx);
  if (!before || before.status !== "WaitingCounterparty") {
    return { outcome: "not-cancellable", status: before?.status ?? null };
  }
  await adapter.failRgbTransfers({ batchTransferIdx, noAssetOnly: false });
  const after = await sendOf(adapter, batchTransferIdx);
  if (after?.status === "Failed") {
    await recordCancelledSend(before.recipientId);
    return { outcome: "cancelled" };
  }
  if (after && after.status !== "WaitingCounterparty") return { outcome: "accepted" };
  return { outcome: "not-cancellable", status: after?.status ?? null };
}
