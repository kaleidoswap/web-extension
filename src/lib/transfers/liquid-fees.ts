/**
 * The fee model a Liquid send is reviewed with, matching the one it executes
 * with. Liquid has no fee market: the lwk builder is left on its default of
 * 100 sat/kvB (0.1 sat/vB, the network minimum), so the fee is the size of
 * the confidential transaction at that rate. The sizes here are generous
 * upper bounds — range proofs make a confidential output large — so review
 * and Max never leave a send short by the fee; the exact fee comes back from
 * lwk after broadcast and is what Activity shows.
 */

/** lwk's default fee rate, sat/kvB. */
export const LIQUID_FEE_RATE_SAT_PER_KVB = 100;
/**
 * Upper-bound vsizes. A typical confidential send is a few hundred vbytes;
 * these leave room for a send that consolidates many inputs, since the cost
 * of reserving too much is a few sats left behind and the cost of too little
 * is a Max send that fails to build.
 */
/** L-BTC send: inputs, one confidential recipient, change, fee. */
export const LIQUID_LBTC_SEND_VSIZE = 2_000;
/** Asset send: inputs, asset recipient, asset change, L-BTC change, fee. */
export const LIQUID_ASSET_SEND_VSIZE = 2_500;

/** Sats of L-BTC a Liquid send pays in network fee, as an upper bound. */
export function estimateLiquidSendFeeSat(assetSend: boolean): number {
  const vsize = assetSend ? LIQUID_ASSET_SEND_VSIZE : LIQUID_LBTC_SEND_VSIZE;
  return Math.ceil((vsize * LIQUID_FEE_RATE_SAT_PER_KVB) / 1_000);
}
