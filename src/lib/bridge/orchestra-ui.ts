/**
 * Shared presentation helpers for the Flashnet Orchestra flows.
 *
 * Both the deposit Bridge (external chain → Spark) and the cross-chain
 * Withdraw (Spark → external chain) render the same chain/asset artwork,
 * status pipeline, and amount formatting. These helpers live here so the two
 * flows share ONE source of truth instead of each carrying its own copy.
 */
import { keccak_256 } from "@noble/hashes/sha3.js";
import { colors, iconColors } from "kaleido-ui/tokens";
import { formatSmallUnits } from "@/lib/assets/amounts";
import {
  ORCHESTRA_AUTH_ERROR_CODE,
  ORCHESTRA_ORIGIN_ERROR_CODE,
  type OrchestraOrderStatus,
} from "@/protocols/spark/orchestra-client";

export { formatSmallUnits };

// ---------------------------------------------------------------------------
// Address / amount helpers
// ---------------------------------------------------------------------------

/** Apply EIP-55 mixed-case checksum to an Ethereum address. Non-EVM addresses are returned unchanged. */
export function toChecksumAddress(address: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return address;
  const lower = address.slice(2).toLowerCase();
  const hash = keccak_256(new TextEncoder().encode(lower));
  let result = "0x";
  for (let i = 0; i < lower.length; i++) {
    const nibble =
      i % 2 === 0 ? (hash[Math.floor(i / 2)] >> 4) & 0xf : hash[Math.floor(i / 2)] & 0xf;
    result += nibble >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return result;
}

/**
 * Validate an EVM address, honouring its EIP-55 checksum when present.
 *
 * An all-lowercase (or all-uppercase) body carries no checksum information, so
 * it is accepted and canonicalised later. A *mixed-case* body must match its
 * EIP-55 checksum exactly — otherwise it's very likely a typo (EIP-55's whole
 * purpose), and for a fund-moving recipient we reject it rather than silently
 * "fixing" it into a different, unrecoverable address.
 */
export function isValidEvmAddress(address: string): boolean {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return false;
  const body = address.slice(2);
  if (body === body.toLowerCase() || body === body.toUpperCase()) return true;
  return toChecksumAddress(address) === address;
}

/**
 * Convert a user-typed decimal amount into smallest-unit raw integer string,
 * without the binary-float precision loss of `parseFloat * 10^decimals`.
 * Splits on the decimal point, pads/truncates the fractional part to
 * `decimals` digits, and concatenates — preserves full precision for
 * 18-decimal chains.
 */
const MAX_FIXED_DECIMALS = 30;

export function toFixedDecimalUnits(amount: string, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_FIXED_DECIMALS) return "0";
  const trimmed = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return "0";
  const [intPart, fracPart = ""] = trimmed.split(".");
  const fracPadded = (fracPart + "0".repeat(decimals)).slice(0, decimals);
  const raw = `${intPart}${fracPadded}`.replace(/^0+(?=\d)/, "");
  return raw.length === 0 ? "0" : raw;
}

/**
 * Exact inverse of `toFixedDecimalUnits`: a smallest-unit integer string →
 * plain decimal string with no grouping and no rounding, safe to feed straight
 * back into an amount input. Avoids the `raw / 10**decimals` float round-trip
 * that can push a "Max" value *past* the real balance or emit scientific
 * notation for tiny amounts (e.g. `1e-8`), which the input then rejects.
 */
export function fromFixedDecimalUnits(raw: string, decimals: number): string {
  const digits = (String(raw).match(/\d+/)?.[0] ?? "0").replace(/^0+(?=\d)/, "");
  if (!Number.isInteger(decimals) || decimals <= 0 || decimals > MAX_FIXED_DECIMALS) return digits;
  const padded = digits.padStart(decimals + 1, "0");
  const intPart = padded.slice(0, padded.length - decimals);
  const fracPart = padded.slice(padded.length - decimals).replace(/0+$/, "");
  return fracPart ? `${intPart}.${fracPart}` : intPart;
}

/** Format a sats amount as grouped digits with a `sats` suffix. */
export function formatSats(raw: string): string {
  return `${parseInt(raw, 10).toLocaleString("en-US")} sats`;
}

/**
 * Smallest-unit decimals for the tickers Orchestra prices fees in. BTC is the
 * only 8-decimal one; the stablecoins it routes through are all 6.
 */
export function orchestraAssetDecimals(ticker: string | undefined): number {
  return (ticker ?? "").toUpperCase() === "BTC" ? 8 : 6;
}

// ---------------------------------------------------------------------------
// Fees
// ---------------------------------------------------------------------------

/** The fee fields Orchestra returns on both an estimate and a quote. */
export interface OrchestraFeeSource {
  /** Total charged, in `feeAsset` smallest units — the number that actually matters. */
  totalFeeAmount?: string;
  /** Bridge fee before the rounding component. */
  feeAmount?: string;
  /** Present on some routes; already included in totalFeeAmount. */
  roundingFeeAmount?: string;
  /** Ticker the fee is denominated in (often NOT the asset being sent). */
  feeAsset?: string;
  feeBps?: number;
}

/** USD-pegged tickers Orchestra routes through, comparable ~1:1 for a ratio. */
const USD_STABLES = new Set(["USDC", "USDT", "USDB", "DAI", "USDE", "PATHUSD", "USDC.E"]);

/** The swap legs a fee can be measured against, in smallest units. */
export interface OrchestraFeeContext {
  /** Amount being sent, and its ticker. */
  sourceAmountRaw?: string;
  sourceAsset?: string;
  /** Amount to be delivered (post-fee), and its ticker. */
  destAmountRaw?: string;
  destAsset?: string;
}

export interface OrchestraFeeDisplay {
  /** Headline, e.g. "0.0198 USDC (~1%)". */
  text: string;
  /** Present when the fee is charged in an asset the user isn't sending. */
  note?: string;
}

/**
 * Describe the fee Orchestra actually quoted.
 *
 * Two traps this avoids:
 *
 *  1. `feeBps` is a *rate that only applies above a floor*. The API returns
 *     10 bps whether you bridge 2 USDT or 100 USDT, but the fee bottoms out at
 *     a flat ~0.01 USDC — 0.5% of a 2 USDT swap, not 0.1%. Printing the nominal
 *     bps next to the absolute amount makes the two contradict each other, so
 *     the percentage here is always derived from the real amounts, and omitted
 *     when nothing comparable is available.
 *
 *  2. The fee is denominated in `feeAsset`, which is usually the stablecoin the
 *     swap routes through (USDC) rather than the asset being sent (USDT) or
 *     received. We can't invent a converted figure, so the amount keeps its own
 *     ticker and `note` explains where it is charged.
 *
 * Returns null when there is no usable fee, so callers can hide the row rather
 * than print a fake "0".
 */
export function describeOrchestraFee(
  fee: OrchestraFeeSource | null | undefined,
  ctx?: OrchestraFeeContext,
): OrchestraFeeDisplay | null {
  if (!fee) return null;
  const raw = fee.totalFeeAmount ?? fee.feeAmount;
  const feeUnits = raw != null ? Number(raw) : NaN;
  const asset = (fee.feeAsset ?? "").toUpperCase();

  if (!Number.isFinite(feeUnits) || feeUnits <= 0) {
    // No amount to show — the nominal rate is all we have.
    return typeof fee.feeBps === "number" && fee.feeBps > 0
      ? { text: `${(fee.feeBps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%` }
      : null;
  }

  const decimals = orchestraAssetDecimals(asset);
  const amountText =
    asset === "BTC"
      ? formatSats(String(raw))
      : `${formatSmallUnits(String(raw), decimals)}${asset ? ` ${asset}` : ""}`;

  // Measure against whichever leg the fee's own asset can be compared with:
  // same ticker → exact; another USD stablecoin → approximate at ~1:1.
  const comparable = (legAsset?: string): "exact" | "approx" | null => {
    const leg = (legAsset ?? "").toUpperCase();
    if (!leg || !asset) return null;
    if (leg === asset) return "exact";
    return USD_STABLES.has(leg) && USD_STABLES.has(asset) ? "approx" : null;
  };

  let share: { pct: number; kind: "exact" | "approx" } | null = null;
  const sourceMatch = comparable(ctx?.sourceAsset);
  const destMatch = comparable(ctx?.destAsset);
  if (sourceMatch && ctx?.sourceAmountRaw != null) {
    const sent = Number(ctx.sourceAmountRaw);
    if (Number.isFinite(sent) && sent > 0) {
      share = { pct: (feeUnits / sent) * 100, kind: sourceMatch };
    }
  } else if (destMatch && ctx?.destAmountRaw != null) {
    // `destAmountRaw` is post-fee, so the gross is out + fee.
    const received = Number(ctx.destAmountRaw);
    if (Number.isFinite(received) && received > 0) {
      share = { pct: (feeUnits / (received + feeUnits)) * 100, kind: destMatch };
    }
  }

  const text = share
    ? `${amountText} (${share.kind === "approx" ? "~" : ""}${share.pct.toLocaleString("en-US", {
        maximumFractionDigits: share.pct < 1 ? 2 : 1,
      })}%)`
    : amountText;

  // Only worth explaining when it isn't the asset the user is handing over.
  const sourceTicker = (ctx?.sourceAsset ?? "").toUpperCase();
  const note =
    asset && sourceTicker && asset !== sourceTicker
      ? `charged in ${asset} on the routing leg`
      : undefined;

  return { text, note };
}

// ---------------------------------------------------------------------------
// Route hops
// ---------------------------------------------------------------------------

/**
 * The hop path a swap actually takes, e.g. `["USDT","USDC","USDB","BTC"]`.
 *
 * `/estimate` and `/quote` return `route` as a plain array of tickers, while
 * `/routes` returns route *objects* — both shapes reach this code, so accept
 * either and fall back to the two endpoints of the object form.
 */
export function routeHops(route: unknown): string[] {
  if (Array.isArray(route)) {
    return route.filter((hop): hop is string => typeof hop === "string" && hop.length > 0);
  }
  if (route && typeof route === "object") {
    const r = route as { sourceAsset?: string; destinationAsset?: string };
    return [r.sourceAsset, r.destinationAsset].filter(
      (hop): hop is string => typeof hop === "string" && hop.length > 0,
    );
  }
  return [];
}

// ---------------------------------------------------------------------------
// Chain / asset artwork
// ---------------------------------------------------------------------------

// Icons are bundled with the extension (public/icons/crypto) rather than
// fetched from GitHub at runtime — raw.githubusercontent.com rate-limits
// (429s) caused intermittent blank/broken icons, and this also keeps the
// popup working offline without leaking requests on every render.
export const ICON_BASE = "/icons/crypto";

/** Map chain identifiers to display labels and icon filenames. */
export const CHAIN_META: Record<string, { label: string; iconFile: string }> = {
  ethereum: { label: "Ethereum", iconFile: "ethereum" },
  base: { label: "Base", iconFile: "base" },
  arbitrum: { label: "Arbitrum", iconFile: "arbitrum" },
  optimism: { label: "Optimism", iconFile: "optimism" },
  polygon: { label: "Polygon", iconFile: "polygon" },
  solana: { label: "Solana", iconFile: "solana" },
  tron: { label: "Tron", iconFile: "tron" },
  plasma: { label: "Plasma", iconFile: "plasma" },
  tempo: { label: "Tempo", iconFile: "tempo" },
  bitcoin: { label: "Bitcoin", iconFile: "bitcoin" },
  lightning: { label: "Lightning", iconFile: "lightning" },
  spark: { label: "Spark", iconFile: "spark" },
  avalanche: { label: "Avalanche", iconFile: "avalanche" },
  bsc: { label: "BNB Chain", iconFile: "bnb" },
  hypercore: { label: "HyperCore", iconFile: "hypercore" },
  hyperevm: { label: "HyperEVM", iconFile: "hyperevm" },
  litecoin: { label: "Litecoin", iconFile: "litecoin" },
  monad: { label: "Monad", iconFile: "monad" },
  ton: { label: "TON", iconFile: "ton" },
  xrp: { label: "XRP", iconFile: "xrp" },
  zcash: { label: "Zcash", iconFile: "zcash" },
};

/** Map asset tickers to icon filenames (lowercase). */
export const ASSET_ICON: Record<string, string> = {
  BTC: "btc",
  USDC: "usdc",
  USDT: "usdt",
  ETH: "eth",
  SOL: "sol",
  USDB: "usdb",
  TRX: "trx",
  PathUSD: "usdc",
  "USDC.e": "usdce",
  DAI: "dai",
  WBTC: "wbtc",
  USDe: "usde",
  // Chain artwork doubles as the asset artwork for native coins.
  LTC: "litecoin",
  MON: "monad",
  ZEC: "zcash",
};

/** Basenames actually shipped in public/icons/crypto — the lowercase-ticker
 * fallback in assetIconUrl only fires for these, so an unmapped ticker never
 * produces a broken <img>. Keep in sync with the directory contents. */
export const KNOWN_ASSET_FILES = new Set([
  "arbitrum",
  "avalanche",
  "base",
  "bitcoin",
  "bnb",
  "btc",
  "dai",
  "eth",
  "ethereum",
  "hypercore",
  "hyperevm",
  "lightning",
  "litecoin",
  "monad",
  "optimism",
  "plasma",
  "polygon",
  "sol",
  "solana",
  "spark",
  "tempo",
  "ton",
  "tron",
  "trx",
  "usdb",
  "usdc",
  "usdce",
  "usde",
  "usdt",
  "wbtc",
  "xrp",
  "zcash",
]);

/** Network-tag color: curated bridgeChain token first, then the color
 * derived from the icon artwork (iconColors, generated in kaleido-ui). */
export function chainColor(chain: string): string | undefined {
  const key = chain.toLowerCase();
  const curated = (colors.bridgeChain as Record<string, string>)[key];
  if (curated) return curated;
  const iconFile = CHAIN_META[key]?.iconFile;
  return iconFile ? iconColors[iconFile] : undefined;
}

/** Icon URL only for chains we ship artwork for — others fall back to the
 * selector's initial-letter badge instead of a broken image. */
export function chainIconUrlIfKnown(chain: string): string | undefined {
  const meta = CHAIN_META[chain.toLowerCase()];
  return meta?.iconFile ? `${ICON_BASE}/${meta.iconFile}.png` : undefined;
}

export function chainIconUrl(chain: string): string {
  const file = CHAIN_META[chain.toLowerCase()]?.iconFile ?? chain.toLowerCase();
  return `${ICON_BASE}/${file}.png`;
}

/** Icon URL only for assets we ship artwork for — unknown tickers return
 * undefined so AssetIcon's built-in fallback renders instead of a broken img. */
export function assetIconUrl(ticker: string): string | undefined {
  const file =
    ASSET_ICON[ticker] ??
    (KNOWN_ASSET_FILES.has(ticker.toLowerCase()) ? ticker.toLowerCase() : undefined);
  return file ? `${ICON_BASE}/${file}.png` : undefined;
}

// Fall back to a Title-cased raw id for chains Orchestra adds before we ship
// metadata for them, so a new chain reads "Sonic" rather than "sonic".
export function chainLabel(chain: string): string {
  return CHAIN_META[chain.toLowerCase()]?.label ?? chain.charAt(0).toUpperCase() + chain.slice(1);
}

// ---------------------------------------------------------------------------
// Order status pipeline
// ---------------------------------------------------------------------------

export const STATUS_LABELS: Record<OrchestraOrderStatus, string> = {
  processing: "Processing",
  confirming: "Confirming",
  bridging: "Bridging",
  swapping: "Swapping",
  awaiting_approval: "Awaiting Approval",
  refunding: "Refunding",
  delivering: "Delivering",
  completed: "Completed",
  failed: "Failed",
  refunded: "Refunded",
  expired: "Expired",
};

export const STATUS_PIPELINE: OrchestraOrderStatus[] = [
  "processing",
  "confirming",
  "bridging",
  "swapping",
  "delivering",
  "completed",
];

export const TERMINAL_STATUSES = new Set<OrchestraOrderStatus>([
  "completed",
  "failed",
  "refunded",
  "expired",
]);

// ---------------------------------------------------------------------------
// Status-poll failure reporting
// ---------------------------------------------------------------------------

/**
 * Consecutive failed status polls (3 s apart) tolerated before telling the
 * user. A single blip is normal; ~10 s of failures means the status on screen
 * is stale and the user needs to know rather than watch a spinner.
 */
export const POLL_FAILURES_BEFORE_SURFACING = 3;

/**
 * Condense a raw poll error into one short, user-facing clause for the tracker
 * banner. Raw messages carry the API path, HTTP code and marker tokens, none of
 * which mean anything to a user.
 */
export function describePollFailure(rawMessage: string): string {
  if (rawMessage.includes(ORCHESTRA_ORIGIN_ERROR_CODE)) return "tracking unavailable";
  if (rawMessage.includes(ORCHESTRA_AUTH_ERROR_CODE)) return "service rejected the request";
  if (/failed to fetch|network/i.test(rawMessage)) return "no connection";
  return "status service unreachable";
}

/** Failed automatic refreshes of an expired quote before the user has to ask again. */
export const MAX_QUOTE_REFRESHES = 5;

/** Wait before refreshing an expired quote after `failures` in a row; null to stop. */
export function quoteRefreshDelayMs(failures: number): number | null {
  if (failures <= 0) return 0;
  if (failures >= MAX_QUOTE_REFRESHES) return null;
  return Math.min(2_000 * 2 ** (failures - 1), 30_000);
}
