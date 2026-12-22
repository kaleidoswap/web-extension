import { bech32 } from "@scure/base";

// Minimal BOLT-11 reader — extracts the description hash, description and
// amount in msat without pulling in a full decoder. We only need this for
// LNURL-pay metadata verification (LUD-06) and amount cross-checking.

/**
 * Read one tagged field's data words, or null when the invoice has no such
 * tag. Throws on a malformed bech32.
 */
function readTaggedField(invoice: string, wantedTag: number): number[] | null {
  const trimmed = stripLightningPrefix(invoice).toLowerCase().trim();
  // Bolt11 invoices can be up to ~2000 chars; lift the default bech32 limit.
  const decoded = bech32.decode(trimmed as `lnbc1${string}`, 5000);
  const words = decoded.words;
  // The signature is the trailing 104 words (520 bits = 65 bytes).
  const dataWords = words.slice(0, words.length - 104);
  // Timestamp = first 7 words (35 bits).
  let i = 7;
  while (i + 3 <= dataWords.length) {
    const tag = dataWords[i];
    const len = (dataWords[i + 1] << 5) | dataWords[i + 2];
    if (i + 3 + len > dataWords.length) break;
    if (tag === wantedTag) return dataWords.slice(i + 3, i + 3 + len);
    i += 3 + len;
  }
  return null;
}

/**
 * Extract the `h` (description hash) tagged field as a hex string, or null
 * if the invoice has no description hash. Throws on a malformed bech32.
 */
export function getInvoiceDescriptionHash(invoice: string): string | null {
  // `description_hash` — 52 words / 256 bits
  const words = readTaggedField(invoice, 23);
  if (!words) return null;
  const bytes = bech32.fromWords(words);
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Extract the `d` (plain description) tagged field as a UTF-8 string, or null
 * if the invoice has no description. Throws on a malformed bech32.
 */
export function getInvoiceDescription(invoice: string): string | null {
  const words = readTaggedField(invoice, 13);
  if (!words) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bech32.fromWords(words));
  } catch {
    return null;
  }
}

/**
 * Parse the amount encoded in the BOLT-11 HRP, in msat. Returns null when
 * the invoice has no encoded amount (open-ended invoice).
 */
export function getInvoiceAmountMsat(invoice: string): number | null {
  const trimmed = stripLightningPrefix(invoice).toLowerCase().trim();
  // HRP ends at the last '1' separator
  const sep = trimmed.lastIndexOf("1");
  if (sep < 0) throw new Error("Invalid BOLT-11 invoice");
  const hrp = trimmed.slice(0, sep);
  // hrp = "lnbc" | "lntb" | "lnbcrt" | "lnsb" | ... + optional amount + multiplier
  const m = hrp.match(/^ln(?:bcrt|bc|tb|sb|tbs)(\d+)([pnumPNUM])?$/);
  if (!m) return null;
  const value = BigInt(m[1]);
  const mult = (m[2] || "").toLowerCase();
  // BOLT-11 multipliers in btc → msat
  //   p = pico = 1e-12 btc = 0.0001 msat — only legal when amount % 10 === 0
  //   n = nano = 1e-9 btc  = 100 msat
  //   u = micro= 1e-6 btc  = 100_000 msat
  //   m = milli= 1e-3 btc  = 100_000_000 msat
  //   ''      = btc        = 100_000_000_000 msat
  let msat: bigint;
  switch (mult) {
    case "p":
      if (value % 10n !== 0n) throw new Error("BOLT-11 pico amount must be a multiple of 10");
      msat = value / 10n;
      break;
    case "n":
      msat = value * 100n;
      break;
    case "u":
      msat = value * 100_000n;
      break;
    case "m":
      msat = value * 100_000_000n;
      break;
    case "":
      msat = value * 100_000_000_000n;
      break;
    default:
      return null;
  }
  if (msat > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("BOLT-11 amount exceeds Number.MAX_SAFE_INTEGER");
  }
  return Number(msat);
}

function stripLightningPrefix(s: string): string {
  return s.toLowerCase().startsWith("lightning:") ? s.slice("lightning:".length) : s;
}
