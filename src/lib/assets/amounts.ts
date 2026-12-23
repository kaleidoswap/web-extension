import { BTC_ASSET_ID } from "@/types/wallet";

export interface AssetAmountMetadata {
  asset_id: string;
  precision?: number | null;
}

export function getAssetPrecisionForId(
  assets: AssetAmountMetadata[],
  assetId: string,
  fallbackPrecision = 0,
): number {
  if (assetId === BTC_ASSET_ID) return 0;
  const asset = assets.find((candidate) => candidate.asset_id === assetId);
  return asset?.precision ?? fallbackPrecision;
}

/**
 * The precision recorded for an asset, or null when the wallet has no metadata
 * for it. Unlike {@link getAssetPrecisionForId} there is no fallback: a caller
 * that must not guess the unit of an amount fails closed on null.
 */
export function findAssetPrecision(assets: AssetAmountMetadata[], assetId: string): number | null {
  if (assetId === BTC_ASSET_ID) return 0;
  const asset = assets.find((candidate) => candidate.asset_id === assetId);
  return typeof asset?.precision === "number" ? asset.precision : null;
}

/**
 * An exact decimal string ("2", "0.5", "1.000001") in whole units of an asset
 * with `precision` decimals, as an integer count of its smallest unit. Null
 * when the text is not a plain decimal, carries more decimals than the asset
 * has, or does not fit a safe integer — never rounded, never guessed.
 */
export function decimalToBaseUnits(text: string, precision: number): number | null {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text.trim());
  if (!match || !Number.isInteger(precision) || precision < 0) return null;
  const [, whole, fraction = ""] = match;
  if (fraction.length > precision) return null;
  const digits = (whole + fraction).replace(/^0+/, "");
  if (!digits) return 0;
  const zeros = precision - fraction.length;
  if (digits.length + zeros > String(Number.MAX_SAFE_INTEGER).length) return null;
  const units = BigInt(digits + "0".repeat(zeros));
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(units);
}

/** Format a smallest-unit integer string as a human-readable decimal. */
export function formatSmallUnits(raw: string, decimals: number, fixedFraction = false): string {
  if (!/^-?\d+$/.test(raw) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    return "Amount unavailable";
  }

  const units = BigInt(raw);
  const divisor = 10n ** BigInt(decimals);
  const absolute = units < 0n ? -units : units;
  const whole = absolute / divisor;
  const digits = decimals > 0 ? (absolute % divisor).toString().padStart(decimals, "0") : "";
  const fraction = fixedFraction ? digits : digits.replace(/0+$/, "");

  return `${units < 0n ? "-" : ""}${whole.toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}`;
}

export function formatRawAmount(
  rawAmount: number,
  precision: number,
  fixedFraction = false,
): string {
  if (precision <= 0) return Math.round(rawAmount).toLocaleString("en-US");
  if (Number.isSafeInteger(rawAmount) && precision <= 255) {
    return formatSmallUnits(String(rawAmount), precision, fixedFraction);
  }
  const divisor = Math.pow(10, precision);
  return (rawAmount / divisor).toLocaleString("en-US", {
    maximumFractionDigits: precision,
    minimumFractionDigits: fixedFraction ? precision : 0,
  });
}

/**
 * Dashboard asset balance: like formatRawAmount, capped at 8 fraction digits.
 * toLocaleString already drops trailing fraction zeros; whole numbers keep
 * theirs (1,250 stays 1,250).
 */
export function formatDisplayAssetAmount(rawAmount: number, precision: number): string {
  if (precision <= 8) return formatRawAmount(rawAmount, precision);
  return (rawAmount / Math.pow(10, precision)).toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.min(precision, 8),
  });
}

/**
 * The raw amount a "Max" / "Send all" control should fill.
 *
 * On-chain sends pay their network fee out of the *same* balance, so the
 * sendable maximum is `balance - feeReserve` — filling the full balance makes
 * the transaction need `balance + fee` and it fails "Insufficient funds" by
 * exactly the fee. For rails that don't spend the fee from this balance
 * (Lightning, L2s, or an RGB-asset amount whose fee is paid in BTC), pass
 * `feeReserveRaw = 0` to send the whole balance. Never returns a negative
 * amount (a fee larger than the balance clamps to 0).
 */
export function maxSendableRawAmount(balanceRaw: number, feeReserveRaw: number): number {
  return Math.max(0, Math.floor(balanceRaw) - Math.max(0, Math.floor(feeReserveRaw)));
}

export function parseDisplayAmount(display: string, precision: number): number {
  if (precision <= 0 && !isValidWholeUnitInput(display)) return 0;
  return parseRoundedAssetUnits(display, precision);
}

/** Round a nonnegative entry in decimal space. NaN means the amount exceeds
 * the safe-integer range; returning 0 would turn it into an amountless invoice. */
export function parseRoundedAssetUnits(display: string, precision: number): number {
  const text = display.trim().replace(/,/g, "");
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text);
  if (!match || !Number.isInteger(precision) || precision < 0) return 0;
  const [, whole, fraction = ""] = match;
  const kept = fraction.slice(0, precision);
  const discarded = fraction.slice(precision);
  const raw = decimalToBaseUnits((whole || "0") + "." + kept, precision);
  if (raw === null || (raw === Number.MAX_SAFE_INTEGER && /[1-9]/.test(discarded))) {
    return Number.NaN;
  }
  return raw + (discarded && discarded[0] >= "5" ? 1 : 0);
}

/** Treat a lone comma as the decimal separator ("0,5" → "0.5"); otherwise commas are grouping. */
export function normalizeDecimalComma(value: string): string {
  if (!value.includes(".") && value.split(",").length === 2) return value.replace(",", ".");
  return value.replace(/,/g, "");
}

/**
 * Sanitize a typed amount. Fractional assets keep one decimal point, truncated
 * to `precision` places.
 *
 * Sats keep incomplete grouping visible while editing. Parsers reject it until
 * it is complete, rather than silently changing the amount being entered.
 */
export function sanitizeAmountInput(
  value: string,
  precision: number,
  allowGrouping = false,
  /** The field's value before this edit, so grouping it placed can be regrouped. */
  previous?: string,
): string {
  // Zero is also the fallback for missing token metadata. Never infer sats
  // grouping from that fallback: a token's decimal input must not scale 1000x.
  if (precision <= 0) {
    if (allowGrouping) return sanitizeWholeUnitInput(value, previous);
    return normalizeDecimalComma(value)
      .replace(/[^\d.]/g, "")
      .split(".")[0];
  }
  const normalized = normalizeDecimalComma(value).replace(/[^\d.]/g, "");
  const dot = normalized.indexOf(".");
  if (dot === -1) return normalized;
  const integerPart = normalized.slice(0, dot);
  const decimalPart = normalized
    .slice(dot + 1)
    .replace(/\./g, "")
    .slice(0, precision);
  return `${integerPart}.${decimalPart}`;
}

/** Complete Western or Indian grouping; incomplete/decimal sats cannot be sent. */
export function isValidWholeUnitInput(value: string): boolean {
  return /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})$/.test(value);
}

/** Thousands-group a digit string: "50000000" → "50,000,000". */
export function groupWholeUnits(digits: string): string {
  return digits.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

const isCanonicalGrouping = (value: string) =>
  value !== "" && value === groupWholeUnits(value.replace(/,/g, ""));

/** `next` is `previous` with exactly one digit typed in or deleted. */
function isOneDigitEdit(previous: string, next: string): boolean {
  const [longer, shorter] = next.length > previous.length ? [next, previous] : [previous, next];
  if (longer.length !== shorter.length + 1) return false;
  for (let i = 0; i < longer.length; i++) {
    if (longer.slice(0, i) + longer.slice(i + 1) === shorter) return /\d/.test(longer[i]);
  }
  return false;
}

/**
 * Sats are whole, so the field groups them as they are typed. Commas the
 * field itself placed are regrouped on every one-digit edit ("5,0000" →
 * "50,000", "50,00" → "5,000"). Separators the user typed or pasted ("29,00",
 * "1,5") are left for validation to refuse: regrouping them would silently
 * change the amount by orders of magnitude.
 */
function sanitizeWholeUnitInput(value: string, previous?: string): string {
  const typed = value.replace(/[^\d.,]/g, "");
  // A dot in a sats amount is the user's own separator, never one we placed.
  if (typed.includes(".")) return typed.replace(/\./g, ",");
  const digits = typed.replace(/,/g, "");
  if (!digits) return typed;
  if (
    !typed.includes(",") ||
    (previous !== undefined && isCanonicalGrouping(previous) && isOneDigitEdit(previous, typed))
  ) {
    return groupWholeUnits(digits);
  }
  return typed;
}

export interface AmountFieldEdit {
  /** The field's next value. */
  value: string;
  /** Where the caret belongs in `value`, or null to leave it to the browser. */
  caret: number | null;
}

/**
 * One edit of an amount field: the browser's new `value` and caret, sanitised
 * (and, for sats, regrouped as it is typed), with the caret moved so it stays
 * after the same characters. Grouping is display only: the digits, and so the
 * parsed amount, are exactly what was typed.
 *
 * Backspace over a separator the field placed deletes the digit before it
 * (`inputType` "deleteContentForward" deletes the digit after), instead of
 * the field putting the separator straight back.
 */
export function editAmountField(args: {
  value: string;
  caret: number | null;
  /** The field's value before this edit. */
  previous: string;
  precision: number;
  allowGrouping: boolean;
  inputType?: string;
}): AmountFieldEdit {
  const { previous, precision, allowGrouping, inputType } = args;
  let { value, caret } = args;
  const grouped = allowGrouping && precision <= 0;

  let next: string;
  if (grouped && caret !== null && isGroupingSeparatorDeletion(previous, value, caret)) {
    if (inputType === "deleteContentForward") {
      value = value.slice(0, caret) + value.slice(caret + 1);
    } else if (caret > 0) {
      value = value.slice(0, caret - 1) + value.slice(caret);
      caret -= 1;
    }
    // The separator was ours (previous was canonical), so regrouping the rest
    // is safe.
    next = groupWholeUnits(value.replace(/\D/g, ""));
  } else if (grouped && caret !== null && isDigitEditOfGrouping(previous, value, caret)) {
    // Only digits were typed, pasted or deleted, so every separator left is
    // one the field placed: regroup, whatever the number of digits.
    next = groupWholeUnits(value.replace(/\D/g, ""));
  } else {
    next = sanitizeAmountInput(value, precision, allowGrouping, previous);
  }

  if (caret === null || next === value) return { value: next, caret: null };
  // Sats keep only digits as anchors (a typed "." becomes ","); decimal
  // amounts keep the point too.
  const anchor = grouped ? /\d/ : /[\d.]/;
  const anchorsBefore = [...value.slice(0, caret)].filter((c) => anchor.test(c)).length;
  let position = 0;
  for (let seen = 0; position < next.length && seen < anchorsBefore; position++) {
    if (anchor.test(next[position])) seen++;
  }
  return { value: next, caret: position };
}

/**
 * `value` is canonically grouped `previous` with one span replaced by digits
 * (or deleted), ending at `caret`: no separator in it was typed by the user.
 */
function isDigitEditOfGrouping(previous: string, value: string, caret: number): boolean {
  if (!isCanonicalGrouping(previous)) return false;
  const tail = value.length - caret;
  if (tail > previous.length || previous.slice(previous.length - tail) !== value.slice(caret)) {
    return false;
  }
  const limit = Math.min(caret, previous.length - tail);
  let start = 0;
  while (start < limit && previous[start] === value[start]) start++;
  return /^\d*$/.test(value.slice(start, caret));
}

/** `value` is canonically grouped `previous` with one of its separators removed at `caret`. */
function isGroupingSeparatorDeletion(previous: string, value: string, caret: number): boolean {
  return (
    isCanonicalGrouping(previous) &&
    previous[caret] === "," &&
    previous.slice(0, caret) + previous.slice(caret + 1) === value
  );
}

/**
 * Run {@link editAmountField} for an amount input's change and, once React
 * has rendered the new value (which sends a controlled input's caret to the
 * end), put the caret back where the edit left it. Returns the value to store.
 * `input` may be null when the field is not reachable; the value is the same.
 */
export function applyAmountFieldEdit(
  input: HTMLInputElement | null,
  value: string,
  options: Omit<Parameters<typeof editAmountField>[0], "value" | "caret">,
): string {
  const edit = editAmountField({
    ...options,
    value,
    caret: input && input.value === value ? input.selectionStart : null,
  });
  if (input && edit.caret !== null) {
    const caret = edit.caret;
    requestAnimationFrame(() => {
      if (document.activeElement !== input || input.value !== edit.value) return;
      input.setSelectionRange(caret, caret);
    });
  }
  return edit.value;
}

/**
 * The focused text input, when it holds `value`: the field a change handler
 * that only receives the new string (not the event) was called for.
 */
export function focusedInputWithValue(value: string): HTMLInputElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  return active instanceof HTMLInputElement && active.value === value ? active : null;
}
