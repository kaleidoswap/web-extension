import { decodeInvoice as decodeBolt11Invoice } from "@getalby/lightning-tools";
import {
  decodeBolt11,
  isLightningPaymentError,
  validateBolt11Invoice,
  type Bolt11Hrp,
} from "@kaleidoswap/wallet-engine/lightning";
import { bech32, hex } from "@scure/base";
import { log } from "@/lib/log";
import type { DecodedInvoice } from "@/protocols/types/base";

/** The minimal decode surface this helper needs — satisfied by ProtocolManager. */
interface InvoiceDecoder {
  decodeInvoice(invoice: string): Promise<Partial<DecodedInvoice>>;
}

/** Read BOLT11 metadata even for historical or amountless invoices. */
export function decodeBolt11Locally(invoice: string | undefined): {
  paymentHash?: string;
  amount?: number;
  amountMsat?: number;
  amountExceedsSafeRange?: boolean;
  description?: string;
  /** Hex SHA-256 from the `h` field (NIP-57 zap invoices commit to the zap request here). */
  descriptionHash?: string;
  createdAt?: number;
  expiresAt?: number;
} {
  if (!invoice) return {};
  try {
    const payload = stripLightningScheme(invoice);
    const decoded = decodeBolt11Invoice(payload);
    if (!decoded) return {};
    // Read the original integer amount instead of converting fractional sats back to msat.
    const { amountMsat, amountMsatString, amountSatString } = decodeBolt11(payload);
    return {
      paymentHash: decoded.paymentHash,
      amount: amountSatString ? Number(amountSatString) : undefined,
      amountMsat,
      amountExceedsSafeRange: amountMsatString !== undefined && amountMsat === undefined,
      description: decoded.description,
      descriptionHash: bolt11DescriptionHash(payload),
      createdAt: decoded.timestamp,
      expiresAt: decoded.timestamp + (decoded.expiry ?? 3600),
    };
  } catch {
    // Adapter data is still useful when the local decoder cannot read this invoice.
    return {};
  }
}

/**
 * Decode an invoice via the active adapter, backfilling with a client-side
 * bolt11 decode when the adapter returns a stub (Spark and Arkade only echo
 * the raw string back). A real amount is what lets `reserveSpend` apply the
 * origin's spending allowance and the confirmation popup show sats instead
 * of "Amount unknown".
 */
export async function decodeInvoiceWithFallback(
  decoder: InvoiceDecoder,
  invoice: string,
): Promise<Partial<DecodedInvoice>> {
  let details: Partial<DecodedInvoice> = {};
  try {
    details = await decoder.decodeInvoice(invoice);
  } catch (error) {
    log.warn("[Background] Failed to decode invoice:", error);
  }
  // Stub adapters echo the raw invoice back as `destination`; showing it next
  // to the Invoice row is pure duplication, so drop it.
  if (details.destination && details.destination.trim() === invoice.trim()) {
    details = { ...details, destination: undefined };
  }
  if ((details.amountMsat || details.amount) && details.paymentHash && details.expiresAt) {
    return details;
  }
  const local = decodeBolt11Locally(invoice);
  if (!local.paymentHash) return details;
  const amountMsat = details.amountMsat || details.amount_msat || local.amountMsat;
  return {
    ...details,
    amount: details.amount || (amountMsat ? amountMsat / 1000 : local.amount),
    amountMsat,
    paymentHash: details.paymentHash || details.payment_hash || local.paymentHash,
    description: details.description || local.description,
    expiresAt: details.expiresAt || details.expires_at || local.expiresAt,
  };
}

/**
 * BOLT11 HRPs a wallet on `network` can pay, matched case-insensitively against
 * the names adapters report: the extension's account networks, bark's
 * `Bitcoin`/`Testnet`/`Signet`/`Regtest`, Arkade's `bitcoin`/`mutinynet`, and
 * spark-sdk's `MAINNET`/`REGTEST`/`LOCAL`. Undefined for any other name.
 * Signet includes `sb`: some signet nodes (RLN) issue `lnsb` invoices.
 */
export function bolt11HrpsForNetwork(
  network: string | undefined,
): readonly Bolt11Hrp[] | undefined {
  switch (network?.trim().toLowerCase()) {
    case "mainnet":
    case "bitcoin":
      return ["bc"];
    case "testnet":
    case "testnet4":
      return ["tb"];
    case "signet":
    case "mutinynet":
      return ["tb", "tbs", "sb"];
    case "regtest":
    case "local":
      return ["bcrt"];
    default:
      return undefined;
  }
}

/** BOLT11 field `h`, the 32-byte description hash: type 23, always 52 words. */
const BOLT11_DESCRIPTION_HASH_TAG = 23;
const BOLT11_DESCRIPTION_HASH_WORDS = 52;
/** Timestamp before the tagged fields; recoverable signature after them. */
const BOLT11_TIMESTAMP_WORDS = 7;
const BOLT11_SIGNATURE_WORDS = 104;

/**
 * Read the `h` field of a BOLT11 invoice as hex, or undefined when the
 * invoice has none (or does not decode). The bech32 checksum is verified.
 */
export function bolt11DescriptionHash(invoice: string): string | undefined {
  try {
    const { words } = bech32.decode(
      stripLightningScheme(invoice).toLowerCase() as `${string}1${string}`,
      false,
    );
    const end = words.length - BOLT11_SIGNATURE_WORDS;
    let i = BOLT11_TIMESTAMP_WORDS;
    while (i + 3 <= end) {
      const type = words[i];
      const length = words[i + 1] * 32 + words[i + 2];
      const start = i + 3;
      if (start + length > end) return undefined;
      // Readers skip an `h` field of the wrong length (BOLT11).
      if (type === BOLT11_DESCRIPTION_HASH_TAG && length === BOLT11_DESCRIPTION_HASH_WORDS) {
        const bytes = bech32.fromWordsUnsafe(words.slice(start, start + length));
        return bytes ? hex.encode(bytes.slice(0, 32)) : undefined;
      }
      i = start + length;
    }
  } catch {
    // Not a decodable BOLT11 string.
  }
  return undefined;
}

function stripLightningScheme(invoice: string): string {
  return invoice.trim().replace(/^(?:web\+)?lightning:/i, "");
}

/** True for a BOLT11 invoice string, with or without a `lightning:` scheme. */
export function isBolt11Invoice(invoice: string | undefined): boolean {
  return isBolt11Candidate(stripLightningScheme(invoice ?? ""));
}

/** The Bitcoin network a BOLT11 invoice's prefix names, for user-facing messages. */
export function bolt11InvoiceNetwork(invoice: string | undefined): string | undefined {
  const payload = stripLightningScheme(invoice ?? "").toLowerCase();
  if (!isBolt11Candidate(payload)) return undefined;
  if (payload.startsWith("lnbcrt")) return "regtest";
  if (payload.startsWith("lnbc")) return "mainnet";
  if (payload.startsWith("lntbs") || payload.startsWith("lnsb")) return "signet";
  if (payload.startsWith("lntb")) return "testnet";
  return undefined;
}

/** BOLT12 offers/invoices/refunds and LNURLs share the `ln` prefix but are not BOLT11. */
function isBolt11Candidate(payload: string): boolean {
  return /^ln/i.test(payload) && !/^(?:lno1|lni1|lnr1|lnurl)/i.test(payload);
}

/**
 * Reject a BOLT11 invoice that is not safe to put in front of the user or a
 * spending allowance: bad checksum/signature/structure, a network the paying
 * wallet is not on, or already expired. Strings that are not BOLT11 pass
 * through untouched. With `requireNetwork`, a missing or unrecognised wallet
 * network is itself a rejection. A validated BOLT11 returns the amount
 * encoded in its signed payload, independent of adapter rounding.
 */
export function assertPayableBolt11(
  invoice: string,
  options: { network?: string; requireNetwork?: boolean; nowUnixSeconds?: number } = {},
): { amountMsat?: number } | undefined {
  const payload = stripLightningScheme(invoice ?? "");
  if (!isBolt11Candidate(payload)) return;
  const allowedHrps = bolt11HrpsForNetwork(options.network);
  let amountMsat: string | undefined;
  try {
    const normalized = payload === payload.toUpperCase() ? payload.toLowerCase() : payload;
    amountMsat = validateBolt11Invoice(normalized, {
      allowedHrps,
      nowUnixSeconds: options.nowUnixSeconds,
    }).amountMsat;
  } catch (error) {
    if (isLightningPaymentError(error)) {
      if (error.code === "NETWORK_MISMATCH") {
        throw new Error(
          `Lightning invoice is for a different network than the wallet (${options.network})`,
          { cause: error },
        );
      }
      if (error.code === "INVOICE_EXPIRED") {
        throw new Error("Lightning invoice has expired", { cause: error });
      }
    }
    throw new Error("Invalid Lightning invoice", { cause: error });
  }
  if (amountMsat !== undefined && !Number.isSafeInteger(Number(amountMsat))) {
    throw new Error("Lightning invoice amount exceeds the supported millisatoshi range");
  }
  if (options.requireNetwork && !allowedHrps) {
    throw new Error(
      options.network
        ? `Lightning payments are not supported on wallet network ${options.network}`
        : "Could not determine the paying wallet's network",
    );
  }
  return { amountMsat: amountMsat === undefined ? undefined : Number(amountMsat) };
}

/** Asset-less RGB invoices accept the sender's selected asset. */
export const RGB_INVOICE_ASSET_MISMATCH =
  "Error: This invoice requests a different RGB asset. Use an invoice for the selected asset.";
export function rgbInvoiceAssetMismatch(
  invoiceAssetId: string | null | undefined,
  selectedAssetId: string,
): boolean {
  return Boolean(invoiceAssetId && selectedAssetId && invoiceAssetId !== selectedAssetId);
}
