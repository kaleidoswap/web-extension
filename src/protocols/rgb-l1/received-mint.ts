/**
 * WebRGB `getReceivedMint` receipt: a BFA mint the wallet checked for one of
 * its own invoices, before the dApp pays the EVM lock. Integers are decimal
 * strings; hex fields are lowercase.
 */
export interface RgbReceivedMintReceipt {
  invoice: string;
  recipientId: string;
  assetId: string;
  network: string;
  txid?: string;
  opid: string;
  lockId: string;
  amount: string;
  beforeBlock: string;
  evmChainId: string;
  bridgeContract: string;
}

/** RGB-L1 wallets whose engine checks a mint against its exact invoice. */
export interface RgbMintReceiptWallet {
  supportsMintReceipts?(): Promise<boolean>;
  getReceivedMintForInvoice?(invoice: string): Promise<RgbReceivedMintReceipt | null>;
}

const HEX64 = /^[0-9a-f]{64}$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;

/**
 * The receipt as the dApp sees it, or a thrown Error when the engine's answer
 * does not have the shape WebRGB promises (never forwarded half-checked).
 */
export function toWebRgbReceivedMint(
  receipt: RgbReceivedMintReceipt,
  invoice: string,
  network: string,
): RgbReceivedMintReceipt {
  const ok =
    receipt.invoice === invoice &&
    typeof receipt.recipientId === "string" &&
    receipt.recipientId.length > 0 &&
    /^rgb:\S+$/.test(receipt.assetId) &&
    HEX64.test(receipt.opid) &&
    HEX64.test(receipt.lockId) &&
    DECIMAL.test(receipt.amount) &&
    DECIMAL.test(receipt.beforeBlock) &&
    DECIMAL.test(receipt.evmChainId) &&
    /^0x[0-9a-f]{40}$/.test(receipt.bridgeContract) &&
    (receipt.txid === undefined || HEX64.test(receipt.txid));
  if (!ok) throw new Error("The wallet returned an incomplete mint receipt");
  return {
    invoice,
    recipientId: receipt.recipientId,
    assetId: receipt.assetId,
    network,
    ...(receipt.txid ? { txid: receipt.txid } : {}),
    opid: receipt.opid,
    lockId: receipt.lockId,
    amount: receipt.amount,
    beforeBlock: receipt.beforeBlock,
    evmChainId: receipt.evmChainId,
    bridgeContract: receipt.bridgeContract,
  };
}
