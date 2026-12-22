/**
 * The RGB-L1 wallet's HTLC claim surface (wallet-engine `IRgbHtlcOperations`),
 * as the USDT-RGB reverse-swap claim uses it.
 */

/** One assignment of a colored HTLC spend, as the RGB-L1 wallet reports it. */
export interface RgbHtlcAllocation {
  assetId: string;
  vout: number | null;
  amount: number | null;
}

/** The RGB-L1 wallet's record of a colored HTLC spend. */
export interface RgbHtlcOperation {
  operationId: string;
  coloredPsbt: string;
  txid: string;
  status: "prepared" | "applied" | "failed" | "settled";
  broadcast: "not_attempted" | "attempted" | "observed" | "ambiguous";
  allocations: RgbHtlcAllocation[];
}

/**
 * What a USDT-RGB claim needs from the RGB-L1 wallet (wallet-engine's
 * `IRgbHtlcOperations`). Read off the adapter by shape, so an engine without
 * it refuses the route instead of failing to load.
 */
export interface RgbHtlcWallet {
  acceptRgbHtlcLock(params: {
    recipientId: string;
    /** The lock consignment, base64 (kaleidoswap 0.18 makers). */
    consignment?: string;
    /** Swaps created against a maker that still relayed locks through a proxy. */
    consignmentEndpoint?: string;
    blinding: string;
    minConfirmations: number;
    assetId: string;
    amount: number;
    lockTxid: string;
    lockVout?: number;
    /** The asset's schema, checked against the consignment (wallet-engine 1.0.0-beta.109+; else Nia). */
    assetSchema?: "Nia" | "Ifa" | "Bfa";
  }): Promise<{ status: "accepted" | "awaitingConfirmations" }>;
  /** See {@link RgbHtlcFunder.rgbHtlcLockConsignment}; optional for claim-only engines. */
  rgbHtlcLockConsignment?(params: {
    assetId: string;
    lockTxid: string;
  }): Promise<{ consignment: string; vout: number } | null>;
  rgbHtlcPayoutAddress(params?: {
    assetId?: string;
  }): Promise<{ address: string; recipientId: string }>;
  prepareRgbHtlcSpend(params: {
    psbt: string;
    assetId: string;
    outputIndex: number;
    amount: number;
    inputOutpoints: string[];
  }): Promise<RgbHtlcOperation>;
  getRgbHtlcOperation(txid: string): Promise<RgbHtlcOperation | null>;
  listRgbHtlcOperationsSpending(outpoint: string): Promise<RgbHtlcOperation[]>;
  markRgbHtlcBroadcast(operationId: string): Promise<void>;
  applyRgbHtlcOperation(operationId: string): Promise<void>;
  provideRgbHtlcReceive(params: {
    operationId: string;
    assetId: string;
    txid: string;
  }): Promise<{ status: "provided" | "alreadyProvided" }>;
  abortRgbHtlcOperation(operationId: string): Promise<void>;
}

/**
 * Funding a USDT-RGB submarine lock: send `amount` of `assetId` to the
 * maker's witness `recipientId`, on an output of `htlcSat` that pays the HTLC
 * script, sealed with the maker's `blinding`.
 *
 * `blinding` is a u64 as a decimal string and must reach rgb-lib exactly:
 * the maker's blindings sit above 2^53, so the engine's `sendAsset`, which
 * narrows `witnessData.blinding` to a JS number, would seal to a different
 * value and the maker would never accept the transfer. In wallet-engine since
 * beta.83; probed by shape, and the route is refused while it is missing.
 */
export interface RgbHtlcFunder {
  fundRgbHtlcLock(params: {
    assetId: string;
    amount: number;
    recipientId: string;
    blinding: string;
    htlcSat: number;
    transportEndpoints?: string[];
    minConfirmations: number;
    feeRate?: number;
  }): Promise<{ txid: string; vout?: number; consignment?: string }>;
  /**
   * The consignment and output of a lock this wallet funded, read back from its
   * own transfer record; null when it holds none. Without a proxy this is the
   * only copy, so a maker without one is not funded by an engine that lacks it.
   */
  rgbHtlcLockConsignment(params: {
    assetId: string;
    lockTxid: string;
  }): Promise<{ consignment: string; vout: number } | null>;
}
