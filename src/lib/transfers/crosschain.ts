/**
 * Cross-chain withdrawal model (Spark → EVM/Solana via Flashnet Orchestra).
 *
 * The extension can hold USDB and BTC on Spark; Orchestra can deliver those out
 * as USDT/USDC on external chains. This module owns:
 *  - detection of a pasted EVM / Solana recipient address, and
 *  - the curated set of destination chains + tokens and source assets we expose.
 *
 * Detection is intentionally a lightweight, fail-open pre-check — it only runs
 * after the shared `classifyWithdrawDestination` has already returned "invalid",
 * so it can't shadow a Bitcoin/Spark/Lightning/RGB/Liquid address. Orchestra
 * validates the address authoritatively when a quote is created.
 */
import { base58 } from "@scure/base";
import { isValidEvmAddress, toChecksumAddress } from "@/lib/bridge/orchestra-ui";

export type CrossChainFamily = "evm" | "solana";

/** A pasted address recognised as an external-chain recipient. */
export interface DetectedCrossChainAddress {
  family: CrossChainFamily;
  /** Canonicalised address (EIP-55 checksum for EVM; unchanged for Solana). */
  normalized: string;
}

// EVM: 0x + 40 hex. Solana: base58 (no 0/O/I/l), 32–44 chars (pubkeys are ~44).
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * A valid Solana address is a 32-byte ed25519 public key. The base58 charset +
 * length regex alone accepts strings that decode to fewer than 32 bytes (e.g. a
 * typo that drops characters), which would route funds to an unrecoverable
 * address if the remote API didn't fully validate. Decode and require exactly
 * 32 bytes — matching the rigor the EVM path gets from the EIP-55 checksum.
 */
function isValidSolanaAddress(address: string): boolean {
  if (!SOLANA_ADDRESS_RE.test(address)) return false;
  try {
    return base58.decode(address).length === 32;
  } catch {
    return false;
  }
}

export function detectCrossChainAddress(input: string): DetectedCrossChainAddress | null {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return null;
  if (EVM_ADDRESS_RE.test(trimmed)) {
    // Reject a mixed-case address whose EIP-55 checksum doesn't verify — it's a
    // likely typo, and silently re-checksumming it would route funds to the
    // wrong (unrecoverable) recipient.
    if (!isValidEvmAddress(trimmed)) return null;
    return { family: "evm", normalized: toChecksumAddress(trimmed) };
  }
  if (isValidSolanaAddress(trimmed)) {
    return { family: "solana", normalized: trimmed };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Curated destinations (kept small on purpose — see plan)
// ---------------------------------------------------------------------------

export interface CrossChainDestChain {
  /** Orchestra chain identifier (lowercase). */
  chain: string;
  family: CrossChainFamily;
  label: string;
}

/** Destination chains offered in the UI, in display order. */
export const CURATED_WITHDRAW_CHAINS: CrossChainDestChain[] = [
  { chain: "ethereum", family: "evm", label: "Ethereum" },
  { chain: "base", family: "evm", label: "Base" },
  { chain: "arbitrum", family: "evm", label: "Arbitrum" },
  { chain: "optimism", family: "evm", label: "Optimism" },
  { chain: "polygon", family: "evm", label: "Polygon" },
  { chain: "solana", family: "solana", label: "Solana" },
];

/** Destination stablecoins offered in the UI. */
export const WITHDRAW_DEST_TOKENS = ["USDC", "USDT"] as const;
export type WithdrawDestToken = (typeof WITHDRAW_DEST_TOKENS)[number];

export function isCuratedWithdrawChain(chain: string): boolean {
  const key = chain.toLowerCase();
  return CURATED_WITHDRAW_CHAINS.some((c) => c.chain === key);
}

export function chainsForFamily(family: CrossChainFamily): CrossChainDestChain[] {
  return CURATED_WITHDRAW_CHAINS.filter((c) => c.family === family);
}

/** The address family a curated destination chain belongs to (evm | solana). */
export function familyForChain(chain: string): CrossChainFamily | null {
  return CURATED_WITHDRAW_CHAINS.find((c) => c.chain === chain.toLowerCase())?.family ?? null;
}

/**
 * True if `address` is a valid recipient for the given chain family. EVM uses
 * the EIP-55 checksum validator (rejects mistyped mixed-case); Solana uses the
 * base58 pubkey shape. Used to gate the withdraw before any funds move.
 */
export function isValidRecipientForFamily(address: string, family: CrossChainFamily): boolean {
  const trimmed = (address ?? "").trim();
  if (!trimmed) return false;
  return family === "evm" ? isValidEvmAddress(trimmed) : isValidSolanaAddress(trimmed);
}

// ---------------------------------------------------------------------------
// Source assets (what the user spends from Spark)
// ---------------------------------------------------------------------------

export type CrossChainSourceKey = "USDB" | "BTC";

/** The Orchestra `sourceAsset` symbol for a given source key. */
export const SOURCE_ASSET_SYMBOL: Record<CrossChainSourceKey, string> = {
  USDB: "USDB",
  BTC: "BTC",
};
