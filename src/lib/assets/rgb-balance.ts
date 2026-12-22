import { getTransferAmount } from "@/protocols/rgb/assignment";
import { normalizeTransferSummaryStatus } from "@/lib/transfers/status";

/**
 * Split an RGB asset balance into what can be spent now and what is still
 * arriving. `spendable` can already count incoming transfers whose `future -
 * settled` reads 0, so pending receives from the transfer list are subtracted.
 */

export interface RgbBalanceLike {
  available?: number | null;
  future?: number | null;
  locked?: number | null;
  offchain_outbound?: number | null;
  pending?: number | null;
  settled?: number | null;
  spendable?: number | null;
  total?: number | null;
}

export interface RgbBalanceBreakdown {
  onchain: number;
  incoming: number;
  offchain: number;
  total: number;
}

export function getRgbBalanceBreakdown(
  balance: RgbBalanceLike,
  pendingIncomingAmount: number = 0,
): RgbBalanceBreakdown {
  const rawOnchain = Number(
    balance.spendable ?? balance.available ?? balance.settled ?? balance.total ?? 0,
  );
  const future = Number(balance.future ?? balance.pending ?? rawOnchain);
  const offchain = Number(balance.offchain_outbound ?? balance.locked ?? 0);
  const balanceIncoming = Math.max(0, future - rawOnchain);
  const pendingIncoming = Math.max(0, pendingIncomingAmount);
  const incoming = Math.max(balanceIncoming, pendingIncoming);
  const onchain = Math.max(0, rawOnchain - Math.max(0, pendingIncoming - balanceIncoming));

  return {
    onchain,
    incoming,
    offchain,
    total: onchain + incoming + offchain,
  };
}

/** Amount of receives and issuances that have not settled yet. */
export function pendingIncomingAmount(transfers: Record<string, unknown>[]): number {
  let total = 0;
  for (const t of transfers) {
    const kind = String(t.kind ?? "");
    const incoming = kind === "ReceiveBlind" || kind === "ReceiveWitness" || kind === "Issuance";
    if (!incoming) continue;
    if (normalizeTransferSummaryStatus(t.status as string | undefined) !== "pending") continue;
    total += getTransferAmount(t as Parameters<typeof getTransferAmount>[0]);
  }
  return total;
}

/** L1 allocations are not Lightning channel liquidity. Keep these buckets separate. */
export function getRgbL1BalanceBreakdown(balance: RgbBalanceLike, pendingIncoming = 0) {
  const value = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.max(0, n) : 0);
  const total = value(balance.future ?? balance.total ?? balance.settled ?? balance.available);
  const incoming = Math.min(
    total,
    Math.max(
      value(pendingIncoming),
      balance.future != null && balance.settled != null
        ? value(balance.future - balance.settled)
        : value(balance.pending),
    ),
  );
  const onchain = Math.min(
    total - incoming,
    value(balance.spendable ?? balance.available ?? balance.settled),
  );
  return {
    onchain,
    incoming,
    reserved: Math.max(0, total - onchain - incoming),
    offchain: 0,
    total,
  };
}
