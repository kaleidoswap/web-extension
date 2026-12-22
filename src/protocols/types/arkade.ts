/**
 * Arkade Protocol Types
 * Type definitions for Arkade wallet using @arkade-os/sdk
 */

import { BaseProtocolConfig } from "../base/IProtocolAdapter";

/**
 * Arkade protocol configuration
 */
export interface ArkadeConfig extends Omit<BaseProtocolConfig, "network"> {
  protocol: "ARKADE";
  mnemonic: string; // Wallet recovery secret: nsec/hex private key for new wallets, BIP39 accepted
  arkServerUrl: string; // Arkade server URL (e.g. https://signet.arkade.sh or https://arkade.computer)
  esploraUrl?: string; // Optional Esplora API URL (defaults to ARKADE_ESPLORA_URLS)
  network?: "mainnet" | "signet";
  delegatorUrl?: string; // Delegator service URL for offline VTXO renewal
  delegationEnabled?: boolean; // Whether VTXO delegation is active
  vtxoThresholdSeconds?: number; // Seconds before expiry to trigger auto-renewal (default 259200 = 3 days)
  // Receive-address model. "static" (default) pins a single key at index 0;
  // "hd" rotates addresses across …/0/N and runs a gap-limit restore scan on
  // connect. HD requires a BIP39 mnemonic (nsec/hex secrets stay single-key).
  // Matches the arkade-os reference wallet's "rotate addresses" mode.
  walletMode?: "static" | "hd";
}

/**
 * Arkade VTXO (Virtual TXIO) — off-chain coin representation
 */
export interface ArkadeVtxo {
  txid: string;
  vout: number;
  amount: bigint;
  expiresAt?: number;
  status?: "confirmed" | "preconfirmed" | "recoverable";
}

/**
 * Arkade wallet balance breakdown
 */
export interface ArkadeBalance {
  total: bigint; // All balances combined (satoshis as bigint)
  available: bigint; // Settled off-chain balance
  preconfirmed: bigint; // Pending/preconfirmed balance
  settled: bigint; // Fully settled balance
  recoverable: bigint; // Recoverable balance from expired VTXOs
  boarding: {
    total: bigint; // On-chain boarding balance
  };
}

/**
 * Arkade transaction from history
 */
export interface ArkadeTransaction {
  type: "send" | "receive" | "boarding" | "offboard";
  amount: number; // in satoshis
  txid?: string;
  timestamp?: number;
  status?: string;
}
