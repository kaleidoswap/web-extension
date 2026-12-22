import { signingEvent } from "@/protocols/nostr/signing-event";
/**
 * Per-request-type parameter validation for the dApp `WEBAPP_REQUEST` surface.
 *
 * Lives at the message-router boundary so a malicious or buggy site can't
 * push malformed input into the funds-handling code paths. Each validator
 * is intentionally permissive on shape (we don't want to reject valid
 * dApp variants over a missing optional) but strict on dangerous fields:
 *
 *   - Type checks for invoice / address / asset id strings (must be string)
 *   - Length caps (32 KiB) — far above any legitimate Lightning invoice but
 *     well below an exhaustion attack
 *   - No NUL bytes / control chars in user-visible identifiers
 *   - Numeric fields: integers only, non-negative, below MAX_SAFE_INTEGER
 *
 * Throws `ValidationError` (a TypeError subclass) on failure — callers
 * should let it propagate; the bg message router serialises it back to
 * the dApp as a normal error response.
 */
import {
  isLocalNetworkHost,
  lnurlTargetHostname,
  LocalLnurlError,
  normalizeLnurlInput,
} from "@/lib/transfers/lnurl";
import { decodeCollectibleMedia, type RgbMediaPayload } from "@/protocols/rgb-l1/collectibles";

export class ValidationError extends TypeError {
  constructor(
    public readonly field: string,
    message: string,
  ) {
    super(`Invalid ${field}: ${message}`);
    this.name = "ValidationError";
  }
}

const MAX_STRING_BYTES = 32 * 1024; // 32 KiB — generous; longest real LN invoices are <2 KiB
const MAX_SAFE_SATS = 21_000_000 * 100_000_000; // total BTC supply in sats
// dApp-driven RGB sends spend on-chain BTC (anchor fee, witness output); keep
// both within what a real transfer needs.
export const MAX_DAPP_RGB_FEE_RATE = 1_000; // sat/vB, same cap as RGB_CREATE_UTXOS
export const MAX_DAPP_RGB_WITNESS_SATS = 100_000;
// eslint-disable-next-line no-control-regex
const HAS_CONTROL_CHARS = new RegExp("[\\x00-\\x08\\x0b-\\x1f\\x7f]");

function asString(field: string, value: unknown, opts?: { maxBytes?: number }): string {
  if (typeof value !== "string") {
    throw new ValidationError(field, "must be a string");
  }
  const max = opts?.maxBytes ?? MAX_STRING_BYTES;
  if (value.length > max) {
    throw new ValidationError(field, `exceeds ${max} chars`);
  }
  if (HAS_CONTROL_CHARS.test(value)) {
    throw new ValidationError(field, "contains control characters");
  }
  return value;
}

function asOptionalString(
  field: string,
  value: unknown,
  opts?: { maxBytes?: number },
): string | undefined {
  if (value === undefined || value === null) return undefined;
  return asString(field, value, opts);
}

function asNonNegativeInt(field: string, value: unknown, max = MAX_SAFE_SATS): number {
  if (typeof value === "string") {
    if (!/^\d+$/.test(value)) throw new ValidationError(field, "must be a non-negative integer");
    value = Number(value);
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ValidationError(field, "must be a finite number");
  }
  if (!Number.isInteger(value)) {
    throw new ValidationError(field, "must be an integer");
  }
  if (value < 0) {
    throw new ValidationError(field, "must be non-negative");
  }
  if (value > max) {
    throw new ValidationError(field, `exceeds maximum (${max})`);
  }
  return value;
}

/**
 * Validate that a string is actually an LNURL or Lightning address.
 *
 * `asString` alone would let `"not-a-lnurl"` through to the dispatcher, which
 * only discovers the problem after the unlock gate — so garbage from a page
 * raised a wallet-unlock prompt before anything had looked at it. Rejecting
 * here keeps that decision where the rest of the shape checks live: before any
 * prompt.
 *
 * Delegates to the canonical parser rather than re-deriving the accepted
 * shapes (bech32 `lnurl1…`, `lnurlp:`/`lnurlw:`/`lnurlc:`, https URLs, bare
 * domain paths, Lightning addresses), which would drift from the dispatcher.
 */
function asLnurl(field: string, value: unknown): string {
  const raw = asString(field, value);
  let hostname: string;
  try {
    normalizeLnurlInput(raw);
    hostname = lnurlTargetHostname(raw);
  } catch (error) {
    if (error instanceof LocalLnurlError) throw new ValidationError(field, error.message);
    throw new ValidationError(field, "must be an LNURL or Lightning address");
  }
  // The background fetches it, so a page must not point it at the user's own
  // machine or network.
  if (isLocalNetworkHost(hostname)) {
    throw new ValidationError(field, "must not point to a local or private network host");
  }
  return raw;
}

function asOptionalNonNegativeInt(field: string, value: unknown, max?: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  return asNonNegativeInt(field, value, max);
}

function asPositiveInt(field: string, value: unknown, max?: number): number {
  const parsed = asNonNegativeInt(field, value, max);
  if (parsed <= 0) {
    throw new ValidationError(field, "must be positive");
  }
  return parsed;
}

function asOptionalWitnessData(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("witness_data", "must be an object");
  }
  const w = value as Record<string, unknown>;
  asPositiveInt("witness_data.amount_sat", w.amount_sat, MAX_DAPP_RGB_WITNESS_SATS);
  asOptionalNonNegativeInt("witness_data.blinding", w.blinding, Number.MAX_SAFE_INTEGER);
}

/**
 * Validate the params bag for a webapp request type. Returns `void` —
 * validators throw on failure rather than producing a typed shape, since
 * the existing handlers already pull fields out of `params` directly.
 *
 * Unknown request types are a no-op: those are handled by the upstream
 * `VALID_WEBAPP_REQUEST_TYPES` allowlist in messages.ts, and we don't
 * want to double-error.
 */
export function validateWebappRequestParams(type: string, params: unknown): void {
  // No-arg requests are fine — nothing to validate.
  if (
    type === "ENABLE" ||
    type === "GET_NODE_INFO" ||
    type === "GET_INFO" ||
    type === "GET_ADDRESS" ||
    type === "GET_SUPPORTED_PROTOCOLS" ||
    type === "GET_ACTIVE_PROTOCOL" ||
    type === "GET_WALLET_STATE" ||
    type === "LIST_ASSETS" ||
    type === "LIST_CHANNELS" ||
    type === "LIST_PAYMENTS" ||
    type === "WEBLN_GET_INFO" ||
    type === "WEBLN_GET_BALANCE" ||
    type === "WEBBTC_GET_INFO" ||
    type === "WEBBTC_GET_ADDRESS" ||
    type === "RGB_GET_INFO" ||
    type === "RGB_GET_ADDRESS" ||
    type === "RGB_LIST_ASSETS" ||
    type === "RGB_SUBSCRIBE_EVENTS" ||
    type === "RGB_UNSUBSCRIBE_EVENTS" ||
    type === "RGB_IS_ENABLED"
  ) {
    return;
  }

  const p = (params ?? {}) as Record<string, unknown>;
  if (typeof p !== "object") {
    throw new ValidationError("params", "must be an object");
  }

  switch (type) {
    case "GET_BALANCE":
    case "GET_BTC_BALANCE":
      asOptionalString("assetId", p.assetId ?? p.asset_id);
      return;

    case "GET_ASSET_BALANCE":
    case "RGB_GET_ASSET_BALANCE":
      asString("assetId", p.assetId ?? p.asset_id);
      return;

    case "LIST_TRANSFERS":
    case "RGB_LIST_TRANSFERS":
      asOptionalString("assetId", p.assetId ?? p.asset_id);
      return;

    case "DECODE_INVOICE":
      asString("invoice", p.invoice);
      return;

    case "REQUEST_PAYMENT":
      asString("invoice", p.invoice);
      return;

    case "REQUEST_INVOICE":
      asOptionalNonNegativeInt("amtMsat", p.amtMsat);
      asOptionalString("assetId", p.assetId);
      asOptionalString("description", p.description, { maxBytes: 1024 });
      asOptionalNonNegativeInt("expirySec", p.expirySec, 60 * 60 * 24 * 30); // ≤30 d
      asOptionalNonNegativeInt("assetAmount", p.assetAmount, Number.MAX_SAFE_INTEGER);
      return;

    case "REQUEST_ASSET_SEND":
    case "SEND_ASSET": {
      asString("assetId", p.assetId ?? p.asset_id);
      asString("recipientId", p.recipientId ?? p.recipient_id ?? p.recipient);
      asOptionalString("invoice", p.invoice, { maxBytes: 4096 });

      // A page must not choose extension-origin network destinations separately
      // from the receiver's signed/encoded payment request. Invoice endpoints
      // are decoded, validated and disclosed by the background send handler.
      if (p.transportEndpoints !== undefined || p.transport_endpoints !== undefined) {
        throw new ValidationError("transportEndpoints", "must come from the RGB invoice");
      }

      const assignmentValue =
        typeof p.assignment === "object" &&
        p.assignment !== null &&
        (p.assignment as Record<string, unknown>).value !== undefined
          ? (p.assignment as Record<string, unknown>).value
          : undefined;

      // Exactly one of amount / assignment.value must be authoritative.
      // Both may be present only when they carry the same number — a dApp
      // that supplies amount: 1, assignment.value: 1_000_000 would reserve 1
      // unit via the allowance gate but send 1_000_000 via the SDK. Reject
      // any mismatch before reaching funds-handling code.
      if (p.amount !== undefined && assignmentValue !== undefined) {
        const a = asNonNegativeInt("amount", p.amount, Number.MAX_SAFE_INTEGER);
        const b = asNonNegativeInt("assignment.value", assignmentValue, Number.MAX_SAFE_INTEGER);
        if (a !== b) {
          throw new ValidationError(
            "amount",
            "amount and assignment.value must be equal when both are provided",
          );
        }
      } else if (p.amount !== undefined) {
        asNonNegativeInt("amount", p.amount, Number.MAX_SAFE_INTEGER);
      } else if (assignmentValue !== undefined) {
        asNonNegativeInt("assignment.value", assignmentValue, Number.MAX_SAFE_INTEGER);
      } else {
        throw new ValidationError("amount", "amount or assignment.value is required");
      }
      asOptionalNonNegativeInt("feeRate", p.feeRate ?? p.fee_rate, MAX_DAPP_RGB_FEE_RATE);
      asOptionalWitnessData(p.witness_data);
      return;
    }

    case "CREATE_RGB_INVOICE": {
      // Optional: no asset id asks for an invoice that accepts any asset.
      const assetId = asOptionalString("assetId", p.assetId ?? p.asset_id, { maxBytes: 256 });
      if (assetId && !/^rgb:\S+$/.test(assetId)) {
        throw new ValidationError("assetId", "must be an RGB contract id (rgb:…)");
      }
      asOptionalNonNegativeInt("amount", p.amount, Number.MAX_SAFE_INTEGER);
      asOptionalNonNegativeInt("durationSeconds", p.durationSeconds, 60 * 60 * 24 * 30); // ≤30 d
      asOptionalNonNegativeInt("minConfirmations", p.minConfirmations, 100);
      if (p.witness !== undefined && typeof p.witness !== "boolean") {
        throw new ValidationError("witness", "must be a boolean");
      }
      return;
    }

    case "RGB_REFRESH": {
      const assetId = asOptionalString("assetId", p.assetId, { maxBytes: 256 });
      if (assetId && !/^rgb:\S+$/.test(assetId)) {
        throw new ValidationError("assetId", "must be an RGB contract id (rgb:…)");
      }
      return;
    }

    case "RGB_GET_ASSET_METADATA": {
      const assetId = asString("assetId", p.assetId, { maxBytes: 256 });
      if (!/^rgb:\S+$/.test(assetId)) {
        throw new ValidationError("assetId", "must be an RGB contract id (rgb:…)");
      }
      return;
    }

    case "RGB_CANCEL_RECEIVE": {
      const recipientId = asString("recipientId", p.recipientId, { maxBytes: 256 });
      if (!/^[A-Za-z0-9:_.~-]+$/.test(recipientId)) {
        throw new ValidationError("recipientId", "must be an RGB recipient id");
      }
      return;
    }

    case "RGB_SIGN_MESSAGE": {
      const message = asString("message", p.message, { maxBytes: 1024 });
      if (!message.length) throw new ValidationError("message", "must not be empty");
      // UTF-8 encoding would replace a lone surrogate, so the signed bytes
      // would differ from the message shown.
      if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(message)) {
        throw new ValidationError("message", "contains an unpaired surrogate");
      }
      return;
    }

    case "RGB_SIGN_PSBT": {
      const psbt = asString("psbt", p.psbt, { maxBytes: 1024 * 1024 });
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(psbt)) {
        throw new ValidationError("psbt", "must be a base64-encoded PSBT");
      }
      if (p.finalize !== undefined && typeof p.finalize !== "boolean") {
        throw new ValidationError("finalize", "must be a boolean");
      }
      return;
    }

    case "RGB_CREATE_UTXOS":
      // Spends on-chain BTC: keep a page from asking for a wallet-draining batch.
      if (p.num !== undefined) asPositiveInt("num", p.num, 20);
      if (p.size !== undefined) {
        const size = asPositiveInt("size", p.size, 1_000_000);
        if (size < 1000) throw new ValidationError("size", "must be at least 1000 sats");
      }
      if (p.feeRate !== undefined) {
        if (typeof p.feeRate !== "number" || !Number.isFinite(p.feeRate) || p.feeRate <= 0) {
          throw new ValidationError("feeRate", "must be a positive number");
        }
        if (p.feeRate > 1000) throw new ValidationError("feeRate", "exceeds 1000");
      }
      return;

    case "PAY_RGB_INVOICE":
      asString("invoice", p.invoice);
      asOptionalNonNegativeInt("feeRate", p.feeRate ?? p.fee_rate, MAX_DAPP_RGB_FEE_RATE);
      return;

    case "RGB_LN_MAKE_INVOICE":
      asString("assetId", p.assetId ?? p.asset_id);
      asOptionalNonNegativeInt("assetAmount", p.assetAmount, Number.MAX_SAFE_INTEGER);
      asOptionalNonNegativeInt("amountSats", p.amountSats);
      asOptionalString("description", p.description, { maxBytes: 1024 });
      asOptionalNonNegativeInt("expirySeconds", p.expirySeconds, 60 * 60 * 24 * 30); // ≤30 d
      return;

    case "RGB_LN_PAY_INVOICE":
      asString("invoice", p.invoice);
      return;

    case "RGB_ISSUE_ASSET": {
      const schema = asString("schema", p.schema, { maxBytes: 8 }).toLowerCase();
      if (schema !== "nia" && schema !== "uda" && schema !== "cfa") {
        throw new ValidationError("schema", "must be 'nia', 'uda' or 'cfa'");
      }
      // rgb-lib limits: ticker 1–8 uppercase ASCII / digits, name 1–32 chars,
      // precision 0–18. Enforce here so garbage never reaches the popup.
      // A CFA has no ticker; a UDA is one token, so it takes no amounts.
      if (schema !== "cfa") {
        const ticker = asString("ticker", p.ticker, { maxBytes: 8 });
        if (!/^[A-Z][A-Z0-9]{0,7}$/.test(ticker)) {
          throw new ValidationError("ticker", "must be 1-8 uppercase letters/digits");
        }
      }
      const name = asString("name", p.name, { maxBytes: 32 });
      if (name.length === 0) {
        throw new ValidationError("name", "must not be empty");
      }
      if (schema !== "uda") {
        asNonNegativeInt("precision", p.precision, 18);
        if (!Array.isArray(p.amounts) || p.amounts.length === 0) {
          throw new ValidationError("amounts", "must be a non-empty array");
        }
        if (p.amounts.length > 16) {
          throw new ValidationError("amounts", "too many issuance allocations (max 16)");
        }
        for (const amount of p.amounts) {
          asPositiveInt("amounts[]", amount, Number.MAX_SAFE_INTEGER);
        }
      }
      if (schema === "nia") return;
      asOptionalString("details", p.details ?? undefined, { maxBytes: 4096 });
      try {
        decodeCollectibleMedia({
          schema,
          media: (p.media ?? null) as RgbMediaPayload | null,
          attachments: (p.attachments ?? []) as RgbMediaPayload[],
        });
      } catch (e) {
        throw new ValidationError("media", e instanceof Error ? e.message : String(e));
      }
      return;
    }

    case "RGB_GET_TRANSFER_STATUS":
      asString("transferId", p.transferId, { maxBytes: 256 });
      asOptionalString("assetId", p.assetId ?? p.asset_id);
      return;

    case "RGB_DECODE_INVOICE":
      asString("invoice", p.invoice);
      return;

    case "RGB_BURN_ASSET": {
      const allowed = [
        "network",
        "assetId",
        "amount",
        "burnDestination",
        "feeRate",
        "minConfirmations",
      ];
      const extra = Object.keys(p).find((k) => !allowed.includes(k));
      if (extra) throw new ValidationError(extra, "is not a burnAsset argument");
      asString("network", p.network, { maxBytes: 32 });
      const assetId = asString("assetId", p.assetId, { maxBytes: 256 });
      if (!/^rgb:\S+$/.test(assetId))
        throw new ValidationError("assetId", "must be an RGB contract id (rgb:…)");
      const amount = asString("amount", p.amount, { maxBytes: 20 });
      if (!/^[1-9][0-9]*$/.test(amount) || BigInt(amount) > 18446744073709551615n) {
        throw new ValidationError("amount", "must be a positive u64 decimal string");
      }
      if (!p.burnDestination || typeof p.burnDestination !== "object") {
        throw new ValidationError("burnDestination", "is required");
      }
      if (p.feeRate !== undefined) {
        if (typeof p.feeRate !== "number" || !Number.isFinite(p.feeRate) || p.feeRate <= 0) {
          throw new ValidationError("feeRate", "must be a positive number");
        }
        if (p.feeRate > 1000) throw new ValidationError("feeRate", "exceeds 1000");
      }
      if (p.minConfirmations !== undefined)
        asPositiveInt("minConfirmations", p.minConfirmations, 255);
      return;
    }

    case "RGB_GET_CONSIGNMENT": {
      const extra = Object.keys(p).find((k) => k !== "assetId" && k !== "txid");
      if (extra) throw new ValidationError(extra, "is not a getConsignment argument");
      const assetId = asString("assetId", p.assetId, { maxBytes: 256 });
      if (!/^rgb:\S+$/.test(assetId))
        throw new ValidationError("assetId", "must be an RGB contract id (rgb:…)");
      if (!/^[0-9a-fA-F]{64}$/.test(asString("txid", p.txid, { maxBytes: 64 }))) {
        throw new ValidationError("txid", "must be a 64-character hex transaction id");
      }
      return;
    }

    // Only the invoice: a recipient id or caller-supplied mint terms must not
    // stand in for it.
    case "RGB_GET_RECEIVED_MINT": {
      const extra = Object.keys(p).find((k) => k !== "invoice");
      if (extra) throw new ValidationError(extra, "is not a getReceivedMint argument");
      const invoice = asString("invoice", p.invoice, { maxBytes: 4096 });
      if (!/^rgb:\S+$/.test(invoice))
        throw new ValidationError("invoice", "must be an RGB invoice");
      return;
    }

    case "WEBLN_SEND_PAYMENT":
      asString("paymentRequest", p.paymentRequest);
      return;

    case "WEBLN_MAKE_INVOICE":
      asOptionalNonNegativeInt("amount", p.amount);
      asOptionalString("defaultMemo", p.defaultMemo, { maxBytes: 1024 });
      asOptionalNonNegativeInt("minimumAmount", p.minimumAmount);
      asOptionalNonNegativeInt("maximumAmount", p.maximumAmount);
      return;

    case "SIGN_MESSAGE":
    case "WEBLN_SIGN_MESSAGE":
      asString("message", p.message, { maxBytes: 1024 });
      return;

    case "VERIFY_MESSAGE":
    case "WEBLN_VERIFY_MESSAGE":
      asString("signature", p.signature);
      asString("message", p.message, { maxBytes: 1024 });
      asOptionalString("pubkey", p.pubkey, { maxBytes: 66 });
      return;

    case "WEBLN_REQUEST":
      asString("method", p.method, { maxBytes: 64 });
      return;

    case "WEBLN_KEYSEND":
      if (
        !/^(02|03)[0-9a-fA-F]{64}$/.test(asString("destination", p.destination, { maxBytes: 66 }))
      ) {
        throw new ValidationError("destination", "must be a compressed secp256k1 pubkey");
      }
      asPositiveInt("amount", p.amount);
      if (p.customRecords !== undefined) {
        if (
          typeof p.customRecords !== "object" ||
          p.customRecords === null ||
          Array.isArray(p.customRecords)
        ) {
          throw new ValidationError("customRecords", "must be an object when provided");
        }
      }
      return;

    case "WEBLN_LNURL_PAY":
    case "LNURL_PAY":
    case "WEBLN_LNURL":
      asLnurl("lnurl", p.lnurl);
      asOptionalNonNegativeInt("amount", p.amount);
      asOptionalString("comment", p.comment, { maxBytes: 1024 });
      return;

    case "LNURL_AUTH":
      asLnurl("lnurl", p.lnurl);
      return;

    case "LNURL_WITHDRAW":
      asLnurl("lnurl", p.lnurl);
      asOptionalNonNegativeInt("amount", p.amount);
      return;

    case "LNURL_CHANNEL":
      asLnurl("lnurl", p.lnurl);
      return;

    case "WEBBTC_SIGN_PSBT":
      asString("psbt", p.psbt);
      if (
        p.signInputs !== undefined &&
        !(
          Array.isArray(p.signInputs) &&
          p.signInputs.length > 0 &&
          p.signInputs.every((i) => Number.isInteger(i) && (i as number) >= 0)
        )
      ) {
        throw new ValidationError("signInputs", "must be a non-empty list of input indexes");
      }
      return;

    case "WEBBTC_SIGN_MESSAGE":
      asString("message", p.message, { maxBytes: 8 * 1024 });
      asOptionalString("address", p.address, { maxBytes: 130 });
      return;

    case "WEBBTC_FINALIZE_PSBT":
      asString("psbt", p.psbt);
      return;

    case "BITCOINWALLET_CONNECT":
    case "BITCOINWALLET_GET_ACCOUNTS":
    case "BITCOINWALLET_GET_PUBLIC_KEY":
      return;

    case "BITCOINWALLET_SIGN_MESSAGE": {
      asString("message", p.message, { maxBytes: 8 * 1024 });
      asOptionalString("address", p.address, { maxBytes: 130 });
      if (p.type !== undefined && p.type !== "ecdsa" && p.type !== "bip322-simple") {
        throw new ValidationError("type", "must be 'ecdsa' or 'bip322-simple'");
      }
      return;
    }

    case "BITCOINWALLET_SIGN_PSBT":
    case "BITCOINWALLET_PUSH_PSBT":
      asString("psbt", p.psbt);
      return;

    case "BITCOINWALLET_SEND_BITCOIN":
      asString("address", p.address);
      asPositiveInt("amount", p.amount);
      return;

    case "WEBBTC_BROADCAST_TX": {
      const txHex = asString("txHex", p.txHex ?? p.tx ?? p.hex);
      if (!/^[0-9a-fA-F]+$/.test(txHex) || txHex.length % 2 !== 0) {
        throw new ValidationError("txHex", "must be even-length hex");
      }
      return;
    }

    case "WEBBTC_SEND_PAYMENT":
      asString("paymentRequest", p.paymentRequest);
      return;

    case "WEBBTC_SEND_TRANSACTION":
      asString("address", p.address);
      asNonNegativeInt("amount", p.amount);
      return;

    case "NOSTR_GET_PUBLIC_KEY":
    case "NOSTR_GET_RELAYS":
      return;

    case "NOSTR_SIGN_EVENT": {
      const event = p.event;
      if (typeof event !== "object" || event === null) {
        throw new ValidationError("event", "must be an object");
      }
      const e = event as Record<string, unknown>;
      asString("event.content", e.content, { maxBytes: 64 * 1024 });
      try {
        signingEvent(e);
      } catch {
        throw new ValidationError("event", "invalid Nostr fields or tags");
      }
      return;
    }

    case "NOSTR_SIGN_SCHNORR": {
      // Exactly one of `sigHash` (pre-hashed 32-byte hex) or `message`
      // (plaintext to SHA-256) must be supplied.
      const hasSigHash = p.sigHash !== undefined;
      const hasMessage = p.message !== undefined;
      if (hasSigHash === hasMessage) {
        throw new ValidationError("sigHash", "provide exactly one of sigHash or message");
      }
      if (hasSigHash) {
        const sigHash = asString("sigHash", p.sigHash, { maxBytes: 64 });
        if (!/^[0-9a-fA-F]{64}$/.test(sigHash)) {
          throw new ValidationError("sigHash", "must be 32 bytes (64 hex chars)");
        }
      } else {
        asString("message", p.message, { maxBytes: 64 * 1024 });
      }
      return;
    }

    case "NOSTR_NIP04_ENCRYPT":
    case "NOSTR_NIP44_ENCRYPT": {
      const pubkey = asString("pubkey", p.pubkey, { maxBytes: 64 });
      if (!/^[0-9a-fA-F]{64}$/.test(pubkey)) {
        throw new ValidationError("pubkey", "must be 64 hex chars");
      }
      asString("plaintext", p.plaintext, { maxBytes: 64 * 1024 });
      return;
    }

    case "NOSTR_NIP04_DECRYPT":
    case "NOSTR_NIP44_DECRYPT": {
      const pubkey = asString("pubkey", p.pubkey, { maxBytes: 64 });
      if (!/^[0-9a-fA-F]{64}$/.test(pubkey)) {
        throw new ValidationError("pubkey", "must be 64 hex chars");
      }
      asString("ciphertext", p.ciphertext, { maxBytes: 64 * 1024 });
      return;
    }

    default:
      // Unknown types pass through; the outer allowlist will reject them.
      return;
  }
}
