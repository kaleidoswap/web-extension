/**
 * WebRGB burn destinations (UTEXO bridge V1): validation, payout routes and the
 * 32-byte commitment a BFA burn carries as its burn reason.
 *
 * commitment = keccak256(abi.encode(typeHash, uint64 chainId, uint32 dstEid, keccak256(recipient)))
 */
import { base58check } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export interface BurnDestination {
  version: 1;
  /** CAIP-2 chain id: `eip155:<n>` or `tron:<n>`. */
  chainId: string;
  /** Native payout address: EVM hex or Tron Base58Check. */
  address: string;
  /** LayerZero endpoint id; 0 is a direct payout on the bridge's home chain. */
  dstEid: number;
}

export interface BurnRoute {
  chainId: string;
  dstEid: number;
}

/**
 * Payout routes per RGB network, from the bridge deployment, never from a page.
 * Public signet carries UTEXO's USDT, backed by and paid out in real USDT0.
 */
const BURN_ROUTES: Readonly<Record<string, readonly BurnRoute[]>> = {
  signet: [
    { chainId: "eip155:42161", dstEid: 0 },
    { chainId: "eip155:1", dstEid: 30101 },
    { chainId: "eip155:137", dstEid: 30109 },
    { chainId: "eip155:9745", dstEid: 30383 },
    { chainId: "tron:728126428", dstEid: 30420 },
  ],
};

/** Human names for the prompt; an unknown chain shows its CAIP-2 id. */
const CHAIN_NAMES: Readonly<Record<string, string>> = {
  "eip155:42161": "Arbitrum One",
  "eip155:1": "Ethereum",
  "eip155:137": "Polygon PoS",
  "eip155:9745": "Plasma",
  "tron:728126428": "Tron",
};

export const BURN_RECIPIENT_NAMESPACES = ["eip155", "tron"] as const;

const U64_MAX = 18446744073709551615n;
const CHAIN_ID = /^(eip155|tron):([1-9][0-9]{0,19})$/;
const TYPE_HASH = keccak_256(
  utf8ToBytes("UtexoBurnDestinationV1(uint64 destinationChainId,uint32 dstEid,bytes recipient)"),
);
const tronBase58 = base58check(sha256);

export class BurnDestinationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BurnDestinationError";
  }
}

export function burnRoutesFor(network: string | undefined): readonly BurnRoute[] {
  return (network && BURN_ROUTES[network]) || [];
}

export function burnChainName(chainId: string): string {
  return CHAIN_NAMES[chainId] ?? chainId;
}

function chainReference(chainId: unknown): { namespace: "eip155" | "tron"; reference: bigint } {
  const match = typeof chainId === "string" ? CHAIN_ID.exec(chainId) : null;
  if (!match || BigInt(match[2]) > U64_MAX) {
    throw new BurnDestinationError("chainId must be a canonical eip155 or tron CAIP-2 id");
  }
  return { namespace: match[1] as "eip155" | "tron", reference: BigInt(match[2]) };
}

function evmRecipient(address: string): Uint8Array {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address) || /^0x0{40}$/i.test(address)) {
    throw new BurnDestinationError("address must be a nonzero 20-byte EVM address");
  }
  const hex = address.slice(2);
  // Mixed case is an EIP-55 checksum and must be valid.
  if (hex !== hex.toLowerCase() && hex !== hex.toUpperCase()) {
    const digest = bytesToHex(keccak_256(utf8ToBytes(hex.toLowerCase())));
    for (let i = 0; i < 40; i++) {
      if (!/[a-f]/i.test(hex[i])) continue;
      const upper = parseInt(digest[i], 16) >= 8;
      if ((hex[i] === hex[i].toUpperCase()) !== upper) {
        throw new BurnDestinationError("address has an invalid EIP-55 checksum");
      }
    }
  }
  return hexToBytes(hex.toLowerCase());
}

/** The 21-byte Base58Check payload, 0x41 prefix included, checksum excluded. */
function tronRecipient(address: string): Uint8Array {
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) {
    throw new BurnDestinationError("address must be a Tron Base58Check address");
  }
  let payload: Uint8Array;
  try {
    payload = tronBase58.decode(address);
  } catch {
    throw new BurnDestinationError("address has an invalid Tron checksum");
  }
  if (payload.length !== 21 || payload[0] !== 0x41 || payload.subarray(1).every((b) => b === 0)) {
    throw new BurnDestinationError("address must be a nonzero Tron address");
  }
  return payload;
}

export interface CheckedBurnDestination {
  destination: BurnDestination;
  /** rgb-lib burn reason: 64 lowercase hex characters, no 0x. */
  burnReason: string;
}

/**
 * Validates `{ version: 1, chainId, address, dstEid }` exactly (no other field)
 * against the routes, and derives the commitment.
 */
export function checkBurnDestination(
  value: unknown,
  routes: readonly BurnRoute[],
): CheckedBurnDestination {
  const record = value as Record<string, unknown> | null;
  if (
    !record ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    Object.keys(record).sort().join() !== "address,chainId,dstEid,version"
  ) {
    throw new BurnDestinationError(
      "burnDestination must be exactly { version, chainId, address, dstEid }",
    );
  }
  if (record.version !== 1) throw new BurnDestinationError("Unsupported burnDestination version");
  const { namespace, reference } = chainReference(record.chainId);
  const dstEid = record.dstEid;
  if (
    typeof dstEid !== "number" ||
    !Number.isInteger(dstEid) ||
    dstEid < 0 ||
    dstEid > 0xffffffff
  ) {
    throw new BurnDestinationError("dstEid must be a u32 integer");
  }
  if (typeof record.address !== "string") {
    throw new BurnDestinationError("address must be a native payout address");
  }
  const recipient =
    namespace === "eip155" ? evmRecipient(record.address) : tronRecipient(record.address);
  const chainId = record.chainId as string;
  if (!routes.some((r) => r.chainId === chainId && r.dstEid === dstEid)) {
    throw new BurnDestinationError(`No payout route to ${chainId} through endpoint ${dstEid}`);
  }
  return {
    destination: { version: 1, chainId, address: record.address, dstEid },
    burnReason: burnCommitment(reference, dstEid, recipient),
  };
}

export function burnCommitment(chainId: bigint, dstEid: number, recipient: Uint8Array): string {
  const encoded = new Uint8Array(128);
  encoded.set(TYPE_HASH);
  const view = new DataView(encoded.buffer);
  view.setBigUint64(56, chainId);
  view.setUint32(92, dstEid);
  encoded.set(keccak_256(recipient), 96);
  return bytesToHex(keccak_256(encoded));
}

/** Base units as a decimal string with `precision` places, trailing zeros trimmed. */
export function formatBaseUnits(amount: string, precision: number): string {
  const p = Number.isInteger(precision) && precision > 0 && precision <= 18 ? precision : 0;
  if (p === 0) return amount;
  const padded = amount.padStart(p + 1, "0");
  const whole = padded.slice(0, -p);
  const fraction = padded.slice(-p).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}
