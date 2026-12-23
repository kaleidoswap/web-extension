import type { RgbUnspent } from "@/lib/runtime/background-api-protocol";
import { countVanillaInputs, estimateCreateUtxosFeeSats } from "@/components/rgb/create-utxos-fee";
import { getAssignmentAmount } from "@/protocols/rgb/assignment";

const TX_OVERHEAD_VB = 10.5;
const OP_RETURN_OUTPUT_VB = 43;
const P2TR_INPUT_VB = 57.5;
const P2TR_OUTPUT_VB = 43;
const MIN_COLORABLE_UTXO_SAT = 1000;
const RECOMMENDED_LARGE_UTXO_FLOOR_SAT = 3000;

export interface RgbSendCapacitySummary {
  /** Sum of sats across colorable UTXOs available to this send (asset inputs + free colorable UTXOs). */
  colorableSats: number;
  /** Number of colorable inputs that would be spent if all available colorable UTXOs are included. */
  colorableInputCount: number;
  /** Number of free colorable UTXOs (no allocations, no pending blinded). */
  freeColorableCount: number;
  /** Total settled amount of `assetId` across colorable UTXOs. */
  settledAssetAmount: number;
  /** True when the send spends the entire settled balance of `assetId` (no RGB change output needed). */
  isFullBalanceSend: boolean;
}

export type RgbSendShortfallRemedy =
  | {
      kind: "lower-fee-rate";
      currentFeeRate: number;
      suggestedFeeRate: number;
      suggestedFeeSat: number;
      colorableSats: number;
      estimatedRequiredSats: number;
      shortfallSats: number;
    }
  | {
      kind: "create-larger-utxo";
      currentFeeRate: number;
      recommendedUtxoSize: number;
      colorableSats: number;
      estimatedRequiredSats: number;
      shortfallSats: number;
    }
  | {
      kind: "deposit-btc";
      currentFeeRate: number;
      neededBtcSats: number;
      colorableSats: number;
      estimatedRequiredSats: number;
      shortfallSats: number;
    }
  | {
      kind: "needs-slot";
      currentFeeRate: number;
      colorableSats: number;
      estimatedRequiredSats: number;
    };

/**
 * Estimate the BTC sats required for an RGB-L1 send at `feeRate` sat/vB.
 *
 * Mirrors rgb-lib's PSBT structure: tx overhead + OP_RETURN + P2TR inputs +
 * optional witness output (with `witnessAmountSat`) + optional RGB change output
 * (with dust/1000 sats) when not sending the full asset balance.
 */
export function estimateRgbSendRequiredSats(params: {
  inputCount: number;
  feeRate: number;
  witnessAmountSat?: number;
  isFullBalanceSend?: boolean;
}): number {
  const inputs = Math.max(1, params.inputCount);
  const feeRate = Math.max(1, params.feeRate);
  const witnessSat = Math.max(0, params.witnessAmountSat ?? 0);
  const hasWitnessOutput = witnessSat > 0;
  const hasRgbChange = !params.isFullBalanceSend;

  const vbytes =
    TX_OVERHEAD_VB +
    OP_RETURN_OUTPUT_VB +
    P2TR_INPUT_VB * inputs +
    (hasWitnessOutput ? P2TR_OUTPUT_VB : 0) +
    (hasRgbChange ? P2TR_OUTPUT_VB : 0);

  const feeSat = Math.ceil(vbytes * feeRate);
  const outputSats = witnessSat + (hasRgbChange ? MIN_COLORABLE_UTXO_SAT : 0);
  return feeSat + outputSats;
}

/**
 * Summarize the colorable UTXOs that rgb-lib can spend to fund a send of `assetId`.
 */
export function summarizeColorableSendCapacity(
  unspents: RgbUnspent[],
  assetId: string,
  requestedAmount: number,
): RgbSendCapacitySummary {
  let colorableSats = 0;
  let colorableInputCount = 0;
  let freeColorableCount = 0;
  let settledAssetAmount = 0;

  for (const entry of unspents) {
    if (!entry.utxo?.colorable) continue;
    const allocations = entry.rgb_allocations ?? [];
    const pendingBlinded = entry.pending_blinded ?? 0;
    const isFree = allocations.length === 0 && pendingBlinded === 0;

    let holdsAsset = false;
    for (const allocation of allocations) {
      if (allocation.asset_id !== assetId) continue;
      holdsAsset = true;
      if (allocation.settled) {
        settledAssetAmount += getAssignmentAmount(allocation.assignment);
      }
    }

    if (isFree) {
      freeColorableCount += 1;
      colorableSats += entry.utxo.btc_amount ?? 0;
      colorableInputCount += 1;
    } else if (holdsAsset) {
      colorableSats += entry.utxo.btc_amount ?? 0;
      colorableInputCount += 1;
    }
  }

  const isFullBalanceSend =
    requestedAmount > 0 && settledAssetAmount > 0 && requestedAmount >= settledAssetAmount;

  return {
    colorableSats,
    colorableInputCount,
    freeColorableCount,
    settledAssetAmount,
    isFullBalanceSend,
  };
}

/**
 * Distinguish a fee shortfall (which rgb-lib masks as `InsufficientAllocationSlots`)
 * from a genuine lack of free colorable slots.
 */
export function isRgbSendFeeShortfall(params: {
  colorableSats: number;
  inputCount: number;
  feeRate: number;
  witnessAmountSat?: number;
  freeColorableCount: number;
  isFullBalanceSend: boolean;
}): { isFeeShortfall: boolean; estimatedRequiredSats: number; shortfallSats: number } {
  const estimatedRequiredSats = estimateRgbSendRequiredSats({
    inputCount: params.inputCount,
    feeRate: params.feeRate,
    witnessAmountSat: params.witnessAmountSat,
    isFullBalanceSend: params.isFullBalanceSend,
  });
  const shortfallSats = Math.max(0, estimatedRequiredSats - params.colorableSats);
  // Fee shortfall if:
  // 1) available colorable sats do not cover the estimated fee + outputs, OR
  // 2) the send does not even need a change slot (full balance) yet failed with InsufficientAllocationSlots, OR
  // 3) free colorable slots already exist (so the failure cannot be a missing slot).
  const isFeeShortfall =
    shortfallSats > 0 || params.isFullBalanceSend || params.freeColorableCount > 0;
  return { isFeeShortfall, estimatedRequiredSats, shortfallSats };
}

/**
 * Descending candidate fee rates strictly below `currentFeeRate` down to 1 sat/vB.
 */
export function candidateLowerFeeRates(currentFeeRate: number): number[] {
  const current = Math.floor(currentFeeRate);
  if (current <= 1) return [];
  const raw = [
    Math.floor(current * 0.6),
    Math.floor(current * 0.35),
    Math.floor(current * 0.2),
    5,
    3,
    2,
    1,
  ];
  const unique = Array.from(new Set(raw.filter((r) => r >= 1 && r < current)));
  return unique.sort((a, b) => b - a);
}

/**
 * Determine the best actionable remedy when an RGB-L1 send dry run fails with
 * `InsufficientAllocationSlots` or `InsufficientBitcoins`.
 */
export async function resolveRgbSendShortfall(params: {
  unspents: RgbUnspent[];
  vanillaSpendableSats: number;
  assetId: string;
  requestedAmount: number;
  feeRate: number;
  witnessAmountSat?: number;
  /** Dry-run callback at a candidate lower fee rate; resolves to exact feeSat or throws. */
  dryRunAtFeeRate: (candidateRate: number) => Promise<{ feeSat: number }>;
  /** Optional abort check so cancelled reviews stop probing immediately. */
  isAborted?: () => boolean;
}): Promise<RgbSendShortfallRemedy> {
  const {
    unspents,
    vanillaSpendableSats,
    assetId,
    requestedAmount,
    feeRate,
    witnessAmountSat = 0,
    dryRunAtFeeRate,
    isAborted,
  } = params;

  const capacity = summarizeColorableSendCapacity(unspents, assetId, requestedAmount);
  const { isFeeShortfall, estimatedRequiredSats, shortfallSats } = isRgbSendFeeShortfall({
    colorableSats: capacity.colorableSats,
    inputCount: capacity.colorableInputCount,
    feeRate,
    witnessAmountSat,
    freeColorableCount: capacity.freeColorableCount,
    isFullBalanceSend: capacity.isFullBalanceSend,
  });

  if (!isFeeShortfall) {
    return {
      kind: "needs-slot",
      currentFeeRate: feeRate,
      colorableSats: capacity.colorableSats,
      estimatedRequiredSats,
    };
  }

  // 1. Try lower fee rates via dry run (highest passing rate first).
  for (const candidate of candidateLowerFeeRates(feeRate)) {
    if (isAborted?.()) break;
    try {
      const { feeSat } = await dryRunAtFeeRate(candidate);
      return {
        kind: "lower-fee-rate",
        currentFeeRate: feeRate,
        suggestedFeeRate: candidate,
        suggestedFeeSat: feeSat,
        colorableSats: capacity.colorableSats,
        estimatedRequiredSats,
        shortfallSats: Math.max(shortfallSats, 1),
      };
    } catch {
      // Candidate still failed; try the next lower rate.
    }
  }

  // 2. Check if vanilla BTC can fund a single colorable UTXO large enough to cover
  // the shortfall plus the extra input cost of spending that new UTXO at `feeRate`.
  const extraInputCost = Math.ceil(P2TR_INPUT_VB * Math.max(1, feeRate));
  const rawNeededSize = Math.max(shortfallSats, 1000) + extraInputCost + MIN_COLORABLE_UTXO_SAT;
  const recommendedUtxoSize = Math.max(
    RECOMMENDED_LARGE_UTXO_FLOOR_SAT,
    Math.ceil(rawNeededSize / 500) * 500,
  );
  const vanillaInputs = countVanillaInputs(unspents);
  const createTxFee = estimateCreateUtxosFeeSats(1, Math.max(1, feeRate), vanillaInputs);
  const totalCreateCost = recommendedUtxoSize + createTxFee;

  if (vanillaSpendableSats >= totalCreateCost) {
    return {
      kind: "create-larger-utxo",
      currentFeeRate: feeRate,
      recommendedUtxoSize,
      colorableSats: capacity.colorableSats,
      estimatedRequiredSats,
      shortfallSats: Math.max(shortfallSats, 1),
    };
  }

  // 3. Not enough vanilla BTC either: tell the user how much BTC to deposit.
  const neededBtcSats = Math.max(1000, totalCreateCost - Math.max(0, vanillaSpendableSats));
  return {
    kind: "deposit-btc",
    currentFeeRate: feeRate,
    neededBtcSats,
    colorableSats: capacity.colorableSats,
    estimatedRequiredSats,
    shortfallSats: Math.max(shortfallSats, 1),
  };
}
