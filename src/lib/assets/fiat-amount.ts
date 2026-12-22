/**
 * Fiat <-> satoshi conversion for AMOUNT ENTRY (not display).
 *
 * `bitcoin-units.ts` formats a sat amount for reading — it emits currency
 * symbols, "~" prefixes and locale grouping. An input field needs the inverse:
 * a bare decimal the user can keep typing into, and a sat value the rest of the
 * send flow can treat exactly like a typed sat amount. Sats stay the canonical
 * value everywhere downstream (validation, review, execution); fiat only ever
 * exists as the text in the box.
 */

/** Fiat decimals accepted in the input. Sub-cent entry is meaningless here. */
export const FIAT_ENTRY_DECIMALS = 2;

/**
 * Sanitize a keystroke into a fiat amount string.
 *
 * Keeps the raw text (rather than reformatting it) so the caret doesn't jump
 * while typing: grouping separators are dropped, a second decimal point is
 * folded away, and the fraction is clamped to cents.
 */
export function sanitizeFiatInput(value: string): string {
  const cleaned = value.replace(/[^\d.,]/g, "").replace(/,/g, "");
  const [whole, ...rest] = cleaned.split(".");
  if (rest.length === 0) return whole;
  return `${whole}.${rest.join("").slice(0, FIAT_ENTRY_DECIMALS)}`;
}

/**
 * Convert typed fiat into satoshis at `btcPrice` (price of 1 BTC in that same
 * currency). Returns 0 for anything unparseable or a missing price, so callers
 * can feed the result straight into the existing "amount <= 0" guards.
 */
export function fiatToSats(fiatText: string, btcPrice: number): number {
  if (!(btcPrice > 0)) return 0;
  const parsed = parseFloat(fiatText.replace(/,/g, ""));
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.round((parsed / btcPrice) * 1e8);
}

/**
 * Convert satoshis back to the text shown in the fiat input — plain digits with
 * a decimal point, no symbol and no grouping, so re-parsing it round-trips.
 */
export function satsToFiatInput(sats: number, btcPrice: number): string {
  if (!(btcPrice > 0) || !Number.isFinite(sats) || sats <= 0) return "";
  return ((sats / 1e8) * btcPrice).toFixed(FIAT_ENTRY_DECIMALS);
}

/**
 * Fiat amount formatted for the read-only "Available" row: grouped, two
 * decimals, still symbol-free (the row renders the currency code beside it).
 */
export function formatFiatBalance(sats: number, btcPrice: number): string {
  if (!(btcPrice > 0) || !Number.isFinite(sats) || sats <= 0) return "0.00";
  return ((sats / 1e8) * btcPrice).toLocaleString("en-US", {
    minimumFractionDigits: FIAT_ENTRY_DECIMALS,
    maximumFractionDigits: FIAT_ENTRY_DECIMALS,
  });
}

const SATS_PER_BTC = 100_000_000;

/** Typed BTC text: digits and one dot, at most 8 decimals (one sat). */
export function sanitizeBtcInput(value: string): string {
  const cleaned = value.replace(/,/g, ".").replace(/[^\d.]/g, "");
  const [whole, ...rest] = cleaned.split(".");
  if (rest.length === 0) return whole;
  return `${whole}.${rest.join("").slice(0, 8)}`;
}

/** Whole sats for a typed BTC amount, without floating-point drift. */
export function btcToSats(btcText: string): number {
  const [whole = "", fraction = ""] = sanitizeBtcInput(btcText).split(".");
  if (!whole && !fraction) return 0;
  return Number(whole || "0") * SATS_PER_BTC + Number(fraction.padEnd(8, "0"));
}

/** A sat amount as BTC text for the input: no trailing zeros, no grouping. */
export function satsToBtcInput(sats: number): string {
  if (!Number.isFinite(sats) || sats <= 0) return "";
  const whole = Math.floor(sats / SATS_PER_BTC);
  const fraction = String(Math.round(sats % SATS_PER_BTC))
    .padStart(8, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}
