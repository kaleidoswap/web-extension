/** Largest whole-satoshi value that remains an exact safe integer after ×1000 msat. */
export const MAX_LIGHTNING_NWC_SATS = Math.floor(Number.MAX_SAFE_INTEGER / 1_000);

/**
 * Parse a popup amount without rounding, exponent notation, or fractional sats.
 * The background validates again; this keeps the form and background boundaries identical.
 */
export function parseLightningNwcSats(value: string): number {
  const normalized = value.trim();
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new Error("Enter a positive whole satoshi amount");
  }
  const amount = Number(normalized);
  if (!Number.isSafeInteger(amount) || amount > MAX_LIGHTNING_NWC_SATS) {
    throw new Error("Enter a safe amount that can be represented exactly in millisatoshis");
  }
  return amount;
}

export function exactWholeSats(value: string | undefined): bigint | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  return BigInt(value);
}
