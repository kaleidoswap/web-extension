/**
 * Sensitive-data redaction.
 *
 * Used by both the logger (to scrub args before they hit the ring buffer or
 * dev console) and the diagnostics exporter (belt and suspenders — anything
 * that did slip past the logger gets caught at export time).
 *
 * Patterns are aggressive on purpose: a false positive turns into a noisy
 * `<REDACTED-…>` marker, while a false negative could leak funds-controlling
 * material. We accept the noise.
 */

const PATTERNS: Array<[RegExp, string]> = [
  // BIP21 / Bitcoin addresses (mainnet / testnet / signet / regtest)
  [/\bbc1[ac-hj-np-z02-9]{20,}\b/gi, "bc1…<REDACTED>"],
  [/\btb1[ac-hj-np-z02-9]{20,}\b/gi, "tb1…<REDACTED>"],
  [/\bbcrt1[ac-hj-np-z02-9]{20,}\b/gi, "bcrt1…<REDACTED>"],
  // Lightning invoices
  [/\blnbc[a-z0-9]{20,}\b/gi, "lnbc…<REDACTED>"],
  [/\blntb[a-z0-9]{20,}\b/gi, "lntb…<REDACTED>"],
  [/\blnbcrt[a-z0-9]{20,}\b/gi, "lnbcrt…<REDACTED>"],
  // Spark addresses
  [/\bsp1[a-z0-9]{20,}\b/gi, "sp1…<REDACTED>"],
  [/\bspark(?:rt|t)?1[a-z0-9]{20,}\b/gi, "spark1…<REDACTED>"],
  // Liquid addresses (mainnet / testnet / regtest)
  [/\b(?:lq|tlq|el)1[ac-hj-np-z02-9]{20,}\b/gi, "lq1…<REDACTED>"],
  // Arkade / RGB invoices (best-effort)
  [/\bark1[a-z0-9]{20,}\b/gi, "ark1…<REDACTED>"],
  [/\brgb:[A-Za-z0-9$+!*'(),/:.\-_]{20,}/g, "rgb:<REDACTED>"],
  // Nostr secret keys (bech32 nsec) — funds-adjacent identity material that is
  // too short / wrong alphabet for the hex/base64 catch-alls below.
  [/\bnsec1[ac-hj-np-z02-9]{20,}\b/gi, "nsec1…<REDACTED>"],
  // Nostr Wallet Connect URIs — carry the client secret in the query string.
  [/\bnostr\+walletconnect:\/\/[^\s'"]+/gi, "nostr+walletconnect://<REDACTED>"],
  // BIP32 extended PRIVATE keys (xprv/yprv/zprv + testnet tprv/uprv/vprv).
  [/\b[xyz]prv[1-9A-HJ-NP-Za-km-z]{50,}\b/g, "<REDACTED-XPRV>"],
  [/\b[tuv]prv[1-9A-HJ-NP-Za-km-z]{50,}\b/g, "<REDACTED-XPRV>"],
  // WIF-encoded private keys (base58, mainnet '5/K/L', testnet '9/c'). Bounded
  // length keeps this from matching arbitrary base58 the longer blobs catch.
  [/\b[5KLc9][1-9A-HJ-NP-Za-km-z]{50,51}\b/g, "<REDACTED-WIF>"],
  // JSON Web Tokens (node and API credentials)
  [/\beyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]*)?/g, "<REDACTED-JWT>"],
  // Long base64 blobs (encrypted payloads)
  [/\b[A-Za-z0-9+/]{80,}={0,2}\b/g, "<REDACTED-B64>"],
];

// Hex of 64+ chars is redacted unless it is clearly public: labelled as a
// txid / hash / pubkey / id, a `txid:vout` outpoint, or a compressed pubkey.
// An unlabelled 32-byte value may be a private key, so it stays redacted.
const HEX_PATTERN =
  /([A-Za-z_]*(?:txid|pubkey|node_?id|channel_?id|asset_?id|outpoint)|\b(?:tx|tx_?hash|payment_?hash|block_?hash))?(["']?\s*[:=]?\s*["']?)\b([a-f0-9]{64,})\b(:\d+)?/gi;

/** Field names whose 32-byte hex value is public (see HEX_PATTERN). */
const PUBLIC_HEX_KEY =
  /(txid|pubkey|node_?id|channel_?id|asset_?id|outpoint|^tx|tx_?hash|payment_?hash|block_?hash)$/i;

function redactHex(input: string): string {
  return input.replace(
    HEX_PATTERN,
    (match, label: string | undefined, sep: string, hex: string, vout: string | undefined) => {
      const publicShape =
        (hex.length === 64 && (label || vout)) || (hex.length === 66 && /^0[23]/.test(hex));
      if (publicShape) return match;
      return `${label ?? ""}${sep}<REDACTED-HEX>${vout ?? ""}`;
    },
  );
}

const MNEMONIC_PATTERN = /\b(?:[a-z]{3,8})(?:\s+[a-z]{3,8}){11,}\b/g;
const URL_WITH_CREDS_PATTERN = /\b(?:https?|wss?):\/\/[^\s'"]+/gi;

function sanitizeUrls(input: string): string {
  return input.replace(URL_WITH_CREDS_PATTERN, (candidate) => {
    try {
      const url = new URL(candidate);
      url.username = "";
      url.password = "";
      url.search = "";
      url.hash = "";
      return `${url.origin}${url.pathname}`;
    } catch {
      return candidate;
    }
  });
}

/**
 * Replace funds-sensitive substrings in `input` with short markers.
 * Idempotent — already-redacted strings pass through unchanged.
 */
export function redactSensitive(input: string): string {
  let out = redactHex(sanitizeUrls(input));
  // Older session logs and error messages may already contain serialized
  // objects. A raw secret field can contain another object or an array, so
  // omit the whole line instead of trying to guess where that value ends.
  for (const field of out.matchAll(/"([\w.-]+)\\*"\s*:\s*/g)) {
    const valueStart = field.index! + field[0].length;
    if (
      isSecretKey(field[1]) &&
      !out.startsWith('"<REDACTED>"', valueStart) &&
      !out.startsWith('"<REDACTED-HEX>"', valueStart)
    ) {
      return "<REDACTED>";
    }
  }
  for (const [re, replacement] of PATTERNS) {
    out = out.replace(re, replacement);
  }
  // 12+ consecutive lowercase 3-8 char words → BIP39 mnemonic heuristic.
  out = out.replace(MNEMONIC_PATTERN, "<REDACTED-WORDS>");
  return out;
}

/**
 * Apply redaction to an arbitrary value before logging or serialization.
 * Strings are redacted directly; objects are walked shallow-then-deep with
 * a depth limit so a circular reference can't blow the stack.
 */
export function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactSensitive(value);
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (depth > 4) return "<REDACTED>";
  if (value instanceof Error) {
    // Errors get JSON-stringified by callers; redact their message + stack.
    const e = value as Error;
    const clone = new Error(redactSensitive(e.message));
    clone.name = redactSensitive(e.name);
    if (e.stack) clone.stack = redactSensitive(e.stack);
    return clone;
  }
  if (Array.isArray(value)) {
    return value.map((v) => redactValue(v, depth + 1));
  }
  // Plain object: shallow-clone with redacted leaves. Drop keys that match
  // known-secret names outright (defense-in-depth — these should never be
  // logged in the first place, but if they ever are, they don't make it
  // to the ring buffer or the dev console).
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isSecretKey(k)) {
      out[k] = "<REDACTED>";
      continue;
    }
    if (typeof v === "string" && PUBLIC_HEX_KEY.test(k) && /^[a-f0-9]{64}$/i.test(v)) {
      out[k] = v;
      continue;
    }
    out[k] = redactValue(v, depth + 1);
  }
  return out;
}

// Matched against the field name lowercased with separators removed, so
// `seedPhrase`, `private_key` and `NOSTR-SECRET` are all caught.
const SECRET_KEY_PARTS = [
  "mnemonic",
  "password",
  "passphrase",
  "seed",
  "privkey",
  "privatekey",
  "secret",
  "xpriv",
  "xprv",
  "nsec",
  "nwcuri",
  "connectionuri",
  "encryptionkey",
  "sessionkey",
  "preimage",
  "macaroon",
  "tlscert",
  "certificate",
];
const SECRET_KEY_EXACT = new Set([
  "wif",
  "cert",
  "apikey",
  "accesskey",
  "authorization",
  "accesstoken",
  "refreshtoken",
  "jwt",
]);

function isSecretKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    SECRET_KEY_EXACT.has(normalized) || SECRET_KEY_PARTS.some((part) => normalized.includes(part))
  );
}
