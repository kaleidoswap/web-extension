/**
 * Sats an Arkade Intents send has locked in its swap contract.
 *
 * The SDK tracks a funded lockup as a wallet contract VTXO, so the engine's
 * balance summary counts it as spendable until the solver claims it. A lockup
 * is matched against the VTXOs the balance was summed from (funding txid and
 * amount), so one that was claimed or refunded — no longer in that set — is
 * never subtracted twice.
 */

export interface IntentsLockup {
  fundingTxid: string;
  amountSats: number;
}

export interface IntentsLockedSats {
  /** Locked sats the engine counts as spendable (settled or preconfirmed). */
  spendable: number;
  /** All locked sats the engine counts in its total, swept ones included. */
  all: number;
}

interface VtxoLike {
  txid?: unknown;
  value?: unknown;
  state?: unknown;
  assets?: unknown;
}

export const NO_INTENTS_LOCK: IntentsLockedSats = { spendable: 0, all: 0 };

export function intentsLockedSats(
  vtxos: readonly VtxoLike[],
  lockups: readonly IntentsLockup[],
): IntentsLockedSats {
  const used = new Set<number>();
  const locked = { spendable: 0, all: 0 };
  for (const lockup of lockups) {
    const index = vtxos.findIndex(
      (vtxo, i) =>
        !used.has(i) &&
        vtxo.txid === lockup.fundingTxid &&
        Number(vtxo.value) === lockup.amountSats &&
        !(Array.isArray(vtxo.assets) && vtxo.assets.length > 0),
    );
    if (index < 0) continue;
    used.add(index);
    locked.all += lockup.amountSats;
    if (vtxos[index].state !== "swept") locked.spendable += lockup.amountSats;
  }
  return locked;
}

export interface BtcBalance {
  confirmed: number;
  unconfirmed: number;
  total: number;
}

export function excludeIntentsLock(
  balance: BtcBalance,
  locked: IntentsLockedSats,
): BtcBalance & { locked: number } {
  const confirmed = Math.max(0, balance.confirmed - locked.spendable);
  const total = Math.max(confirmed, balance.total - locked.all);
  return { confirmed, unconfirmed: Math.max(0, total - confirmed), total, locked: locked.all };
}
