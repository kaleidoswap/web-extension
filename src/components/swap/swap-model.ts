import { toDisplayAmount, parseRawAmount } from "@kaleidoswap/wallet-engine/format";

import type { OrchestraSparkRoute } from "@/protocols/spark/orchestra-client";
import {
  SPARK_SWAP_ASSETS,
  isSparkSwapRoute,
  sparkRoute,
  type SparkPrice,
  type SparkReview,
  type SparkSwapAsset,
} from "@/lib/swap/orchestra-spark";
import type { BitcoinUnit } from "@/lib/assets/bitcoin-units";
import {
  BTC_ASSET_PUBKEY,
  DEFAULT_SLIPPAGE_BPS,
  isUsdbTokenAddress,
} from "@/protocols/types/flashnet";
import { isSameSparkToken } from "@/lib/assets/known-assets";
import type { UnifiedAssetView } from "@/types/wallet";
import {
  parseDisplayAmount,
  sanitizeAmountInput,
  isValidWholeUnitInput,
  groupWholeUnits,
} from "@/lib/assets/amounts";

export { sanitizeAmountInput };

export interface SwapPairAsset {
  ticker: string;
  name: string;
  icon?: string;
  protocol?: "SPARK" | "RGB" | "ARKADE";
  /** Some makers omit protocol_ids and identify the asset here instead. */
  asset_id?: string;
  precision: number;
  protocol_ids: Record<string, string>;
  endpoints?: Array<{
    layer: string;
    min_amount: number;
    max_amount: number;
    is_active: boolean;
  }>;
}

export interface SwapPair {
  id?: string;
  base: SwapPairAsset;
  quote: SwapPairAsset;
  routes: Array<{ from_layer: string; to_layer: string }>;
  is_active?: boolean;
  venue?: "kaleidoswap" | "flashnet";
  sparkRoutes?: OrchestraSparkRoute[];
}

export interface SwapQuoteAsset {
  asset_id: string;
  name?: string;
  ticker: string;
  layer?: string;
  amount: number;
  precision: number;
}

export interface SwapQuoteView {
  rfq_id: string;
  from_asset: SwapQuoteAsset;
  to_asset: SwapQuoteAsset;
  price: number;
  fee: {
    final_fee: number;
    fee_asset_precision: number;
  };
  timestamp: number;
  expires_at: number;
  protocolData?: {
    engine?: "maker" | "flashnet";
    orchestraQuoteId?: string;
    minimumOut?: number;
    feeAsset?: SparkSwapAsset;
  };
}

export interface SwapChannel {
  channel_id: string;
  ready?: boolean;
  is_usable?: boolean;
  asset_id?: string;
  outbound_balance_msat?: number;
  inbound_balance_msat?: number;
  next_outbound_htlc_limit_msat?: number;
  next_outbound_htlc_minimum_msat?: number;
  max_htlc_msat?: number;
  max_htlc?: number;
}

export interface SwapResultSummary {
  fromAmount: string;
  fromTicker: string;
  /** Label printed after fromAmount ("sats" for a BTC leg in sats). */
  fromUnit: string;
  toAmount: string;
  toTicker: string;
  toUnit: string;
  paymentHash: string;
}

export interface SwapSelection {
  fromTicker: string;
  toTicker: string;
}

export type SwapStep = "input" | "review" | "processing" | "success" | "failed";
/**
 * Maker (RLN) swaps walk init -> taker -> execute -> done. A Flashnet swap is
 * tracked through Orchestra with a single settling state.
 */
export type SwapProgress = "idle" | "init" | "taker" | "execute" | "flashnet-settling" | "done";
export type SwapVenueFilter = "all" | "kaleidoswap" | "flashnet";

/** Static metadata for each venue, consumed by the tab strip in the swap UI. */
export const SWAP_VENUE_META: Record<"kaleidoswap" | "flashnet", { label: string; sub: string }> = {
  kaleidoswap: { label: "KaleidoSwap", sub: "RGB Lightning" },
  flashnet: { label: "Flashnet", sub: "Orchestra" },
};

/**
 * Count pairs per venue. Used by the tab strip to render badges and to
 * decide which venue tabs to show — when only one venue has pairs the
 * tabs are hidden entirely (no point in a single-tab strip).
 */
export function getVenueCounts(pairs: SwapPair[]): {
  all: number;
  kaleidoswap: number;
  flashnet: number;
} {
  let kaleidoswap = 0;
  let flashnet = 0;
  for (const pair of pairs) {
    if (pair.venue === "flashnet") flashnet += 1;
    else if (pair.venue === "kaleidoswap") kaleidoswap += 1;
  }
  return { all: kaleidoswap + flashnet, kaleidoswap, flashnet };
}
export type AssetCategory = "stablecoins" | "rwa" | "meme";

export const MSATS_PER_SAT = 1000;
// Refresh active quotes every 5s so the user never lands on an expired
// quote during the typical review/confirm flow. Quote TTL on the
// backend is ~30s, so 5s gives ~6 refresh attempts before expiry.
export const QUOTE_REFRESH_MS = 5_000;
export const QUOTE_MAX_AGE_MS = 30_000;
export const QUOTE_DEBOUNCE_MS = 500;
export const CHANNEL_REFRESH_MS = 10_000;
export const DEFAULT_FROM_TICKER = "BTC";
export const DEFAULT_TO_TICKER = "USDB";
export const DEFAULT_ACTIVE_ASSET_CATEGORIES: AssetCategory[] = ["stablecoins", "rwa"];
// Singular forms — design spec calls for "STABLECOIN" (no S) on the asset
// chip in the from/to picker, matching the wallet main page style.
export const ASSET_CATEGORY_LABELS: Record<AssetCategory, string> = {
  stablecoins: "Stablecoin",
  rwa: "RWA",
  meme: "Meme",
};
export const DEFAULT_FLASHNET_SLIPPAGE_BPS = DEFAULT_SLIPPAGE_BPS;

/**
 * Minimum acceptable output amount for a swap given a slippage tolerance in
 * basis points. Keeps `minAmountOut` and `maxSlippageBps` derived from the
 * same tolerance instead of drifting apart.
 */
export function minAmountOutForSlippage(amount: number, slippageBps: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (Number.isSafeInteger(amount) && Number.isSafeInteger(slippageBps)) {
    return Number((BigInt(amount) * BigInt(10_000 - slippageBps)) / 10_000n);
  }
  return Math.floor(amount * (1 - slippageBps / 10_000));
}

/** Slippage tolerance as a percentage, e.g. 100 bps → "1%". */
export function formatSlippageBps(slippageBps: number): string {
  return `${(slippageBps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

/** The least a Flashnet swap can deliver at the default tolerance, with its unit. */
export function formatFlashnetMinReceived(quote: SwapQuoteView, bitcoinUnit: BitcoinUnit): string {
  const minOut =
    quote.protocolData?.minimumOut ??
    minAmountOutForSlippage(quote.to_asset.amount, DEFAULT_FLASHNET_SLIPPAGE_BPS);
  const amount = formatSettledOutputAmount(String(minOut), quote.to_asset, bitcoinUnit);
  return `${amount} ${getSwapAmountUnit(quote.to_asset.ticker, bitcoinUnit)}`;
}

const STABLECOIN_TICKERS = new Set([
  "USDB",
  "USDT",
  "USDC",
  "USDC.E",
  "PATHUSD",
  "DAI",
  "PYUSD",
  "FDUSD",
  "USDE",
  "USDS",
  "EURC",
  "RLUSD",
  "GHO",
  "FRAX",
  "LUSD",
]);

const RWA_TICKERS = new Set([
  "MSTR",
  "COIN",
  "SPY",
  "QQQ",
  "TSLA",
  "AAPL",
  "NVDA",
  "META",
  "AMZN",
  "MSFT",
  "GOOGL",
  "GLD",
]);

export function getIdentifiedSwapAssetId(asset: SwapPairAsset): string | undefined {
  return (
    asset.protocol_ids.SPARK ||
    asset.protocol_ids.ARKADE ||
    asset.protocol_ids.RGB ||
    asset.protocol_ids.BTC ||
    asset.asset_id
  );
}

export function getAssetId(asset: SwapPairAsset): string {
  return getIdentifiedSwapAssetId(asset) || asset.ticker;
}

export function getSwapPairIdentity(pair: SwapPair): string {
  if (pair.id) return pair.id;
  return `${pair.venue ?? "kaleidoswap"}:${getAssetId(pair.base)}:${getAssetId(pair.quote)}`;
}

export function getSwapAssetOptionId(pair: SwapPair, asset: SwapPairAsset): string {
  const venue = pair.venue ?? "kaleidoswap";
  const protocol = getPairAssetProtocol(asset) ?? (isNativeBtcAsset(asset) ? "BTC" : "UNKNOWN");
  return `${venue}:${protocol}:${getAssetId(asset)}`;
}

export function isBtcTicker(ticker: string): boolean {
  return ticker.toUpperCase() === "BTC";
}

export function isBtcAssetId(assetId: string): boolean {
  return assetId.toLowerCase() === "btc";
}

/**
 * True only when the asset represents native Bitcoin — never an RGB or other
 * token that happens to carry the ticker "BTC".
 */
export function isNativeBtcAsset(
  asset:
    | {
        ticker?: string;
        asset_id?: string;
        protocol_ids?: { BTC?: string; RGB?: string; SPARK?: string; ARKADE?: string };
      }
    | null
    | undefined,
): boolean {
  if (!asset) return false;
  const rgbId = asset.protocol_ids?.RGB?.trim();
  if (rgbId && !isBtcAssetId(rgbId)) return false;
  const identified = asset.asset_id?.trim();
  if (identified) {
    if (isBtcAssetId(identified)) return true;
    // RGB contract IDs (rgb:...) or non-BTC token IDs are never native BTC,
    // even if the token's ticker happens to be "BTC".
    if (identified.includes(":") || identified.startsWith("btkn1")) return false;
  }
  if (asset.protocol_ids?.BTC) return true;
  if (asset.protocol_ids?.SPARK && !isBtcAssetId(asset.protocol_ids.SPARK)) {
    // Spark native BTC uses the all-02 pubkey; btkn1... or other IDs are tokens.
    if (asset.protocol_ids.SPARK.startsWith("btkn1") || asset.protocol_ids.SPARK.includes(":")) {
      return false;
    }
  }
  return typeof asset.ticker === "string" && isBtcTicker(asset.ticker);
}

export function bestLayer(assetId: string, _side: "from" | "to"): string {
  return isBtcAssetId(assetId) ? "BTC_LN" : "RGB_LN";
}

export function allTickers(pairs: SwapPair[]): string[] {
  const tickers = new Set<string>();
  for (const pair of pairs) {
    tickers.add(pair.base.ticker);
    tickers.add(pair.quote.ticker);
  }
  return Array.from(tickers).sort();
}

export function tradableTickers(pairs: SwapPair[], withTicker: string): string[] {
  const tickers = new Set<string>();
  for (const pair of pairs) {
    if (pair.base.ticker === withTicker) tickers.add(pair.quote.ticker);
    if (pair.quote.ticker === withTicker) tickers.add(pair.base.ticker);
  }
  return Array.from(tickers).sort();
}

export function findPairAsset(pairs: SwapPair[], ticker: string): SwapPairAsset | null {
  for (const pair of pairs) {
    if (pair.base.ticker === ticker) return pair.base;
    if (pair.quote.ticker === ticker) return pair.quote;
  }
  return null;
}

export function getTickerAssets(pairs: SwapPair[], ticker: string): SwapPairAsset[] {
  const assets: SwapPairAsset[] = [];
  for (const pair of pairs) {
    if (pair.base.ticker === ticker) assets.push(pair.base);
    if (pair.quote.ticker === ticker) assets.push(pair.quote);
  }
  return assets;
}

export function findPair(pairs: SwapPair[], fromTicker: string, toTicker: string): SwapPair | null {
  return (
    pairs.find(
      (pair) =>
        (pair.base.ticker === fromTicker && pair.quote.ticker === toTicker) ||
        (pair.base.ticker === toTicker && pair.quote.ticker === fromTicker),
    ) ?? null
  );
}

export function isSparkTicker(pairs: SwapPair[], ticker: string): boolean {
  const assets = getTickerAssets(pairs, ticker);
  return assets.length > 0 && assets.every((asset) => getPairAssetProtocol(asset) === "SPARK");
}

export function isStablecoinTicker(ticker: string, assetName?: string): boolean {
  const normalizedTicker = ticker.trim().toUpperCase();
  const normalizedName = assetName?.trim().toUpperCase() ?? "";
  if (STABLECOIN_TICKERS.has(normalizedTicker)) return true;
  return (
    normalizedName.includes("STABLE") ||
    normalizedName.includes("DOLLAR") ||
    /(^|[^A-Z])(USD|USDT|USDC|USDE|USDS|EUR)([^A-Z]|$)/.test(normalizedName)
  );
}

export function isRwaTicker(ticker: string, assetName?: string): boolean {
  const normalizedTicker = ticker.trim().toUpperCase();
  const normalizedName = assetName?.trim().toUpperCase() ?? "";
  if (RWA_TICKERS.has(normalizedTicker)) return true;
  return /(STOCK|SHARE|ETF|TREASURY|BOND|GOLD|SILVER|REAL ESTATE|PRIVATE CREDIT|RWA)/.test(
    normalizedName,
  );
}

export function getAssetCategory(pairs: SwapPair[], ticker: string): AssetCategory | null {
  if (isBtcTicker(ticker)) return null;

  const asset = findPairAsset(pairs, ticker);
  if (isSparkTicker(pairs, ticker)) {
    return getTickerAssets(pairs, ticker).every(isUsdbPairAsset) ? "stablecoins" : "meme";
  }
  if (isStablecoinTicker(ticker, asset?.name)) return "stablecoins";
  if (isRwaTicker(ticker, asset?.name)) return "rwa";
  return "meme";
}

export function getAssetCategoryForAsset(
  pairs: SwapPair[],
  asset: SwapPairAsset,
): AssetCategory | null {
  if (isBtcTicker(asset.ticker)) return null;
  if (getPairAssetProtocol(asset) === "SPARK") {
    return isUsdbPairAsset(asset) ? "stablecoins" : "meme";
  }
  if (isStablecoinTicker(asset.ticker, asset.name)) return "stablecoins";
  if (isRwaTicker(asset.ticker, asset.name)) return "rwa";
  return getAssetCategory(pairs, asset.ticker);
}

function isUsdbPairAsset(asset: SwapPairAsset): boolean {
  return isUsdbTokenAddress(getAssetId(asset)) || isUsdbTokenAddress(asset.asset_id);
}

export function findPreferredDefaultPair(pairs: SwapPair[]): SwapPair | null {
  return findPair(pairs, DEFAULT_FROM_TICKER, DEFAULT_TO_TICKER);
}

/** The pair side a selector option names; the ticker only when no option id is known. */
export function getPairAssetForOption(
  pair: SwapPair,
  option: { id: string; ticker: string },
): SwapPairAsset | null {
  if (getSwapAssetOptionId(pair, pair.base) === option.id) return pair.base;
  if (getSwapAssetOptionId(pair, pair.quote) === option.id) return pair.quote;
  return getPairAsset(pair, option.ticker);
}

export function getPairAsset(pair: SwapPair, ticker: string): SwapPairAsset | null {
  if (pair.base.ticker === ticker) return pair.base;
  if (pair.quote.ticker === ticker) return pair.quote;
  return null;
}

/**
 * Resolve the network badge to display next to a ticker in the swap UI.
 *
 * Use `counterpartTicker` to match the selected pair. BTC can use Lightning
 * with a KaleidoSwap asset or Spark with a Flashnet asset such as USDB.
 */
export function getAssetNetwork(
  pairs: SwapPair[],
  ticker: string,
  counterpartTicker?: string,
): "Spark" | "LN" | "RGB-LN" {
  const matchingPairs = pairs.filter((pair) => {
    const tickers = [pair.base.ticker, pair.quote.ticker];
    if (!tickers.includes(ticker)) return false;
    if (counterpartTicker && !tickers.includes(counterpartTicker)) return false;
    return true;
  });
  if (matchingPairs.length > 0 && matchingPairs.every((pair) => pair.venue === "flashnet")) {
    return "Spark";
  }
  return isBtcTicker(ticker) ? "LN" : "RGB-LN";
}

export function getAssetNetworkForPair(
  pair: SwapPair,
  asset: SwapPairAsset,
): "Spark" | "LN" | "RGB-LN" {
  if (pair.venue === "flashnet") return "Spark";
  return isBtcTicker(asset.ticker) ? "LN" : "RGB-LN";
}

export function getPairAssetProtocol(
  asset: SwapPairAsset | null,
): "SPARK" | "RGB" | "ARKADE" | undefined {
  if (!asset) return undefined;
  if (asset.protocol === "SPARK" || asset.protocol === "RGB" || asset.protocol === "ARKADE") {
    return asset.protocol;
  }
  const sparkId = asset.protocol_ids.SPARK;
  if (sparkId && sparkId !== BTC_ASSET_PUBKEY && !isBtcAssetId(sparkId)) return "SPARK";
  if (asset.protocol_ids.ARKADE) return "ARKADE";
  if (asset.protocol_ids.RGB) return "RGB";
  return undefined;
}

export function getBtcInputPrecision(bitcoinUnit: BitcoinUnit): number {
  if (bitcoinUnit === "BTC") return 8;
  if (bitcoinUnit === "mBTC") return 5;
  return 0;
}

export function getInputPrecision(asset: SwapPairAsset | null, bitcoinUnit: BitcoinUnit): number {
  if (!asset) return 0;
  if (isBtcTicker(asset.ticker)) return getBtcInputPrecision(bitcoinUnit);
  return Math.max(0, asset.precision ?? 0);
}

export function parseInputToApiAmount(
  input: string,
  asset: SwapPairAsset | null,
  bitcoinUnit: BitcoinUnit,
  btcRawUnit: "msat" | "sat" = "msat",
): number {
  if (
    asset &&
    isBtcTicker(asset.ticker) &&
    getBtcInputPrecision(bitcoinUnit) === 0 &&
    !isValidWholeUnitInput(input)
  )
    return 0;
  if (asset && btcRawUnit === "sat") {
    const precision = isBtcTicker(asset.ticker)
      ? getBtcInputPrecision(bitcoinUnit)
      : asset.precision;
    const raw = parseDisplayAmount(input, precision);
    return Number.isSafeInteger(raw) ? raw : 0;
  }
  const clean = input.replace(/[^\d.]/g, "");
  if (!clean || clean === ".") return 0;
  const num = parseFloat(clean) || 0;

  if (!asset) return 0;

  if (isNativeBtcAsset(asset)) {
    const sats = parseRawAmount(num, getBtcInputPrecision(bitcoinUnit));
    return btcRawUnit === "msat" ? sats * MSATS_PER_SAT : sats;
  }

  return parseRawAmount(num, Math.max(0, asset.precision ?? 0));
}

/** The form inputs a quote was requested for. */
export interface SwapQuoteRequestKey {
  fromAssetId: string;
  toAssetId: string;
  fromAmountApi: number;
}

export function getSwapQuoteRequestKey(
  pairs: SwapPair[],
  fromTicker: string,
  toTicker: string,
  fromInput: string,
  bitcoinUnit: BitcoinUnit,
): SwapQuoteRequestKey | null {
  if (!fromTicker || !toTicker || fromTicker === toTicker) return null;
  const pair = findPair(pairs, fromTicker, toTicker);
  if (!pair) return null;
  const fromAsset = getPairAsset(pair, fromTicker);
  const toAsset = getPairAsset(pair, toTicker);
  if (!fromAsset || !toAsset) return null;
  const fromAmountApi = parseInputToApiAmount(
    fromInput,
    fromAsset,
    bitcoinUnit,
    isFlashnetPair(pair) ? "sat" : "msat",
  );
  if (fromAmountApi <= 0) return null;
  return { fromAssetId: getAssetId(fromAsset), toAssetId: getAssetId(toAsset), fromAmountApi };
}

export function isSameSwapQuoteRequest(
  a: SwapQuoteRequestKey | null,
  b: SwapQuoteRequestKey | null,
): boolean {
  return (
    !!a &&
    !!b &&
    a.fromAssetId === b.fromAssetId &&
    a.toAssetId === b.toAssetId &&
    a.fromAmountApi === b.fromAmountApi
  );
}

export function getQuoteLayers(
  pair: SwapPair,
  fromAssetId: string,
  toAssetId: string,
): { fromLayer: string; toLayer: string } {
  const defaultFrom = bestLayer(fromAssetId, "from");
  const defaultTo = bestLayer(toAssetId, "to");

  if (!pair.routes || pair.routes.length === 0) {
    return { fromLayer: defaultFrom, toLayer: defaultTo };
  }

  const exact = pair.routes.find(
    (route) => route.from_layer === defaultFrom && route.to_layer === defaultTo,
  );
  if (exact) {
    return { fromLayer: exact.from_layer, toLayer: exact.to_layer };
  }

  return { fromLayer: defaultFrom, toLayer: defaultTo };
}

export function isQuoteValid(quote: SwapQuoteView | null): boolean {
  if (!quote) return false;
  const now = Date.now();
  if (now >= quote.expires_at * 1000) return false;
  if (quote.protocolData?.orchestraQuoteId) return true;
  if (now - quote.timestamp * 1000 > QUOTE_MAX_AGE_MS) return false;
  return true;
}

/**
 * Whether a quote for this amount must be refused because the wallet cannot
 * fund it. On the input step it is not: the quote is an indicative price for a
 * user without enough funds, and the input step keeps its submit disabled.
 * Past the input step a quote above the spendable amount is never held.
 */
export function refusesQuoteAboveBalance(
  step: SwapStep,
  fromAmountApi: number,
  maxSpendableApiAmount: number,
): boolean {
  return step !== "input" && fromAmountApi > maxSpendableApiAmount;
}

/**
 * Variant and disabled state of the swap input's submit button.
 *
 * When the amount cannot be swapped as entered (more than the balance, or
 * above the max swap size) the button uses kaleido-ui's `cta-gradient`
 * variant: its disabled style greys the button out (accent background, muted
 * text). The plain `cta`/`default` variants only fade the green to 50%, which
 * still reads as clickable. A quote may be present in that state: it is
 * indicative only and the button stays disabled.
 */
export function getSwapSubmitState(args: {
  hasQuote: boolean;
  isLoadingQuote: boolean;
  isAmountAboveBalance: boolean;
  isAmountAboveMaxHtlc: boolean;
}): { variant: "default" | "cta" | "cta-gradient"; disabled: boolean } {
  const { hasQuote, isLoadingQuote, isAmountAboveBalance, isAmountAboveMaxHtlc } = args;
  const blocked = isAmountAboveBalance || isAmountAboveMaxHtlc;
  return {
    variant: blocked ? "cta-gradient" : !hasQuote && !isLoadingQuote ? "default" : "cta",
    disabled: blocked || isLoadingQuote || !hasQuote,
  };
}

export function formatQuoteToAmount(quote: SwapQuoteView, bitcoinUnit: BitcoinUnit): string {
  const { amount, precision } = quote.to_asset;
  if (isNativeBtcAsset(quote.to_asset)) {
    const sats = isFlashnetQuote(quote) ? Math.round(amount) : Math.round(amount / MSATS_PER_SAT);

    if (bitcoinUnit === "BTC") {
      return new Intl.NumberFormat("en-US", {
        maximumFractionDigits: 8,
        minimumFractionDigits: 0,
      }).format(sats / 1e8);
    }
    if (bitcoinUnit === "mBTC") {
      return new Intl.NumberFormat("en-US", {
        maximumFractionDigits: 5,
        minimumFractionDigits: 0,
      }).format(sats / 1e5);
    }

    return new Intl.NumberFormat("en-US").format(sats);
  }

  if (precision > 0) {
    return new Intl.NumberFormat("en-US", {
      maximumFractionDigits: Math.min(precision, 6),
      minimumFractionDigits: 0,
    }).format(amount / Math.pow(10, precision));
  }

  return new Intl.NumberFormat("en-US").format(amount);
}

function formatExactRawAmount(amount: bigint, precision: number): string {
  if (!Number.isSafeInteger(precision) || precision < 0) {
    throw new Error("Settled output precision must be a non-negative safe integer");
  }

  const negative = amount < 0n;
  const digits = (negative ? -amount : amount).toString().padStart(precision + 1, "0");
  const wholeDigits = precision === 0 ? digits : digits.slice(0, -precision);
  const fraction = precision === 0 ? "" : digits.slice(-precision).replace(/0+$/, "");
  const whole = BigInt(wholeDigits).toLocaleString("en-US");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * Format an authoritative Flashnet execution output without passing its raw
 * integer through Number. Flashnet BTC outputs are denominated in satoshis;
 * token outputs use the destination asset's smallest-unit precision.
 */
export function formatSettledOutputAmount(
  amount: string | bigint,
  asset: Pick<SwapQuoteAsset, "ticker" | "precision">,
  bitcoinUnit: BitcoinUnit,
): string {
  const normalized = typeof amount === "string" ? amount.trim() : amount.toString();
  if (!/^\d+$/.test(normalized)) {
    throw new Error("Settled output amount must be a non-negative decimal integer");
  }

  const exactAmount = BigInt(normalized);
  if (isBtcTicker(asset.ticker)) {
    const precision = bitcoinUnit === "BTC" ? 8 : bitcoinUnit === "mBTC" ? 5 : 0;
    return formatExactRawAmount(exactAmount, precision);
  }

  return formatExactRawAmount(exactAmount, asset.precision);
}

/**
 * Format the quote rate `1 fromTicker ≈ N toTicker`.
 *
 * Different venues encode price differently:
 *
 * - **KaleidoSwap maker** returns price in the to_asset's smallest unit
 *   (e.g. BTC→USDT comes through as 80_365_620_000 for an 80,365.62 USDT
 *   rate). Divide by 10^to_asset.precision before display.
 * - **Orchestra** uses the ratio of output to input in raw units.
 */
export function formatQuoteFromAmount(quote: SwapQuoteView, bitcoinUnit: BitcoinUnit): string {
  const { ticker, amount, precision } = quote.from_asset;
  if (isBtcTicker(ticker)) {
    const sats = isFlashnetQuote(quote) ? Math.round(amount) : Math.round(amount / MSATS_PER_SAT);
    if (bitcoinUnit === "BTC") {
      return new Intl.NumberFormat("en-US", {
        maximumFractionDigits: 8,
        minimumFractionDigits: 0,
      }).format(sats / 1e8);
    }
    if (bitcoinUnit === "mBTC") {
      return new Intl.NumberFormat("en-US", {
        maximumFractionDigits: 5,
        minimumFractionDigits: 0,
      }).format(sats / 1e5);
    }
    return new Intl.NumberFormat("en-US").format(sats);
  }
  if (precision > 0) {
    return new Intl.NumberFormat("en-US", {
      maximumFractionDigits: Math.min(precision, 6),
      minimumFractionDigits: 0,
    }).format(amount / Math.pow(10, precision));
  }
  return new Intl.NumberFormat("en-US").format(amount);
}

export function formatQuotePrice(quote: SwapQuoteView): string {
  const toPrecision = Math.max(0, quote.to_asset.precision ?? 0);
  const fromPrecision = Math.max(0, quote.from_asset.precision ?? 0);
  let display: number;
  if (isFlashnetQuote(quote)) {
    // executionPrice = to_raw / from_raw; multiply by 10^from_prec / 10^to_prec to get display rate
    display =
      toPrecision === 0 ? quote.price : quote.price * Math.pow(10, fromPrecision - toPrecision);
  } else {
    // KaleidoSwap price = to_raw per 1 from display unit; divide by to_prec
    display = toPrecision === 0 ? quote.price : quote.price / Math.pow(10, toPrecision);
  }
  if (!Number.isFinite(display) || display <= 0) return "—";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.max(2, Math.min(toPrecision, 8)),
  }).format(display);
}

export function formatQuoteFee(quote: SwapQuoteView): string {
  const precision = quote.fee.fee_asset_precision;
  const ticker =
    quote.protocolData?.feeAsset ??
    (isFlashnetQuote(quote) ? quote.from_asset.ticker : quote.to_asset.ticker);
  if (precision === 0) return `${quote.fee.final_fee.toLocaleString("en-US")} ${ticker}`;
  const display = quote.fee.final_fee / Math.pow(10, precision);
  return `${new Intl.NumberFormat("en-US", {
    maximumFractionDigits: Math.min(precision, 8),
    minimumFractionDigits: 0,
  }).format(display)} ${ticker}`;
}

/**
 * Result of comparing a maker-returned swapstring against the init payload
 * we sent. The string form is diagnostic — when it fails today the user
 * just sees "Swapstring validation failed against init payload" with no
 * way to know whether the mismatch was an amount, an asset id, or the
 * payment hash. The reason field surfaces the first field that disagrees.
 */
export type SwapStringValidation = { ok: true } | { ok: false; reason: string };

/**
 * Heuristic: a "ticker shorthand" is the human-friendly symbol the popup
 * passes when `getAssetId()` falls back (e.g. when `protocol_ids.RGB` is
 * missing from the maker's listPairs payload). It looks like an uppercase
 * symbol with no colon. Canonical RGB ids are always `rgb:<base58>`.
 *
 * When the popup passes a ticker but the maker echoes the canonical id
 * back in the swapstring, we treat that as compatible — the maker is the
 * source of truth for canonical ids. Amounts and payment hash still must
 * match exactly, so the security property of the validator is preserved.
 */
function looksLikeTickerShorthand(value: string): boolean {
  if (!value) return false;
  if (value.includes(":")) return false; // canonical (rgb:..., btkn1...)
  if (value.toLowerCase() === "btc") return false; // BTC normalises elsewhere
  // Tickers are short uppercase symbols (USDT, USDC, USDB, BTC, ...).
  return /^[A-Za-z][A-Za-z0-9.]{0,9}$/.test(value);
}

export function validateSwapStringDetailed(
  swapstring: string,
  fromAmount: number,
  fromAssetId: string,
  toAmount: number,
  toAssetId: string,
  paymentHash: string,
): SwapStringValidation {
  const parts = swapstring.split("/");
  if (parts.length !== 6) {
    return {
      ok: false,
      reason: `expected 6 slash-separated parts, got ${parts.length}`,
    };
  }
  const [swapFromAmount, swapFromAsset, swapToAmount, swapToAsset, , swapPaymentHash] = parts;
  const normalizeAsset = (value: string) => (value.toLowerCase() === "btc" ? "btc" : value);

  /**
   * Compare expected vs actual asset id, tolerating the case where the
   * popup couldn't resolve a canonical id and passed the ticker shorthand
   * (e.g. "USDT") while the maker returned the canonical id (e.g.
   * "rgb:GXMK..."). Returns `true` if compatible.
   */
  const assetMatches = (expected: string, actual: string): boolean => {
    if (normalizeAsset(actual) === normalizeAsset(expected)) return true;
    // Ticker fallback path: only accept when the EXPECTED side is a non-BTC
    // ticker shorthand and the ACTUAL side is a canonical RGB contract id.
    // Never let a native BTC expectation match an RGB token, and never accept
    // arbitrary colon-containing strings.
    if (
      looksLikeTickerShorthand(expected) &&
      !isBtcTicker(expected) &&
      /^rgb:[A-Za-z0-9_-]{3,}$/.test(actual)
    ) {
      return true;
    }
    return false;
  };

  const parseStrictUint = (raw: string): number | null => {
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : null;
  };

  const expectedFromAmount = fromAmount;
  const actualFromAmount = parseStrictUint(swapFromAmount);
  if (actualFromAmount === null || actualFromAmount !== expectedFromAmount) {
    return {
      ok: false,
      reason: `from_amount mismatch (expected ${expectedFromAmount}, got ${swapFromAmount})`,
    };
  }

  if (!assetMatches(fromAssetId, swapFromAsset)) {
    return {
      ok: false,
      reason: `from_asset mismatch (expected ${fromAssetId}, got ${swapFromAsset})`,
    };
  }

  const expectedToAmount = toAmount;
  const actualToAmount = parseStrictUint(swapToAmount);
  if (actualToAmount === null || actualToAmount !== expectedToAmount) {
    return {
      ok: false,
      reason: `to_amount mismatch (expected ${expectedToAmount}, got ${swapToAmount})`,
    };
  }

  if (!assetMatches(toAssetId, swapToAsset)) {
    return {
      ok: false,
      reason: `to_asset mismatch (expected ${toAssetId}, got ${swapToAsset})`,
    };
  }

  if (swapPaymentHash !== paymentHash) {
    return {
      ok: false,
      reason: "payment_hash mismatch (maker init returned a different hash)",
    };
  }

  return { ok: true };
}

/**
 * Boolean shim — preserved for any caller that doesn't care about the
 * specific mismatch. New code should prefer `validateSwapStringDetailed`.
 */
export function validateSwapString(
  swapstring: string,
  fromAmount: number,
  fromAssetId: string,
  toAmount: number,
  toAssetId: string,
  paymentHash: string,
): boolean {
  return validateSwapStringDetailed(
    swapstring,
    fromAmount,
    fromAssetId,
    toAmount,
    toAssetId,
    paymentHash,
  ).ok;
}

export function formatAmountForWarning(
  rawAmount: number,
  asset: SwapPairAsset | null,
  bitcoinUnit: BitcoinUnit,
  btcRawUnit: "msat" | "sat" = "msat",
): string {
  if (!asset) return rawAmount.toLocaleString("en-US");

  if (isBtcTicker(asset.ticker)) {
    const sats =
      btcRawUnit === "msat" ? Math.round(rawAmount / MSATS_PER_SAT) : Math.round(rawAmount);
    if (bitcoinUnit === "BTC") {
      return new Intl.NumberFormat("en-US", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 8,
      }).format(toDisplayAmount(sats, 8));
    }
    if (bitcoinUnit === "mBTC") {
      return new Intl.NumberFormat("en-US", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 5,
      }).format(toDisplayAmount(sats, 5));
    }
    return sats.toLocaleString("en-US");
  }

  const precision = Math.max(0, asset.precision ?? 0);
  if (precision === 0) {
    return rawAmount.toLocaleString("en-US");
  }
  const display = toDisplayAmount(rawAmount, precision);
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.min(precision, 6),
  }).format(display);
}

export function formatPairAmountWarning(
  rawMessage: string,
  pair: SwapPair | null,
  fromAsset: SwapPairAsset | null,
  toAsset: SwapPairAsset | null,
  fromTicker: string,
  toTicker: string,
  bitcoinUnit: BitcoinUnit,
  btcRawUnit: "msat" | "sat" = "msat",
): string {
  const pattern =
    /For pair ([^,]+),\s*the\s+(equivalent base amount|from_asset amount|to_amount)\s+must be between ([\d.]+) and ([\d.]+)\s+but got\s+([\d.]+)/i;
  const match = rawMessage.match(pattern);
  if (!match) return rawMessage;

  const amountKind = match[2].toLowerCase();
  const minRaw = Number.parseFloat(match[3]);
  const maxRaw = Number.parseFloat(match[4]);
  const gotRaw = Number.parseFloat(match[5]);
  if (!Number.isFinite(minRaw) || !Number.isFinite(maxRaw) || !Number.isFinite(gotRaw)) {
    return rawMessage;
  }

  let targetAsset: SwapPairAsset | null = fromAsset;
  let amountLabel = "from amount";

  if (amountKind === "to_amount") {
    targetAsset = toAsset;
    amountLabel = "to amount";
  } else if (amountKind === "equivalent base amount") {
    targetAsset = pair?.base ?? null;
    amountLabel = "equivalent base amount";
  }

  const unit =
    targetAsset && isBtcTicker(targetAsset.ticker)
      ? bitcoinUnit === "BTC"
        ? "BTC"
        : bitcoinUnit === "mBTC"
          ? "mBTC"
          : "sats"
      : targetAsset?.ticker || (amountLabel === "to amount" ? toTicker : fromTicker);

  // Only the bound that was crossed matters to the user, in the unit of the
  // side it applies to.
  const bound =
    gotRaw < minRaw
      ? `Minimum ${formatAmountForWarning(minRaw, targetAsset, bitcoinUnit, btcRawUnit)} ${unit}`
      : `Maximum ${formatAmountForWarning(maxRaw, targetAsset, bitcoinUnit, btcRawUnit)} ${unit}`;
  return amountLabel === "to amount" ? `${bound} received` : bound;
}

export function getDisplayUnitForAsset(
  asset: SwapPairAsset | null,
  fallbackTicker: string,
  bitcoinUnit: BitcoinUnit,
): string {
  if (!asset) return fallbackTicker;
  return getSwapAmountUnit(asset.ticker, bitcoinUnit);
}

/**
 * Unit label to print after an amount from formatQuoteFromAmount /
 * formatQuoteToAmount: BTC legs follow the user's bitcoin unit, other assets
 * keep their ticker.
 */
export function getSwapAmountUnit(ticker: string, bitcoinUnit: BitcoinUnit): string {
  if (!isBtcTicker(ticker)) return ticker;
  if (bitcoinUnit === "BTC") return "BTC";
  if (bitcoinUnit === "mBTC") return "mBTC";
  return "sats";
}

export function getChannelMaxHtlcMsat(channel: SwapChannel): number {
  const msatValue = channel.next_outbound_htlc_limit_msat ?? channel.max_htlc_msat;
  if (typeof msatValue === "number" && Number.isFinite(msatValue) && msatValue > 0) {
    return msatValue;
  }

  if (
    typeof channel.max_htlc === "number" &&
    Number.isFinite(channel.max_htlc) &&
    channel.max_htlc > 0
  ) {
    return Math.floor(channel.max_htlc) * MSATS_PER_SAT;
  }

  return 0;
}

export function calculateMaxOutboundHtlcMsat(
  channels: SwapChannel[],
  rgbHtlcMinSat: number,
): number {
  const tradableChannels = channels.filter(
    (channel) => channel.ready && (channel.next_outbound_htlc_minimum_msat ?? 0) > 0,
  );
  const htlcLimits = tradableChannels.map((channel) => getChannelMaxHtlcMsat(channel));
  if (htlcLimits.length === 0 || Math.max(...htlcLimits) <= 0) return 0;
  return Math.max(0, Math.max(...htlcLimits) - rgbHtlcMinSat * MSATS_PER_SAT);
}

export function formatRawAmountForInput(
  rawAmount: number,
  asset: SwapPairAsset | null,
  bitcoinUnit: BitcoinUnit,
  btcRawUnit: "msat" | "sat" = "msat",
): string {
  if (!asset || !Number.isFinite(rawAmount) || rawAmount <= 0) return "";

  if (isBtcTicker(asset.ticker)) {
    const sats =
      btcRawUnit === "msat" ? Math.floor(rawAmount / MSATS_PER_SAT) : Math.floor(rawAmount);
    const precision = getBtcInputPrecision(bitcoinUnit);
    const display = toDisplayAmount(sats, precision);
    const fixed = display.toFixed(precision);
    // Sats are shown grouped, as the field groups them when typed.
    return precision === 0 ? groupWholeUnits(fixed) : fixed.replace(/\.?0+$/, "");
  }

  const precision = Math.max(0, asset.precision ?? 0);
  const display = toDisplayAmount(Math.floor(rawAmount), precision);
  if (precision === 0) return String(Math.round(display));
  return display.toFixed(precision).replace(/\.?0+$/, "");
}

export function clampInputToMaxAmount(
  input: string,
  maxRawAmount: number,
  asset: SwapPairAsset | null,
  bitcoinUnit: BitcoinUnit,
  btcRawUnit: "msat" | "sat" = "msat",
): string {
  if (!input || !asset || maxRawAmount <= 0) return input;
  const rawAmount = parseInputToApiAmount(input, asset, bitcoinUnit, btcRawUnit);
  if (rawAmount <= maxRawAmount) return input;
  return formatRawAmountForInput(maxRawAmount, asset, bitcoinUnit, btcRawUnit);
}

function sparkPairAsset(ticker: SparkSwapAsset): SwapPairAsset {
  const { id, decimals, name } = SPARK_SWAP_ASSETS[ticker];
  return { ticker, name, precision: decimals, protocol: "SPARK", protocol_ids: { SPARK: id } };
}

export function buildOrchestraPairs(routes: OrchestraSparkRoute[]): SwapPair[] {
  const sparkRoutes = routes.filter(isSparkSwapRoute);
  return sparkRoutes.length === 0
    ? []
    : [
        {
          id: "orchestra:spark:BTC-USDB",
          base: sparkPairAsset("BTC"),
          quote: sparkPairAsset("USDB"),
          routes: [],
          venue: "flashnet",
          sparkRoutes,
        },
      ];
}

export function isFlashnetPair(pair: SwapPair | null): boolean {
  return pair?.venue === "flashnet";
}

export function isFlashnetQuote(quote: SwapQuoteView | null): boolean {
  return quote?.protocolData?.engine === "flashnet";
}

/** Human-readable venue label shown on the review screen. */
export function getQuoteVenueLabel(quote: SwapQuoteView): string {
  return isFlashnetQuote(quote) ? "Flashnet Orchestra" : "KaleidoSwap";
}

/**
 * Truncate a quote/RFQ ID for display: keep enough leading and trailing
 * characters for the user to verify against server logs without making
 * the row wrap. Mirrors the shortened-tx-id pattern used elsewhere.
 */
export function formatQuoteId(rfqId: string): string {
  if (!rfqId) return "—";
  if (rfqId.length <= 18) return rfqId;
  return `${rfqId.slice(0, 8)}…${rfqId.slice(-6)}`;
}

export function buildOrchestraQuote(
  source: SparkSwapAsset,
  amount: number,
  price: SparkPrice | SparkReview,
): SwapQuoteView {
  const target = sparkRoute(source).destinationAsset;
  const review = "quoteId" in price ? price : null;
  const now = Date.now();
  return {
    rfq_id: review?.quoteId ?? "estimate",
    timestamp: Math.floor(now / 1000),
    expires_at: Math.floor((review?.expiresAt ?? now + QUOTE_MAX_AGE_MS) / 1000),
    price: price.amountOut / amount,
    fee: { final_fee: price.fee, fee_asset_precision: SPARK_SWAP_ASSETS[price.feeAsset].decimals },
    from_asset: {
      asset_id: SPARK_SWAP_ASSETS[source].id,
      ticker: source,
      amount,
      precision: SPARK_SWAP_ASSETS[source].decimals,
    },
    to_asset: {
      asset_id: SPARK_SWAP_ASSETS[target].id,
      ticker: target,
      amount: price.amountOut,
      precision: SPARK_SWAP_ASSETS[target].decimals,
    },
    protocolData: {
      engine: "flashnet",
      feeAsset: price.feeAsset,
      orchestraQuoteId: review?.quoteId,
      minimumOut: review?.minimumOut,
    },
  };
}

export function normalizeMakerPairs(pairs: SwapPair[]): SwapPair[] {
  return pairs
    .filter((pair) => pair.is_active !== false)
    .map((pair) => ({ ...pair, venue: "kaleidoswap" as const }));
}

// ---------------------------------------------------------------------------
// Channel-aware tradability filter
//
// The maker rejects swap init when its node has no channel for the requested
// asset ("Insufficient liquidity for rgb:..."). Channels are bidirectional,
// so we can detect this from the popup: if the user has zero capacity for an
// asset, the maker side is symmetrically empty. Filtering pairs by channel
// coverage upfront prevents the doomed-init UX where the user selects an
// asset, clicks Swap, and only then finds out it's unavailable.
//
// Flashnet (Spark) pairs don't use Lightning channels — they're always
// considered tradable from this perspective (their own gating happens via
// `getMinAmounts` at the simulate-swap layer).
// ---------------------------------------------------------------------------

/**
 * True when at least one of the user's channels carries the given asset
 * with non-zero outbound (sell side) and non-zero inbound (buy side)
 * capacity. We require BOTH directions because most swaps need outbound on
 * one asset AND inbound on the other within the same channel.
 *
 * Pass `requireOutbound=true` to require outbound capacity (selling that
 * asset); `requireInbound=true` to require inbound (buying that asset).
 */
function channelHasAssetCapacity(
  channels: SwapChannel[],
  assetId: string | undefined,
  opts: { requireOutbound?: boolean; requireInbound?: boolean } = {},
): boolean {
  if (!assetId) return false;
  for (const channel of channels) {
    if (channel.ready === false || channel.is_usable === false) continue;
    if (channel.asset_id !== assetId) continue;
    if (opts.requireOutbound && !(channel.outbound_balance_msat ?? 0)) continue;
    if (opts.requireInbound && !(channel.inbound_balance_msat ?? 0)) continue;
    return true;
  }
  return false;
}

/**
 * True when the user has at least one BTC-carrying LN channel with the
 * requested direction. BTC pairs on KaleidoSwap route on the sat channel
 * (not asset-id-keyed). A channel without an asset_id is the canonical
 * BTC channel; channels with an asset_id also carry BTC liquidity on
 * their LN side.
 */
function channelHasBtcCapacity(
  channels: SwapChannel[],
  opts: { requireOutbound?: boolean; requireInbound?: boolean } = {},
): boolean {
  for (const channel of channels) {
    if (channel.ready === false || channel.is_usable === false) continue;
    if (opts.requireOutbound && !(channel.outbound_balance_msat ?? 0)) continue;
    if (opts.requireInbound && !(channel.inbound_balance_msat ?? 0)) continue;
    return true;
  }
  return false;
}

/**
 * Determine whether a swap pair is tradable given the user's current
 * channel state. Flashnet pairs are always considered tradable here —
 * their min-amount gating lives in the simulate-swap path.
 *
 * For KaleidoSwap pairs, BOTH directions must have a channel:
 *  - The asset being sold (from-side) needs outbound capacity
 *  - The asset being bought (to-side) needs inbound capacity
 * Either side being BTC defers to `channelHasBtcCapacity`.
 */
export function isPairTradable(pair: SwapPair, channels: SwapChannel[]): boolean {
  if (pair.venue === "flashnet") return true;

  const checkSide = (asset: SwapPairAsset, direction: "outbound" | "inbound"): boolean => {
    const opts = direction === "outbound" ? { requireOutbound: true } : { requireInbound: true };
    if (isBtcTicker(asset.ticker)) return channelHasBtcCapacity(channels, opts);
    // getAssetId, not protocol_ids.RGB: some makers send only asset_id.
    return channelHasAssetCapacity(channels, getAssetId(asset), opts);
  };

  // The pair is bidirectional in the UI — base ↔ quote — so EITHER:
  //   (base → quote tradable) OR (quote → base tradable)
  // is sufficient to show the pair. The selector then picks a valid
  // direction based on what's actually possible.
  const baseSellQuoteBuy = checkSide(pair.base, "outbound") && checkSide(pair.quote, "inbound");
  const quoteSellBaseBuy = checkSide(pair.quote, "outbound") && checkSide(pair.base, "inbound");
  return baseSellQuoteBuy || quoteSellBaseBuy;
}

/**
 * Filter a pair list down to those the user can actually trade with their
 * current channels. Pass an empty `channels` array to bypass the filter
 * (used when channel data isn't yet loaded — we err on the side of showing
 * more pairs while the channel snapshot warms up).
 */
export function filterPairsByChannelLiquidity(
  pairs: SwapPair[],
  channels: SwapChannel[],
): SwapPair[] {
  if (channels.length === 0) return pairs;
  return pairs.filter((pair) => isPairTradable(pair, channels));
}

export function getInitialSwapSelection(
  pairs: SwapPair[],
  selectedAssetTicker?: string | null,
): SwapSelection {
  if (pairs.length === 0) {
    return { fromTicker: DEFAULT_FROM_TICKER, toTicker: "" };
  }

  const preferredPair = findPreferredDefaultPair(pairs);
  if (preferredPair) {
    if (isFlashnetPair(preferredPair) && selectedAssetTicker?.toUpperCase() === "USDB")
      return { fromTicker: "USDB", toTicker: "BTC" };
    return {
      fromTicker: DEFAULT_FROM_TICKER,
      toTicker: DEFAULT_TO_TICKER,
    };
  }

  const firstPair = pairs[0];
  const normalizedSelectedTicker = selectedAssetTicker?.toUpperCase();
  if (normalizedSelectedTicker) {
    const availableTickers = allTickers(pairs);
    if (availableTickers.includes(normalizedSelectedTicker)) {
      const nextTickers = tradableTickers(pairs, normalizedSelectedTicker);
      if (nextTickers.length > 0) {
        return {
          fromTicker: normalizedSelectedTicker,
          toTicker: nextTickers[0],
        };
      }
    }
  }

  return {
    fromTicker: firstPair.base.ticker,
    toTicker: firstPair.quote.ticker,
  };
}

export function reconcileSwapSelection(args: {
  pairs: SwapPair[];
  fromTicker: string;
  toTicker: string;
}): SwapSelection {
  const { pairs, fromTicker, toTicker } = args;
  if (pairs.length === 0) {
    return { fromTicker, toTicker: "" };
  }

  const currentPair = findPair(pairs, fromTicker, toTicker);
  if (currentPair) {
    return { fromTicker, toTicker };
  }

  const preferredPair = findPreferredDefaultPair(pairs);
  if (preferredPair) {
    return {
      fromTicker: DEFAULT_FROM_TICKER,
      toTicker: DEFAULT_TO_TICKER,
    };
  }

  const availableTickers = allTickers(pairs);
  if (availableTickers.includes(fromTicker)) {
    const nextToTickers = tradableTickers(pairs, fromTicker).filter(
      (ticker) => ticker !== fromTicker,
    );
    if (nextToTickers.length > 0) {
      return {
        fromTicker,
        toTicker: nextToTickers[0],
      };
    }
  }

  const firstPair = pairs[0];
  return {
    fromTicker: firstPair.base.ticker,
    toTicker: firstPair.quote.ticker,
  };
}

export function getMaxHtlcWarning(args: {
  selectedFromAsset: SwapPairAsset | null;
  flashnetSelectedPair: boolean;
  maxOutboundHtlcMsat: number;
  fromAmountApi: number;
  bitcoinUnit: BitcoinUnit;
  fromUnitLabel: string;
}): string | null {
  const {
    selectedFromAsset,
    flashnetSelectedPair,
    maxOutboundHtlcMsat,
    fromAmountApi,
    bitcoinUnit,
    fromUnitLabel,
  } = args;
  const isAboveMax =
    !!selectedFromAsset &&
    !flashnetSelectedPair &&
    isBtcTicker(selectedFromAsset.ticker) &&
    maxOutboundHtlcMsat > 0 &&
    fromAmountApi > maxOutboundHtlcMsat;

  if (!isAboveMax) return null;

  return `You can swap at most ${formatAmountForWarning(
    maxOutboundHtlcMsat,
    selectedFromAsset,
    bitcoinUnit,
    "msat",
  )} ${fromUnitLabel} in this channel (max_htlc limit).`;
}

export function getSwapProgressLabel(progress: SwapProgress): string {
  switch (progress) {
    case "init":
      return "(1/3) Requesting swap…";
    case "taker":
      return "(2/3) Performing atomic swap…";
    case "execute":
      return "(3/3) Completing the swap…";
    case "flashnet-settling":
      return "Settling on Spark…";
    case "done":
      return "Done!";
    default:
      return "Preparing…";
  }
}

export function getSwapExecutionFailureLabel(progress: SwapProgress): string {
  if (progress === "init") return "Requesting swap";
  if (progress === "taker") return "Atomic swap";
  if (progress === "execute") return "Completing the swap";
  if (progress === "flashnet-settling") return "Settling on Spark";
  return progress;
}

export function getActivePairForTicker(
  pairs: SwapPair[],
  ticker: string,
  oppositeTicker: string,
): SwapPairAsset | null {
  const pair = findPair(pairs, ticker, oppositeTicker);
  return pair ? getPairAsset(pair, ticker) : findPairAsset(pairs, ticker);
}

/**
 * Match a Spark balance by its canonical token id, never by its symbol.
 */
export function getFlashnetStoreAsset(args: {
  assetInventory: UnifiedAssetView[];
  pairAsset: SwapPairAsset | null;
  sparkNetwork: string | null | undefined;
}): UnifiedAssetView | null {
  const { pairAsset } = args;
  if (!pairAsset) return null;
  const spark = args.assetInventory.filter((asset) => asset.accountId === "SPARK");
  const sparkId = getAssetId(pairAsset);
  if (sparkId === BTC_ASSET_PUBKEY) return spark.find((asset) => asset.isNativeBtc) ?? null;
  const ids = [pairAsset.asset_id, pairAsset.protocol_ids.SPARK].filter(Boolean);
  return (
    spark.find(
      (asset) =>
        !asset.isNativeBtc &&
        ids.some((id) => isSameSparkToken(args.sparkNetwork, asset.asset_id, id)),
    ) ?? null
  );
}

export function getProtocolAsset(args: {
  flashnetSelectedPair: boolean;
  assets: Array<{ asset_id: string; balance?: Record<string, number | undefined> }>;
  assetId: string | null;
}): { asset_id: string; balance?: Record<string, number | undefined> } | null {
  if (args.flashnetSelectedPair || !args.assetId) return null;
  return args.assets.find((asset) => asset.asset_id === args.assetId) ?? null;
}
