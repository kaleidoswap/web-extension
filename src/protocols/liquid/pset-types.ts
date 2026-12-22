/**
 * Funding a caller-funded Liquid PSET (the swap SDK's L-USDT claim and refund
 * templates): add L-BTC inputs and change that pay the fee, blind every output
 * this wallet adds, and sign those inputs only. The swap input stays unsigned
 * for the SDK to finalize.
 *
 * Provided by `LiquidWdkAdapter.fundLiquidPset` (wallet-engine beta.83, on
 * `@kaleidoswap/wdk-wallet-liquid` beta.11). Probed by shape; without
 * it no L-USDT swap is created or funded, so no lockup exists that the wallet
 * could neither claim nor refund.
 *
 * The funded PSET is rebuilt around the swap input, so its inputs and outputs
 * can be in any order: locate the swap input by outpoint, never by index.
 */
export interface LiquidPsetFunder {
  fundLiquidPset(params: {
    pset: string;
    swapInputIndex: number;
    paymentOutputIndex: number;
    policyAssetId: string;
    maxFeeSat: number;
    /** Payout destination; must match the template's payout script. */
    outputAddress: string;
    swapAssetId: string;
    swapAmount: number | string | bigint;
    /** Transaction that created the swap input. */
    lockupTxHex: string;
  }): Promise<{
    pset: string;
    paymentOutputSecrets: {
      assetId: string;
      value: number | string | bigint;
      assetBlindingFactor: string;
      valueBlindingFactor: string;
    };
  }>;
}
