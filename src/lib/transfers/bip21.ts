import { canonicalLiquidAssetId } from "@/lib/wallet/liquid-assets";

export interface Bip21Params {
  /** On-chain Bitcoin address (the primary BIP21 recipient) */
  address?: string;
  /** Arkade off-chain address (the BIP21 `ark=` parameter keeps the spec's name) */
  ark?: string;
  /** Spark native invoice (`spark=` query parameter) */
  spark?: string;
  /** Amount in BTC */
  amount?: number;
  label?: string;
  message?: string;
  /** BOLT11 invoice (`lightning=` query parameter) */
  lightning?: string;
  /** Asset identifier for taproot-assets / RGB assets */
  assetid?: string;
}

export interface Bip21ResolutionOptions {
  isArkadeConnected: boolean;
}

/**
 * Encode a BIP21 URI.
 * e.g. `bitcoin:bc1q...?ark=ark1...&amount=0.001`
 */
export function encodeBip21(params: Bip21Params): string {
  const { address = "", ark, spark, amount, label, message, lightning, assetid } = params;
  const qs = new URLSearchParams();
  if (ark) qs.set("ark", ark);
  if (spark) qs.set("spark", spark);
  if (amount !== undefined) qs.set("amount", formatBtcAmount(amount));
  if (label) qs.set("label", label);
  if (message) qs.set("message", message);
  if (lightning) qs.set("lightning", lightning);
  if (assetid) qs.set("assetid", assetid);
  const query = qs.toString();
  return `bitcoin:${address}${query ? "?" + query : ""}`;
}

function formatBtcAmount(btc: number): string {
  return btc.toFixed(8).replace(/\.?0+$/, "");
}

export interface LightningUriParams {
  /** BOLT11 Lightning invoice (required — forms the URI body) */
  lightning: string;
  /** Spark native invoice (`spark=` query parameter) */
  spark?: string;
  /** Amount in BTC */
  amount?: number;
}

/**
 * Encode a `lightning:` URI with optional Spark and amount query parameters.
 * e.g. `lightning:lnbc1...?spark=sp1...&amount=0.00003`
 */
export function encodeLightningUri(params: LightningUriParams): string {
  const { lightning, spark, amount } = params;
  const qs = new URLSearchParams();
  if (spark) qs.set("spark", spark);
  if (amount !== undefined) qs.set("amount", formatBtcAmount(amount));
  const query = qs.toString();
  return `lightning:${lightning}${query ? "?" + query : ""}`;
}

/**
 * Decode a BIP21 URI into its component parameters.
 * Returns `null` if the input is not a valid `bitcoin:` URI.
 *
 * Per BIP-21: unknown `req-*` parameters MUST cause the wallet to refuse
 * the URI — they signal payment-routing constraints the wallet can't honour.
 * Throws on unrecognised `req-*`. Address segment is URL-decoded.
 */
export function decodeBip21(uri: string): Bip21Params | null {
  if (!isBip21Uri(uri)) return null;
  const withoutScheme = uri.trim().slice("bitcoin:".length);
  const qIdx = withoutScheme.indexOf("?");
  const rawAddress = qIdx === -1 ? withoutScheme : withoutScheme.slice(0, qIdx);
  const queryStr = qIdx === -1 ? "" : withoutScheme.slice(qIdx + 1);

  const params: Bip21Params = {};
  if (rawAddress) {
    try {
      params.address = decodeURIComponent(rawAddress);
    } catch {
      // Malformed percent-encoding — accept the raw bytes; many wallets emit
      // bare addresses without encoding and the address parser will catch
      // garbage downstream.
      params.address = rawAddress;
    }
  }

  if (queryStr) {
    const qs = new URLSearchParams(queryStr);
    const KNOWN_REQ = new Set<string>([]); // no required params understood yet
    for (const key of qs.keys()) {
      if (key.startsWith("req-") && !KNOWN_REQ.has(key)) {
        throw new Error(`BIP-21: unsupported required parameter ${key}`);
      }
    }
    if (qs.has("ark")) params.ark = qs.get("ark")!;
    if (qs.has("spark")) params.spark = qs.get("spark")!;
    if (qs.has("amount")) {
      const amount = parseUriAmount(qs.get("amount")!);
      if (amount) params.amount = amount.value;
    }
    if (qs.has("label")) params.label = qs.get("label")!;
    if (qs.has("message")) params.message = qs.get("message")!;
    if (qs.has("lightning")) params.lightning = qs.get("lightning")!;
    if (qs.has("lno")) params.lightning = qs.get("lno")!; // BOLT-12 offer fallback
    if (qs.has("assetid")) params.assetid = qs.get("assetid")!;
  }

  return params;
}

/**
 * A URI `amount`, per BIP-21: a plain decimal in whole units, at most eight
 * places, positive. `parseFloat` would read `2junk` as 2, `1e3` as 1000 and
 * `Infinity` as a number; none of those is a payment anyone asked for.
 */
export function parseUriAmount(
  raw: string,
  maxDecimals = 8,
): { value: number; text: string } | undefined {
  const text = raw.trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return undefined;
  if ((match[2]?.length ?? 0) > maxDecimals) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return { value, text };
}

/** Returns true if the input string looks like a `bitcoin:` URI. */
export function isBip21Uri(input: string): boolean {
  return input.trim().toLowerCase().startsWith("bitcoin:");
}

// ---------------------------------------------------------------------------
// Liquid payment URI (`liquidnetwork:` / `liquidtestnet:`)
// ---------------------------------------------------------------------------

export type LiquidUriScheme = "liquidnetwork" | "liquidtestnet";

/** Parsed Liquid payment URI. */
export interface LiquidUriParams {
  /** Liquid address (confidential base58 `VJL…`/`VT…` or bech32/blech32 `lq1…`). */
  address: string;
  /** The scheme the URI came with: mainnet (`liquidnetwork`) or a test chain. */
  scheme: LiquidUriScheme;
  /**
   * Amount in WHOLE units of the referenced asset (e.g. `2` = 2 USDt, or 2 L-BTC
   * when no `assetid`), matching the `bitcoin:` convention of whole-BTC amounts.
   */
  amount?: number;
  /** The amount exactly as written, for callers that convert without floats. */
  amountText?: string;
  /** Liquid asset id (32-byte hex, lowercased). Absent → the policy asset (L-BTC). */
  assetid?: string;
}

const LIQUID_URI_SCHEMES = ["liquidnetwork:", "liquidtestnet:"] as const;

/** Returns true if the input looks like a `liquidnetwork:`/`liquidtestnet:` URI. */
export function isLiquidUri(input: string): boolean {
  const lower = input.trim().toLowerCase();
  return LIQUID_URI_SCHEMES.some((s) => lower.startsWith(s));
}

/**
 * Decode a Liquid payment URI into address + amount + assetid. Returns `null`
 * if the input is not a Liquid URI. Mirrors `decodeBip21`: unknown `req-*`
 * parameters are refused, the address segment is URL-decoded.
 * e.g. `liquidnetwork:VJL…?amount=2&assetid=ce09…`
 */
export function decodeLiquidUri(input: string): LiquidUriParams | null {
  const trimmed = input.trim();
  const scheme = LIQUID_URI_SCHEMES.find((s) => trimmed.toLowerCase().startsWith(s));
  if (!scheme) return null;

  const withoutScheme = trimmed.slice(scheme.length);
  const qIdx = withoutScheme.indexOf("?");
  const rawAddress = qIdx === -1 ? withoutScheme : withoutScheme.slice(0, qIdx);
  const queryStr = qIdx === -1 ? "" : withoutScheme.slice(qIdx + 1);

  let address = rawAddress;
  try {
    address = decodeURIComponent(rawAddress);
  } catch {
    // Malformed percent-encoding — keep the raw bytes; the address parser
    // downstream rejects genuine garbage.
  }
  if (!address) return null;

  const params: LiquidUriParams = {
    address,
    scheme: scheme.slice(0, -1) as LiquidUriScheme,
  };
  if (queryStr) {
    const qs = new URLSearchParams(queryStr);
    for (const key of qs.keys()) {
      if (key.startsWith("req-")) {
        throw new Error(`Liquid URI: unsupported required parameter ${key}`);
      }
    }
    if (qs.has("amount")) {
      // A malformed amount is refused rather than ignored: the URI asked for a
      // specific sum, and a payment of some other sum is not what it asked for.
      const amount = parseUriAmount(qs.get("amount")!);
      if (!amount) throw new Error("Liquid URI: amount must be a plain positive decimal");
      params.amount = amount.value;
      params.amountText = amount.text;
    }
    // Elements/Green also emit `asset` as an alias for `assetid`.
    const rawAssetId = qs.get("assetid") ?? qs.get("asset");
    if (rawAssetId !== null) {
      const assetid = canonicalLiquidAssetId(rawAssetId);
      if (!assetid) throw new Error("Liquid URI: assetid must be a 32-byte hex id");
      params.assetid = assetid;
    }
  }

  return params;
}

// ---------------------------------------------------------------------------
// Per-account receive URI builders
// ---------------------------------------------------------------------------

function satsToBtc(sats: number | undefined): number | undefined {
  return sats && sats > 0 ? sats / 100_000_000 : undefined;
}

export interface RgbReceiveUriInput {
  onchain?: string | null;
  lightning?: string | null;
  amountSats?: number;
}

/**
 * RGB/RLN unified receive URI.
 * Shape: `bitcoin:<onchain>?lightning=<invoice>&amount=<btc>`
 */
export function buildRgbReceiveUri(input: RgbReceiveUriInput): string {
  return encodeBip21({
    address: input.onchain ?? "",
    lightning: input.lightning ?? undefined,
    amount: satsToBtc(input.amountSats),
  });
}

export interface ArkadeReceiveUriInput {
  boarding?: string | null;
  ark?: string | null;
  lightning?: string | null;
  amountSats?: number;
}

/**
 * Arkade unified receive URI.
 * Shape: `bitcoin:<boarding>?ark=<vtxo>&lightning=<invoice>&amount=<btc>`
 */
export function buildArkadeReceiveUri(input: ArkadeReceiveUriInput): string {
  return encodeBip21({
    address: input.boarding ?? "",
    ark: input.ark ?? undefined,
    lightning: input.lightning ?? undefined,
    amount: satsToBtc(input.amountSats),
  });
}

export interface SparkReceiveUriInput {
  spark?: string | null;
  lightning?: string | null;
  onchain?: string | null;
  amountSats?: number;
}

/**
 * Spark unified receive URI.
 * - With on-chain address: `bitcoin:<onchain>?lightning=<invoice>&spark=<sp1>&amount=<btc>`
 * - With Lightning only: `lightning:<invoice>?spark=<sp1>&amount=<btc>`
 * - Otherwise: raw Spark invoice.
 */
export function buildSparkReceiveUri(input: SparkReceiveUriInput): string {
  if (input.onchain) {
    return encodeBip21({
      address: input.onchain,
      lightning: input.lightning ?? undefined,
      spark: input.spark ?? undefined,
      amount: satsToBtc(input.amountSats),
    });
  }
  if (input.lightning) {
    return encodeLightningUri({
      lightning: input.lightning,
      spark: input.spark ?? undefined,
      amount: satsToBtc(input.amountSats),
    });
  }
  return input.spark ?? "";
}

// ---------------------------------------------------------------------------
// BIP21 option decomposition
// ---------------------------------------------------------------------------

export type Bip21OptionType = "lightning" | "bitcoin" | "ark" | "spark";

export interface Bip21Option {
  type: Bip21OptionType;
  /** The raw address / invoice string to use as the withdraw destination */
  value: string;
  /** Short human-readable label shown in the picker */
  label: string;
}

/**
 * Return every usable payment option embedded in a BIP21 URI, in preference
 * order: Spark → Arkade → Lightning → on-chain.  Returns an empty array when no
 * options are present.
 */
export function listBip21Options(params: Bip21Params): Bip21Option[] {
  const opts: Bip21Option[] = [];
  if (params.spark) opts.push({ type: "spark", value: params.spark, label: "Spark" });
  if (params.ark) opts.push({ type: "ark", value: params.ark, label: "Arkade" });
  if (params.lightning)
    opts.push({ type: "lightning", value: params.lightning, label: "Lightning" });
  if (params.address)
    opts.push({ type: "bitcoin", value: params.address, label: "On-chain Bitcoin" });
  return opts;
}

/**
 * Resolve the most appropriate destination from a BIP21 URI.
 * Prefer Arkade when the wallet can handle it, then a Lightning invoice,
 * then the on-chain Bitcoin address. If only Arkade is present, return it
 * even when Arkade is disconnected so the caller can surface a useful error.
 */
export function resolvePreferredBip21Destination(
  params: Bip21Params,
  options: Bip21ResolutionOptions,
): string | null {
  if (params.ark && options.isArkadeConnected) return params.ark;
  if (params.lightning) return params.lightning;
  if (params.address) return params.address;
  if (params.ark) return params.ark;
  return null;
}
