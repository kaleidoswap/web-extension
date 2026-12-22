export type WalletNetworkFilter = "all" | "onchain" | "lightning" | "spark" | "arkade" | "liquid";
export type WalletProtocolFilter = "all" | "btc" | "rgb" | "spark" | "arkade" | "liquid";

export interface BtcBalanceSlices {
  btcTotal: number;
  btcOnchain: number;
  /** The one selected external Lightning channel balance (RLN or NWC). */
  btcLightning: number;
  btcSpark: number;
  btcArkade: number;
  /** L-BTC — BTC on the Liquid Network. */
  btcLiquid: number;
}

export function shouldShowBtcAssetForProtocolFilter(protocolFilter: WalletProtocolFilter): boolean {
  return protocolFilter === "all" || protocolFilter === "btc";
}

export function getFilteredBtcAmount(
  networkFilter: WalletNetworkFilter,
  balances: BtcBalanceSlices,
): number {
  switch (networkFilter) {
    case "onchain":
      return balances.btcOnchain;
    case "lightning":
      return balances.btcLightning;
    case "spark":
      return balances.btcSpark;
    case "arkade":
      return balances.btcArkade;
    case "liquid":
      return balances.btcLiquid;
    case "all":
      return balances.btcTotal;
  }
}
