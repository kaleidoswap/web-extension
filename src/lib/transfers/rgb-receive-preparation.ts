interface ReceiveUnspent {
  utxo?: { colorable?: boolean };
  rgb_allocations?: unknown[];
  pending_blinded?: number;
}

export function isFreeRgbReceiveSlot(unspent: ReceiveUnspent): boolean {
  return (
    Boolean(unspent.utxo?.colorable) &&
    (unspent.rgb_allocations?.length ?? 0) === 0 &&
    (unspent.pending_blinded ?? 0) === 0
  );
}

/** Creation can return before the wallet exposes the new receiving output. */
export async function waitForRgbReceiveSlot(
  list: () => Promise<{ unspents?: ReceiveUnspent[] }>,
  wait: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 2000)),
): Promise<number> {
  for (let attempt = 0; attempt < 15; attempt++) {
    const result = await list();
    const count = (result.unspents ?? []).filter(isFreeRgbReceiveSlot).length;
    if (count) return count;
    if (attempt < 14) await wait();
  }
  throw new Error(
    "The receiving slot is not ready yet. Retry without creating another transaction.",
  );
}
