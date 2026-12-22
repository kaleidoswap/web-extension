import type { WalletAccountId } from "@/lib/wallet/accounts";

export interface Asset {
  asset_id: string;
  ticker: string;
  name?: string;
  icon?: string;
  artworkAccount?: WalletAccountId;
  artworkNetwork?: string;
  knownStablecoin?: boolean;
  precision?: number;
  /** Owning account/protocol — used by the deposit selector to render badges */
  accountId?: "RGB" | "SPARK" | "ARKADE" | "LIQUID";
  /** Spendable balance in smallest units — used by the deposit selector for sorting/display */
  balance?: number;
}

export { BTC_ASSET_ID } from "@/types/wallet";
import { BTC_ASSET_ID } from "@/types/wallet";
import { formatRawAmount, parseRoundedAssetUnits } from "@/lib/assets/amounts";
// Canonical source lives in the config layer; re-exported here so the many
// existing `@/components/deposit/amount-helpers` importers keep working.
export { RGB_HTLC_MIN_SAT } from "@/lib/config";
export const MSATS_PER_SAT = 1000;

export function getAssetPrecision(asset: Asset | null | undefined): number {
  if (!asset) return 0;
  if (asset.asset_id === BTC_ASSET_ID) return 0; // sats, no decimals
  return asset.precision ?? 8;
}

export function formatAssetAmount(amount: number, asset: Asset | null | undefined): string {
  if (!asset) return "0";
  const precision = getAssetPrecision(asset);
  if (precision > 0) return formatRawAmount(amount, precision, true);
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(amount);
}

export function parseAssetAmount(amountStr: string, asset: Asset | null | undefined): number {
  if (!amountStr || !asset) return 0;
  return parseRoundedAssetUnits(amountStr, getAssetPrecision(asset));
}

export function validateNumberInput(value: string, precision: number): string {
  // Keep a pasted exponent invalid. Stripping the letters and sign turns 1e-8 into 18.
  if (/\d[eE]/.test(value)) return value;
  let clean = value.replace(/[^\d.]/g, "");
  const parts = clean.split(".");
  if (parts.length > 2) clean = parts[0] + "." + parts.slice(1).join("");
  if (clean === "." || !clean) return clean;
  const endsWithDecimal = value.endsWith(".");
  if (endsWithDecimal || (clean.includes(".") && clean.split(".")[1].length <= precision)) {
    return clean;
  }
  // Preserve an oversized draft so the receive flow can report it. Converting
  // the text to a float here could silently round it into a payable amount.
  const raw = parseRoundedAssetUnits(clean, precision);
  return Number.isSafeInteger(raw) ? formatRawAmount(raw, precision) : clean;
}

export function isPositiveReceiveAmount(amount: string, precision?: number): boolean {
  const text = amount.trim().replaceAll(",", "");
  if (!/^\d*\.?\d*$/.test(text)) return false;
  const value = precision === undefined ? Number(text) : parseRoundedAssetUnits(text, precision);
  return Number.isFinite(value) && value > 0;
}
