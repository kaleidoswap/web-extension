import { toCloneSafe } from "@/lib/runtime/integer-wire";
import { isRgbReceiveKind, isRgbWaitingCounterparty } from "@/lib/transfers/rgb-transfer-phase";

/**
 * Normalize raw rgb-lib (WASM) transfers → the snake_case `NodeTransfer` shape
 * the UI renders, preserving the RGB transfer status
 * (WaitingCounterparty / WaitingConfirmations / Settled / Failed) and kind
 * (Issuance / ReceiveBlind / ReceiveWitness / Send). rgb-lib-wasm serializes
 * camelCase; read both casings defensively.
 */
export function mapRgbLibTransfers(raw: unknown): Record<string, unknown>[] {
  const list = Array.isArray(raw) ? raw : ((raw as { transfers?: unknown[] })?.transfers ?? []);
  return (list as Record<string, unknown>[]).map((t) =>
    toCloneSafe({
      idx: t.idx,
      batch_transfer_idx: t.batchTransferIdx ?? t.batch_transfer_idx,
      created_at: t.createdAt ?? t.created_at,
      updated_at: t.updatedAt ?? t.updated_at,
      status: t.status,
      kind: t.kind,
      txid: t.txid,
      recipient_id: t.recipientId ?? t.recipient_id,
      requested_assignment: t.requestedAssignment ?? t.requested_assignment ?? null,
      assignments: t.assignments,
      expiration: t.expiration ?? null,
    }),
  );
}

/**
 * Flag the receives waiting on a BFA mint lock: rgb-lib keeps them in
 * WaitingCounterparty, the same as a receive with no payment yet, and only its
 * received-mint record tells them apart. A failed lookup leaves a row as is.
 */
export async function flagReceivedMintLocks(
  transfers: Record<string, unknown>[],
  getReceivedMint: (recipientId: string) => Promise<unknown>,
): Promise<Record<string, unknown>[]> {
  return Promise.all(
    transfers.map(async (t) => {
      const recipientId = t.recipient_id;
      if (
        typeof recipientId !== "string" ||
        !isRgbReceiveKind(t.kind) ||
        !isRgbWaitingCounterparty(t.status)
      ) {
        return t;
      }
      try {
        return (await getReceivedMint(recipientId)) ? { ...t, mint_lock_pending: true } : t;
      } catch {
        return t;
      }
    }),
  );
}
