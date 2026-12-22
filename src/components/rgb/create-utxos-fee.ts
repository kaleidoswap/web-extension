import type { RgbUnspent } from "@/lib/runtime/background-api-protocol";

const TX_OVERHEAD_VB = 10.5;
const P2TR_INPUT_VB = 57.5;
const P2TR_OUTPUT_VB = 43;

/** All vanilla outputs are a conservative bound on coin selection's inputs. */
export function countVanillaInputs(unspents: RgbUnspent[]): number {
  return new Set(
    unspents.filter((entry) => !entry.utxo.colorable).map((entry) => entry.utxo.outpoint),
  ).size;
}

/** Conservative fee estimate using every available vanilla input, plus change. */
export function estimateCreateUtxosFeeSats(
  numUtxos: number,
  feeRate: number,
  inputCount: number,
): number {
  const countBytesExtra = inputCount > 65535 ? 4 : inputCount > 252 ? 2 : 0;
  const vbytes =
    TX_OVERHEAD_VB +
    countBytesExtra +
    P2TR_INPUT_VB * Math.max(1, inputCount) +
    P2TR_OUTPUT_VB * (numUtxos + 1);
  return Math.ceil(vbytes * feeRate);
}
