/**
 * Spark Protocol Types
 * Type definitions for Spark wallet using @buildonspark/spark-sdk
 */

import { BaseProtocolConfig } from "../base/IProtocolAdapter";

/**
 * Spark protocol configuration
 */
export interface SparkConfig extends Omit<BaseProtocolConfig, "network"> {
  protocol: "SPARK";
  mnemonic: string; // Wallet recovery secret: nsec/hex seed for new wallets, BIP39 accepted
  network?: "mainnet" | "testnet" | "regtest" | "signet";
}

/**
 * Transfer direction from native Spark SDK
 */
export type SparkTransferDirection = "INCOMING" | "OUTGOING" | string;

/**
 * Transfer status from native Spark SDK
 */
export type SparkTransferStatus =
  | "TRANSFER_STATUS_SENDER_INITIATED"
  | "TRANSFER_STATUS_RECEIVER_KEY_TWEAKED"
  | "TRANSFER_STATUS_COMPLETED"
  | "TRANSFER_STATUS_RETURNED"
  | "TRANSFER_STATUS_EXPIRED"
  | string;

/**
 * Wallet transfer — matches WalletTransfer from @buildonspark/spark-sdk
 */
export interface SparkTransfer {
  id: string;
  senderIdentityPublicKey: string;
  receiverIdentityPublicKey: string;
  status: SparkTransferStatus;
  totalValue: number; // in sats
  expiryTime: Date | undefined;
  createdTime: Date | undefined;
  updatedTime: Date | undefined;
  type: string;
  transferDirection: SparkTransferDirection;
  sparkInvoice: string | undefined;
}

/**
 * Lightning receive request — matches LightningReceiveRequest shape
 */
export interface SparkLightningInvoice {
  id: string;
  invoice: {
    encodedInvoice: string;
    paymentHash: string;
    amountSats?: number;
    memo?: string;
    expiryTime?: Date;
  };
  status: string;
  createdTime?: Date;
}

/**
 * Lightning send request — matches LightningSendRequest shape
 */
export interface SparkLightningSend {
  id: string;
  invoice: string;
  amountSats: number;
  feeSats?: number;
  status: string;
  createdTime?: Date;
}

/**
 * Spark node information (compatibility shape)
 */
export interface SparkNodeInfo {
  id: string;
  balanceMsat: number;
  inboundLiquidityMsats: number;
  onchainBalanceMsat: number;
  maxPayableMsat: number;
  maxReceivableMsat: number;
  connectedPeers: string[];
  blockHeight: number;
  channelsBalanceMsat: number;
  pendingOnchainBalanceMsat: number;
  utxos: number;
}
