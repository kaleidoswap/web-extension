/**
 * Bitcoin unit formatting utilities — implements bitcoin.design best practices.
 *
 * Supported units:
 *   'sats'    — satoshi with satcomma grouping (default for Lightning wallets)
 *   'BTC'     — 8-decimal BTC with satcomma grouping from the right
 *   'mBTC'    — millibitcoin (3-decimal)
 *   'btcOnly' — BIP-177 ₿-only integers (no decimals, no "sats" label)
 *   'fiat'    — local currency via btcPriceUSD
 */

export type BitcoinUnit = "sats" | "BTC" | "mBTC" | "btcOnly" | "fiat";
export type BitcoinAmount = number | bigint;

// Cycle order for tap-to-cycle: sats → BTC → USD → sats
// (₿-only / btcOnly and mBTC are excluded from the cycle;
//  they remain supported as settings-level preferences for existing stored values.)
export const UNIT_CYCLE: BitcoinUnit[] = ["sats", "BTC", "fiat"];

export function cycleUnit(current: BitcoinUnit): BitcoinUnit {
  const idx = UNIT_CYCLE.indexOf(current);
  if (idx === -1) return "sats";
  return UNIT_CYCLE[(idx + 1) % UNIT_CYCLE.length];
}

// ---------------------------------------------------------------------------
// Satcomma: group digits from the right-hand side of the decimal
// "0.000 250 00 bitcoin" — every 3 digits from the decimal point rightward
// ---------------------------------------------------------------------------
function satcommaFormat(sats: number, decimals: number, suffix: string, locale?: string): string {
  // Build the raw decimal string with fixed precision
  const raw = (sats / 1e8).toFixed(decimals); // e.g. "0.00025000"
  const [integer, frac] = raw.split(".");

  // Format the integer part with locale digit-group separators
  const intFormatted = parseInt(integer, 10).toLocaleString(locale ?? "en-US");

  // Strip all trailing zeros — show only significant digits
  const fracTrimmed = frac.replace(/0+$/, "");

  return fracTrimmed ? `${intFormatted}.${fracTrimmed} ${suffix}` : `${intFormatted} ${suffix}`;
}

function formatScaledBigInt(
  amount: bigint,
  decimals: number,
  suffix: string,
  locale?: string,
  minimumFractionDigits = 0,
): string {
  const negative = amount < 0n;
  const digits = (negative ? -amount : amount).toString().padStart(decimals + 1, "0");
  const wholeDigits = decimals === 0 ? digits : digits.slice(0, -decimals);
  const rawFraction = decimals === 0 ? "" : digits.slice(-decimals);
  const significantFraction = rawFraction.replace(/0+$/, "");
  const fraction = significantFraction.padEnd(minimumFractionDigits, "0");
  const whole = BigInt(wholeDigits).toLocaleString(locale ?? "en-US");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""} ${suffix}`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Format a satoshi amount as a human-readable string.
 * @param sats Amount in satoshis (integer)
 * @param unit Display unit
 * @param locale Optional BCP47 locale tag (defaults to browser locale)
 */
export function formatBitcoin(sats: BitcoinAmount, unit: BitcoinUnit, locale?: string): string {
  if (typeof sats === "bigint") {
    switch (unit) {
      case "sats":
        return `${sats.toLocaleString(locale ?? "en-US")} sats`;
      case "BTC":
        return formatScaledBigInt(sats, 8, "BTC", locale);
      case "mBTC":
        return formatScaledBigInt(sats, 5, "mBTC", locale, 2);
      case "btcOnly": {
        const absolute = sats < 0n ? -sats : sats;
        const sign = sats < 0n ? "-" : "";
        if (absolute >= 1_000_000n && absolute % 1_000_000n === 0n) {
          return `${sign}₿${(absolute / 1_000_000n).toLocaleString(locale ?? "en-US")}M`;
        }
        if (absolute >= 1_000n && absolute % 1_000n === 0n) {
          return `${sign}₿${(absolute / 1_000n).toLocaleString(locale ?? "en-US")}K`;
        }
        return `${sign}₿${absolute.toLocaleString(locale ?? "en-US")}`;
      }
      default:
        return `${sats.toLocaleString(locale ?? "en-US")} sats`;
    }
  }

  if (!isFinite(sats)) return `0 sats`;

  switch (unit) {
    case "sats": {
      return sats.toLocaleString(locale ?? "en-US") + " sats";
    }

    case "BTC": {
      // Up to 8 significant decimal places, trailing zeros stripped
      return satcommaFormat(sats, 8, "BTC", locale);
    }

    case "mBTC": {
      // millibitcoin — up to 5 decimal places
      const mbtc = sats / 1e5;
      const formatted = mbtc.toLocaleString(locale ?? "en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 5,
      });
      return `${formatted} mBTC`;
    }

    case "btcOnly": {
      // BIP-177: integer base-units prefixed with ₿
      if (sats >= 1_000_000) {
        const millions = sats / 1_000_000;
        if (Number.isInteger(millions)) {
          return `₿${millions.toLocaleString(locale ?? "en-US")}M`;
        }
      }
      if (sats >= 1_000) {
        const thousands = sats / 1_000;
        if (Number.isInteger(thousands)) {
          return `₿${thousands.toLocaleString(locale ?? "en-US")}K`;
        }
      }
      return `₿${sats.toLocaleString(locale ?? "en-US")}`;
    }

    default:
      return sats.toLocaleString(locale ?? "en-US") + " sats";
  }
}

/**
 * Format a satoshi amount as a fiat currency string.
 * Applies smart small-value rounding (bitcoin.design spec):
 *   - Values ≥ 1/100 of currency unit: standard 2 decimal places
 *   - Values < 1/100: show up to 4 significant digits, prefix with ~
 */
export function formatFiat(
  sats: BitcoinAmount,
  btcPriceUSD: number,
  currency: string = "USD",
  locale?: string,
): string {
  if (!btcPriceUSD || btcPriceUSD === 0) return "";

  const fiatValue = (Number(sats) / 1e8) * btcPriceUSD;

  try {
    const formatted = new Intl.NumberFormat(locale ?? undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(fiatValue);

    if (fiatValue > 0 && fiatValue < 0.005) {
      return formatSmallFiat(fiatValue, currency, locale);
    }

    return formatted;
  } catch {
    return `${currency} ${fiatValue.toFixed(2)}`;
  }
}

function formatSmallFiat(value: number, currency: string, locale?: string): string {
  const magnitude = Math.floor(Math.log10(value));
  const roundTo = -magnitude + 1;
  const rounded = parseFloat(value.toFixed(roundTo));

  try {
    const formatted = new Intl.NumberFormat(locale ?? undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: roundTo,
      maximumFractionDigits: roundTo,
    }).format(rounded);
    return `~${formatted}`;
  } catch {
    return `~${currency} ${rounded.toFixed(roundTo)}`;
  }
}

/**
 * Short label for a unit (used in UI tabs/buttons).
 */
export function unitLabel(unit: BitcoinUnit, currency: string = "USD"): string {
  switch (unit) {
    case "sats":
      return "sats";
    case "BTC":
      return "BTC";
    case "mBTC":
      return "mBTC";
    case "btcOnly":
      return "₿";
    case "fiat":
      return currency;
  }
}

/**
 * Split an already-formatted amount from its unit label.
 *
 * Callers that render the amount and its unit as separate elements (e.g. a big
 * balance beside a tap-to-cycle unit chip) need the bare number. Doing that with
 * a regex over the formatted string looks simple but silently fails on the fiat
 * unit, where the label is a currency CODE ("USD") while the string carries a
 * SYMBOL ("$57.43") — nothing matches, and the caller renders "$57.43 USD".
 * `formatSmallFiat`'s "~" prefix is another case a naive strip mangles.
 *
 * Returns the amount with its unit removed; the unit itself is `unitLabel()`.
 */
export function stripUnitLabel(
  formatted: string,
  unit: BitcoinUnit,
  currency: string = "USD",
  locale?: string,
): string {
  if (unit === "btcOnly") {
    // BIP-177 renders ₿ as a prefix.
    return formatted.replace(/^₿/u, "").trim();
  }

  if (unit === "fiat") {
    // Ask Intl what this locale/currency actually renders as, rather than
    // guessing: the symbol may lead or trail, and differs per locale.
    try {
      const symbol = new Intl.NumberFormat(locale ?? undefined, {
        style: "currency",
        currency,
      })
        .formatToParts(0)
        .find((part) => part.type === "currency")?.value;
      if (symbol) return formatted.replace(symbol, "").trim();
    } catch {
      // Unknown currency code — fall through to the suffix strip below, which
      // covers formatFiat's `${currency} ${value}` catch path.
    }
    return formatted.replace(currency, "").trim();
  }

  // sats / BTC / mBTC carry their label as a suffix.
  const label = unitLabel(unit, currency);
  return formatted.endsWith(label) ? formatted.slice(0, -label.length).trim() : formatted;
}
