import type { NetworkType } from "kaleido-ui";
import type { WalletAccountNetwork, WalletAccountProtocol } from "@/lib/wallet/networks";

const MEMPOOL = "https://mempool.space";
const LIQUID = "https://blockstream.info";

/** The wallet account whose network decides which explorer a layer's txids live on. */
function accountForLayer(layer: NetworkType): WalletAccountProtocol | null {
  switch (layer) {
    case "L1":
      return "RGB";
    case "RGB-L1":
      return "RGB_L1";
    case "Liquid":
      return "LIQUID";
    default:
      return null;
  }
}

export function explorerAccountForLayer(layer: NetworkType): WalletAccountProtocol | null {
  return accountForLayer(layer);
}

/** A transaction's explorer page, or null when the chain/network has none. */
export function explorerTxUrl(
  layer: NetworkType,
  network: WalletAccountNetwork | undefined,
  txid: string | undefined,
): string | null {
  if (!txid || !/^[0-9a-fA-F]{64}$/.test(txid) || !network) return null;
  if (layer === "Liquid") {
    if (network === "mainnet") return `${LIQUID}/liquid/tx/${txid}`;
    if (network === "testnet") return `${LIQUID}/liquidtestnet/tx/${txid}`;
    return null;
  }
  if (layer !== "L1" && layer !== "RGB-L1") return null;
  switch (network) {
    case "mainnet":
      return `${MEMPOOL}/tx/${txid}`;
    case "testnet":
      return `${MEMPOOL}/testnet/tx/${txid}`;
    case "signet":
      return `${MEMPOOL}/signet/tx/${txid}`;
    case "mutinynet":
      return `https://mutinynet.com/tx/${txid}`;
    default:
      return null;
  }
}
