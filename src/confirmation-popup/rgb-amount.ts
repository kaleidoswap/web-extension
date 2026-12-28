import { isOfficialRgbUsdt, USDT_RGB_PRECISION } from "@/lib/assets/known-assets";

/** An asset amount in base units (decimal string) at the asset's precision. */
export function formatAssetUnits(units: string | undefined, precision = 0): string {
  const raw = /^[0-9]+$/.test(units ?? "") ? (units as string) : "0";
  if (!precision) return BigInt(raw).toLocaleString();
  const padded = raw.padStart(precision + 1, "0");
  const whole = padded.slice(0, -precision);
  const frac = padded.slice(-precision).replace(/0+$/, "");
  return `${BigInt(whole).toLocaleString()}${frac ? `.${frac}` : ""}`;
}

/**
 * "25 USDT" for an amount of the official USDT contract, null for anything
 * else: a site must not get its own token shown under a known name.
 */
export function officialUsdtAmount(assetId: string | undefined, units: unknown): string | null {
  if (!isOfficialRgbUsdt(assetId)) return null;
  const raw = String(units ?? "");
  return /^[0-9]+$/.test(raw) ? `${formatAssetUnits(raw, USDT_RGB_PRECISION)} USDT` : null;
}
