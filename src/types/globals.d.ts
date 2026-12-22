export {};

/** NIP-07 Nostr provider — https://github.com/nostr-protocol/nips/blob/master/07.md */
export interface NostrUnsignedEvent {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
  pubkey?: string;
}

export interface NostrSignedEvent extends NostrUnsignedEvent {
  id: string;
  pubkey: string;
  sig: string;
}

export interface NostrProvider {
  getPublicKey(): Promise<string>;
  signEvent(event: NostrUnsignedEvent): Promise<NostrSignedEvent>;
  getRelays(): Promise<Record<string, { read: boolean; write: boolean }>>;
  /**
   * Schnorr-sign a pre-hashed 32-byte value (hex). NIP-07 extension method
   * (Alby-compatible). Returns the 64-byte signature as hex.
   */
  signSchnorr(sigHash: string): Promise<string>;
  /**
   * SHA-256 the message, then Schnorr-sign the digest. Alby-compatible
   * convenience over `signSchnorr`. Returns the signature as hex.
   */
  hashAndSignSchnorr(message: string): Promise<string>;
  nip04: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
    decrypt(pubkey: string, ciphertext: string): Promise<string>;
  };
  nip44: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
    decrypt(pubkey: string, ciphertext: string): Promise<string>;
  };
}

/** Standard WebLN provider (per webln.dev spec). */
export interface WeblnProvider {
  readonly enabled: boolean;
  enable(): Promise<void>;
  getInfo(): Promise<{
    node: { alias: string; pubkey: string; color: string };
    methods: string[];
  }>;
  sendPayment(paymentRequest: string): Promise<{ preimage: string }>;
  makeInvoice(
    args:
      | number
      | string
      | {
          amount?: number | string;
          defaultMemo?: string;
          minimumAmount?: number;
          maximumAmount?: number;
        },
  ): Promise<{ paymentRequest: string; rHash: string }>;
  signMessage(message: string): Promise<{ message: string; signature: string }>;
  verifyMessage(signature: string, message: string): Promise<void>;
  lnurl(lnurlEncoded: string): Promise<unknown>;
  getBalance(): Promise<{ balance: number; currency: string }>;
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  keysend(args: {
    destination: string;
    amount: number;
    customRecords?: Record<string, string>;
  }): Promise<{ preimage: string }>;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
}

/** Standard WebBTC provider. Note: `sendTransaction`, not `sendPayment`. */
export interface WebbtcProvider {
  readonly enabled: boolean;
  enable(): Promise<void>;
  getInfo(): Promise<{
    node: { alias: string; pubkey: string };
    network: string;
    methods: string[];
  }>;
  /** `protocol` (e.g. "LIQUID") asks for a specific account's address rather than the active network's. */
  getAddress(opts?: { protocol?: string }): Promise<{ address: string }>;
  signPsbt(psbtHex: string): Promise<{ signed: string; hex: string; unchanged: boolean }>;
  /** BIP-322 message signing. Optional `address` selects the P2WPKH (default) or taproot key. */
  signMessage(
    message: string,
    address?: string,
  ): Promise<{ message: string; signature: string; address: string }>;
  /** Finalize a fully-signed PSBT, returning the broadcastable raw tx hex + txid. */
  finalizePsbt(psbtHex: string): Promise<{ hex: string; txid: string }>;
  /** Broadcast a raw, fully-signed transaction (hex). */
  broadcastTransaction(txHex: string): Promise<{ txid: string }>;
  sendPayment(paymentRequest: string): Promise<{
    txid?: string;
    preimage?: string;
    paymentHash?: string;
  }>;
  sendTransaction(address: string, amount: number): Promise<{ txid: string }>;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
}

/**
 * window.bitcoin — Bitcoin Wallet Standard provider (Unisat / OKX / Leather
 * compatibility). On-chain methods over the wallet's mnemonic-derived keys.
 */
export interface BitcoinProvider {
  readonly enabled: boolean;
  /** Approve the origin and return the wallet's on-chain addresses. */
  connect(): Promise<string[]>;
  requestAccounts(): Promise<string[]>;
  disconnect(): Promise<void>;
  getAccounts(): Promise<string[]>;
  getPublicKey(): Promise<string>;
  /** "ecdsa" (Bitcoin Core, default) or "bip322-simple". Returns base64 signature. */
  signMessage(message: string, type?: "ecdsa" | "bip322-simple"): Promise<string>;
  /** Sign wallet-owned inputs; returns the signed PSBT hex. */
  signPsbt(psbtHex: string, options?: Record<string, unknown>): Promise<string>;
  /** Finalize a signed PSBT and broadcast it; returns the txid. */
  pushPsbt(psbtHex: string): Promise<string>;
  /** Send BTC on-chain; returns the txid. */
  sendBitcoin(
    toAddress: string,
    satoshis: number,
    options?: Record<string, unknown>,
  ): Promise<string>;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
}

/**
 * window.rgb — RGB asset provider (KaleidoSwap extension surface). Issue,
 * receive, send and track RGB assets through the wallet's node-less RGB-L1
 * (or RLN) runtime. Mirrors the webln/webbtc enable() gating.
 */
export interface RgbProvider {
  readonly enabled: boolean;
  enable(): Promise<void>;
  getInfo(): Promise<{
    ready: boolean;
    network: string;
    protocol: string | null;
    methods: string[];
  }>;
  /** Burn a BFA asset for a payout on another chain (prompts). */
  burnAsset(args: {
    network: string;
    assetId: string;
    amount: string;
    burnDestination: { version: 1; chainId: string; address: string; dstEid: number };
    feeRate?: number;
    minConfirmations?: number;
  }): Promise<{
    transferId: string | number;
    txid: string;
    assetId: string;
    amount: string;
    burnDestination: { version: 1; chainId: string; address: string; dstEid: number };
    status: string;
    minConfirmations: number;
  }>;
  /** The proof of one of this wallet's burns; prompts the first time per site. */
  getConsignment(args: { assetId: string; txid: string }): Promise<{
    assetId: string;
    txid: string;
    encoding: "base64";
    data: string;
    byteLength: number;
    digest: { algorithm: "keccak256"; value: string };
  }>;
  /** Whether this site is already connected; true restores it without enable(). Never prompts. */
  isEnabled(): Promise<boolean>;
  /**
   * The BFA mint the wallet checked for an invoice it issued to this site, or
   * null while none is ready. Never prompts after enable().
   */
  getReceivedMint(args: { invoice: string }): Promise<{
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
  } | null>;
  /** Vanilla BTC address from the RGB wallet, for on-chain RGB anchoring. */
  getAddress(): Promise<{ address: string }>;
  /**
   * Blinded-UTXO receive invoice (rgb-lib blindReceive). Omit `assetId` for any
   * asset, `amount` for any amount. `minConfirmations` is the value used.
   */
  blindReceive(args?: {
    assetId?: string;
    amount?: number;
    durationSeconds?: number;
    minConfirmations?: number;
  }): Promise<{
    invoice: string;
    recipientId?: string;
    expirationTimestamp?: number;
    minConfirmations?: number;
  }>;
  /** Witness receive invoice: the sender funds a new output, so no free UTXO is needed. */
  witnessReceive(args?: {
    assetId?: string;
    amount?: number;
    durationSeconds?: number;
    minConfirmations?: number;
  }): Promise<{
    invoice: string;
    recipientId?: string;
    expirationTimestamp?: number;
    minConfirmations?: number;
  }>;
  /** Create colorable UTXOs from on-chain BTC (confirms; spends fees). */
  createUtxos(args?: {
    num?: number;
    size?: number;
    feeRate?: number;
  }): Promise<{ created: number; size: number; feeRate?: number }>;
  /** BTC held by the RGB wallet (sats); `freeColorableUtxos` is null when unknown. */
  getBtcBalance(): Promise<{
    vanilla: { settled: number; future: number; spendable: number };
    colored: { settled: number; future: number; spendable: number };
    freeColorableUtxos: number | null;
  }>;
  /** Sync and advance pending transfers. */
  refresh(assetId?: string): Promise<{ refreshed: boolean }>;
  /** Fail a pending receive this wallet created (confirms). */
  cancelReceive(recipientId: string): Promise<{ cancelled: boolean }>;
  getAssetMetadata(assetId: string): Promise<{
    assetId: string;
    schema: string;
    ticker: string | null;
    name: string;
    details: string | null;
    precision: number;
    /** Initial supply in base units: a u64 decimal string. */
    issuedSupply: string;
    timestamp: number;
    media: { mime: string; digest: string } | null;
  }>;
  /** Sign the vanilla inputs this wallet controls in a base64 PSBT (confirms). */
  signPsbt(
    psbt: string,
    opts?: { finalize?: boolean },
  ): Promise<{ psbt: string; signedInputs: number }>;
  /** Sign a message bound to the calling origin in the LND signmessage format (confirms). */
  signMessage(message: string): Promise<{ signature: string; origin: string }>;
  /**
   * Issue a new RGB asset (confirms). "uda" takes a ticker and no amounts (one
   * token); "cfa" takes no ticker. Media cross as base64 with their MIME type.
   */
  issueAsset(args: {
    schema: "nia" | "uda" | "cfa";
    ticker?: string;
    name: string;
    amounts?: number[];
    precision?: number;
    details?: string | null;
    media?: { data: string; mime: string } | null;
    attachments?: Array<{ data: string; mime: string }>;
  }): Promise<{ assetId: string; asset: Record<string, unknown> }>;
  /** Spendable amount and the amounts already alone on one output (listable at once). */
  getInstantOfferCapacity(args: {
    assetId: string;
  }): Promise<{ spendable: string; readyAmounts: string[] }>;
  /** Sign a pre-signed sale (confirms); `moving` when the tokens first need their own output. */
  createInstantOffer(args: {
    assetId: string;
    amount: number | string;
    priceSats: number | string;
    offerId?: string;
    feeRate?: number;
  }): Promise<
    | { offerId: string; stage: "ready"; listing: RgbInstantOfferPackage }
    | { offerId: string; stage: "moving"; txid: string }
  >;
  /** Sign a `moving` offer once its move confirmed (confirms). */
  signInstantOffer(
    offerId: string,
  ): Promise<{ offerId: string; stage: "ready"; listing: RgbInstantOfferPackage }>;
  getInstantOffer(
    offerId: string,
  ): Promise<RgbInstantOfferView & { listing?: RgbInstantOfferPackage }>;
  /** Move the tokens back (confirms); a buyer can still win until that TX confirms. */
  cancelInstantOffer(
    offerId: string,
    opts?: { feeRate?: number },
  ): Promise<{ stage: "cancelling" | "cancelled"; txid?: string }>;
  listInstantOffers(): Promise<RgbInstantOfferView[]>;
  /** Buy a listing with this wallet's coins (confirms after every check). */
  buyInstantOffer(args: {
    listing: RgbInstantOfferPackage | Record<string, unknown>;
    offer: { assetId: string; amount: number | string; priceSats: number | string };
    maxBtcSpend: number;
    marketFee?: { address: string; sats: number };
    feeRate?: number;
    broadcast?: boolean;
  }): Promise<{ txid: string; signedPsbt?: string; waitingSafeHeight?: boolean }>;
  listAssets(): Promise<unknown>;
  getAssetBalance(assetId: string): Promise<{ assetId: string; balance: number; raw: unknown }>;
  /** Send against a receiver's RGB invoice, or with explicit assetId+amount+recipientId. */
  sendAsset(args: {
    invoice?: string;
    assetId?: string;
    amount?: number;
    recipientId?: string;
    feeRate?: number;
    transportEndpoints?: string[];
  }): Promise<unknown>;
  listTransfers(assetId?: string): Promise<unknown>;
  /** Status of one transfer by its idx, recipient id, or txid. */
  getTransferStatus(transferId: string | number, assetId?: string): Promise<unknown>;
  /** Events: "transferReceived" | "transferSettled", pushed by the wallet. */
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
}

/** A pre-signed sale listing (shared v1 envelope). */
interface RgbInstantOfferPackage {
  version: 1;
  transferId: string;
  assetId: string;
  amount: string;
  priceSats: string;
  psbt: string;
  consignment: string;
  templateTxid: string;
  sellerOutpoint: { txid: string; vout: number };
  sellerInputIndex: 1;
  sellerPayoutVout: 1;
  receiverVout: 2;
  protocolState: string;
}

interface RgbInstantOfferView {
  offerId: string;
  assetId: string;
  amount: string;
  priceSats: string;
  stage: "moving" | "ready" | "cancelling" | "sold" | "cancelled";
  origin: string;
  createdAt: number;
  txid?: string;
}

/**
 * window.kaleidoswap — the KaleidoSwap providers under one name. The generic
 * keys (window.bitcoin, window.webln, …) belong to whichever wallet was injected
 * first; these are always KaleidoSwap's.
 */
export interface KaleidoSwapNamespace {
  readonly isKaleidoSwap: true;
  readonly webln: WeblnProvider;
  readonly webbtc: WebbtcProvider;
  readonly bitcoin: BitcoinProvider;
  readonly rgb: RgbProvider;
  readonly nostr: NostrProvider;
}

declare global {
  interface Window {
    nostr?: NostrProvider;
    webln?: WeblnProvider;
    webbtc?: WebbtcProvider;
    bitcoin?: BitcoinProvider;
    rgb?: RgbProvider;
    kaleidoswap?: KaleidoSwapNamespace;
  }

  /** Debug helper exposed in background-protocol.ts */
  var getProtocolManager:
    (() => import("@/protocols/manager/ProtocolManager").ProtocolManager) | undefined;

  /** Dev helper for on-device RGB-L1 (node-less WASM) validation. */
  var testRgbL1:
    | ((opts?: {
        indexerUrl?: string;
        network?: string;
        transportEndpoints?: string[];
      }) => Promise<unknown>)
    | undefined;
}
