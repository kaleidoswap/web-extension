import type { RgbUnspent } from "@/lib/runtime/background-api-protocol";
import { getAssignmentAmount } from "@/protocols/rgb/assignment";

export interface AssetCoin {
  outpoint: string;
  sats: number;
  amount: number;
  settled: boolean;
  otherAssets: number;
}

export interface RgbUtxoSummary {
  coins: AssetCoin[];
  /** Colorable UTXOs with no allocation: where new RGB receives can land. */
  freeSlots: number;
  /** Ordinary bitcoin UTXOs that carry no RGB state. */
  plainCoins: number;
  plainSats: number;
}

export function summarizeRgbUtxos(unspents: RgbUnspent[], assetId: string): RgbUtxoSummary {
  const summary: RgbUtxoSummary = { coins: [], freeSlots: 0, plainCoins: 0, plainSats: 0 };
  for (const unspent of unspents) {
    const sats = unspent.utxo?.btc_amount ?? 0;
    if (!unspent.utxo?.colorable) {
      summary.plainCoins += 1;
      summary.plainSats += sats;
      continue;
    }
    const allocations = unspent.rgb_allocations ?? [];
    const mine = allocations.filter((allocation) => allocation.asset_id === assetId);
    if (mine.length > 0) {
      summary.coins.push({
        outpoint: unspent.utxo.outpoint,
        sats,
        amount: mine.reduce(
          (sum, allocation) => sum + getAssignmentAmount(allocation.assignment),
          0,
        ),
        settled: mine.every((allocation) => allocation.settled),
        otherAssets: new Set(
          allocations
            .map((allocation) => allocation.asset_id)
            .filter((id): id is string => Boolean(id) && id !== assetId),
        ).size,
      });
    } else if (allocations.length === 0 && !(unspent.pending_blinded ?? 0)) {
      summary.freeSlots += 1;
    }
  }
  summary.coins.sort((a, b) => Number(a.settled) - Number(b.settled) || b.amount - a.amount);
  return summary;
}
