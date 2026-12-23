export const DEFAULT_MAX_ALLOCATIONS_PER_UTXO = 5;

export interface ReceiveUnspent {
  utxo?: { colorable?: boolean };
  rgb_allocations?: unknown[];
  pending_blinded?: number;
}

/** Number of allocation slots currently occupied (settled/unsettled allocations + open blinded requests). */
export function rgbUtxoUsedSlots(unspent: ReceiveUnspent): number {
  return (unspent.rgb_allocations?.length ?? 0) + (unspent.pending_blinded ?? 0);
}

/** Remaining receive/allocation slots on a colorable UTXO (rgb-lib defaults to 5 per UTXO). */
export function rgbUtxoFreeSlots(
  unspent: ReceiveUnspent,
  maxAllocationsPerUtxo = DEFAULT_MAX_ALLOCATIONS_PER_UTXO,
): number {
  if (!unspent.utxo?.colorable) return 0;
  return Math.max(0, maxAllocationsPerUtxo - rgbUtxoUsedSlots(unspent));
}

export function isFreeRgbReceiveSlot(
  unspent: ReceiveUnspent,
  maxAllocationsPerUtxo = DEFAULT_MAX_ALLOCATIONS_PER_UTXO,
): boolean {
  return rgbUtxoFreeSlots(unspent, maxAllocationsPerUtxo) > 0;
}

/** Creation can return before the wallet exposes the new receiving output. */
export async function waitForRgbReceiveSlot(
  list: () => Promise<{ unspents?: ReceiveUnspent[] }>,
  wait: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 2000)),
): Promise<number> {
  for (let attempt = 0; attempt < 15; attempt++) {
    const result = await list();
    const count = (result.unspents ?? []).reduce((sum, u) => sum + rgbUtxoFreeSlots(u), 0);
    if (count > 0) return count;
    if (attempt < 14) await wait();
  }
  throw new Error(
    "The receiving slot is not ready yet. Retry without creating another transaction.",
  );
}
