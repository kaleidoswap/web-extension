import { MAKER_LIQUID_TESTNET_USDT_ASSET_ID } from "@/lib/assets/known-assets";
/**
 * maker-rs v2 venue — the asset routes: USDT on RGB or L-USDT in, Lightning
 * out (submarine), and Lightning in, L-USDT out (reverse).
 *
 * Pure checks only: the pair terms these routes are priced from, the bounds a
 * create response must sit inside, and the wallet capabilities a route needs
 * before anything is created. The create, fund, refund and claim paths live
 * next to their BTC twins in maker-v2.ts, maker-v2-settle.ts and routes.ts.
 *
 * ## Pair ids
 *
 * The maker publishes these as `USDT-RGB@L1/BTC@LN`, `L-USDT@LIQUID/BTC@LN` and
 * `BTC@LN/L-USDT@LIQUID` in its `/v2/swap/{submarine,reverse}` tables, keyed by
 * symbol: `submarine["USDT-RGB"].BTC`, `submarine["L-USDT"].BTC`,
 * `reverse.BTC["L-USDT"]`. A create names the symbols (`from`/`to`), never
 * the pair id, and the maker resolves them through the same table — the
 * reason a stored record's `pairId` is the symbol pair `${from}/${to}` ("USDT-RGB/BTC"), as
 * it already is for "L-BTC/BTC". The published id is kept on the record as
 * `makerPairId`, and the pair's `hash` goes out as `pairHash`, so the maker
 * refuses the create if the rate card moved between pricing and create.
 *
 * ## Units
 *
 * USDT on RGB has six decimals, L-USDT eight. A submarine pair's `rate` is
 * sats per from-asset unit (`USDT-RGB` 0.0012 ≈ 1,200 sat per USDT); a
 * reverse pair's is to-asset units per sat (`L-USDT` 82,404 ≈ 82,404 USD per
 * BTC). Limits are in the from-asset's units: sats for a reverse swap, asset
 * units for an asset submarine.
 */

import type { Network } from "kaleidoswap";
import { liquidPolicyAssetId } from "@/lib/wallet/liquid-assets";

/** The asset submarine routes: what this wallet locks to have an invoice paid. */
export type AssetSubmarineFrom = "USDT-RGB" | "L-USDT";

export function isAssetSubmarineFrom(symbol: string): symbol is AssetSubmarineFrom {
  return symbol === "USDT-RGB" || symbol === "L-USDT";
}

/** The canonical pair ids the maker publishes for these routes, for display and logs. */
export const MAKER_PAIR_IDS = {
  usdtRgbToLightning: "USDT-RGB@L1/BTC@LN",
  liquidUsdtToLightning: "L-USDT@LIQUID/BTC@LN",
  lightningToLiquidUsdt: "BTC@LN/L-USDT@LIQUID",
  btcToLiquidUsdt: "BTC@L1/L-USDT@LIQUID",
  liquidUsdtToBtc: "L-USDT@LIQUID/BTC@L1",
  btcToLbtc: "BTC@L1/L-BTC@LIQUID",
} as const;

/** The chain-swap directions this wallet runs: lock `from` on one chain, claim `to` on the other. */
export const CHAIN_SWAP_ROUTES = [
  { from: "BTC", to: "L-USDT" },
  { from: "L-USDT", to: "BTC" },
  { from: "BTC", to: "L-BTC" },
] as const;

export type ChainSwapFrom = (typeof CHAIN_SWAP_ROUTES)[number]["from"];
export type ChainSwapTo = (typeof CHAIN_SWAP_ROUTES)[number]["to"];

export function isChainSwapRoute(from: string, to: string): boolean {
  return CHAIN_SWAP_ROUTES.some((route) => route.from === from && route.to === to);
}

/** The maker's published id for a chain direction, for display and logs. */
export function chainMakerPairId(from: string, to: string): string {
  if (from === "L-USDT" && to === "BTC") return MAKER_PAIR_IDS.liquidUsdtToBtc;
  if (from === "BTC" && to === "L-BTC") return MAKER_PAIR_IDS.btcToLbtc;
  return MAKER_PAIR_IDS.btcToLiquidUsdt;
}

/** Tether's L-USDT on each Liquid network this wallet swaps on. Pinned here, never the maker's word. */
export const L_USDT_ASSETS: Readonly<Partial<Record<Network, string>>> = {
  signet: MAKER_LIQUID_TESTNET_USDT_ASSET_ID,
};

/** L-BTC, the Liquid policy asset every Liquid fee is paid in. */
export function lbtcAssetIdFor(network: Network): string {
  return liquidPolicyAssetId(network);
}

/** Decimals of each asset's smallest unit. */
export const ASSET_DECIMALS = { "USDT-RGB": 6, "L-USDT": 8 } as const;

/**
 * L-BTC the Liquid account must hold before an L-USDT route starts: the
 * lockup (or claim) transaction's fee, and the fee of the PSET that refunds
 * or claims an L-USDT HTLC, both paid in L-BTC because an asset output cannot
 * pay a Liquid fee. A few hundred sats at Liquid's rates; the margin covers a
 * fee spike and the maker's quoted fee cap.
 */
export const LIQUID_FEE_RESERVE_SAT = 1_000;

/** The ceiling this wallet puts on a refund or claim PSET's L-BTC fee. */
export const LIQUID_ASSET_SPEND_MAX_FEE_SAT = 1_000;

/**
 * Most sats this wallet puts on a USDT-RGB HTLC output. The maker names the
 * least it accepts (`rgb.htlcSat`); the create is refused above this, and the
 * value pays the refund's own fee if the swap fails.
 */
export const RGB_SUBMARINE_MAX_HTLC_SAT = 5_000;

/** Same headroom the BTC routes give the maker's fees (maker-v2.ts). */
const MAX_FEE_BPS = 500;
const MAX_FLAT_SAT = 2_000;
/** The highest partner fee the maker's partner program allows. */
const MAX_PARTNER_FEE_BPS = 1_000;

/**
 * The partner's part of a pair's `fees.percentage`, in basis points, from the
 * `fees.partnerPercentage` the maker publishes for this client's key. 0 when
 * the pair declares none.
 */
export function pairPartnerFeeBps(pair: unknown): number {
  const fees = (pair as { fees?: { partnerPercentage?: unknown } } | undefined)?.fees;
  const percent = num(fees?.partnerPercentage);
  return percent !== null && percent > 0 ? Math.round(percent * 100) : 0;
}

/**
 * The most a swap may cost on its amount: the maker's own headroom plus the
 * partner fee its pair declares, which the review shows. An undeclared fee
 * gets no extra room.
 */
export function maxFeeBps(partnerFeeBps = 0): number {
  if (!Number.isFinite(partnerFeeBps) || partnerFeeBps <= 0) return MAX_FEE_BPS;
  return MAX_FEE_BPS + Math.min(partnerFeeBps, MAX_PARTNER_FEE_BPS);
}
/** The BTC routes' per-swap ceiling, in invoice sats. */
export const MAX_ASSET_SWAP_SAT = 1_000_000;

export interface AssetPairTerms {
  /** The maker's own id for the pair, as published. */
  readonly pairId?: string;
  /** Rate-card hash, sent back as `pairHash` on create. */
  readonly hash?: string;
  readonly rate: number;
  readonly minimal: number;
  readonly maximal: number;
  readonly feePercent: number;
  /** The partner's part of `feePercent`, in basis points. */
  readonly partnerFeeBps?: number;
  /** Sats the maker adds for its own transactions. */
  readonly minerFeeSat: number;
  readonly assetId?: string;
  readonly feeAssetId?: string;
}

function num(value: unknown): number | null {
  const n =
    typeof value === "string" ? Number(value) : typeof value === "bigint" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function readPair(pair: unknown): AssetPairTerms | null {
  if (!pair || typeof pair !== "object") return null;
  const p = pair as {
    pairId?: unknown;
    hash?: unknown;
    rate?: unknown;
    limits?: { minimal?: unknown; maximal?: unknown };
    fees?: { percentage?: unknown; minerFees?: unknown };
    fromAssetId?: unknown;
    toAssetId?: unknown;
    feeAssetId?: unknown;
  };
  const rate = num(p.rate);
  const minimal = num(p.limits?.minimal);
  const maximal = num(p.limits?.maximal);
  const feePercent = num(p.fees?.percentage);
  if (!rate || rate <= 0 || minimal === null || maximal === null || feePercent === null)
    return null;
  const miner = p.fees?.minerFees;
  let minerFeeSat = num(miner);
  if (minerFeeSat === null && miner && typeof miner === "object") {
    const { lockup, claim } = miner as { lockup?: unknown; claim?: unknown };
    minerFeeSat = (num(lockup) ?? 0) + (num(claim) ?? 0);
  }
  const assetId = p.fromAssetId ?? p.toAssetId;
  return {
    ...(typeof p.pairId === "string" ? { pairId: p.pairId } : {}),
    ...(typeof p.hash === "string" ? { hash: p.hash } : {}),
    rate,
    minimal,
    maximal,
    feePercent,
    ...(pairPartnerFeeBps(p) > 0 ? { partnerFeeBps: pairPartnerFeeBps(p) } : {}),
    minerFeeSat: minerFeeSat ?? 0,
    ...(typeof assetId === "string" ? { assetId } : {}),
    ...(typeof p.feeAssetId === "string" ? { feeAssetId: p.feeAssetId } : {}),
  };
}

type PairTable = Record<string, Record<string, unknown> | undefined> | undefined;

/**
 * The pair table without the USDT-RGB pairs that publish another contract than
 * `contractId`: the wallet would refuse their lock after the swap is created.
 * A maker that publishes no id keeps its pairs, and the create still checks.
 */
export function withoutForeignUsdtRgb(table: unknown, contractId: string): unknown {
  if (!table || typeof table !== "object") return table;
  return Object.fromEntries(
    Object.entries(table).map(([from, pairs]) => [
      from,
      pairs && typeof pairs === "object"
        ? Object.fromEntries(
            Object.entries(
              pairs as Record<string, { fromAssetId?: unknown; toAssetId?: unknown } | null>,
            ).filter(([to, pair]) => {
              const id =
                from === "USDT-RGB"
                  ? pair?.fromAssetId
                  : to === "USDT-RGB"
                    ? pair?.toAssetId
                    : undefined;
              return id === undefined || id === null || id === contractId;
            }),
          )
        : pairs,
    ]),
  );
}

/** `submarine[from].BTC`: lock `from`, have a Lightning invoice paid. */
export function readAssetSubmarinePair(
  submarine: unknown,
  from: AssetSubmarineFrom,
): AssetPairTerms | null {
  return readPair((submarine as PairTable)?.[from]?.BTC);
}

/** `reverse.BTC["L-USDT"]`: pay a Lightning invoice, receive L-USDT. */
export function readLiquidUsdtReversePair(reverse: unknown): AssetPairTerms | null {
  return readPair((reverse as PairTable)?.BTC?.["L-USDT"]);
}

/** `chain[from][to]`: lock `from` on one chain, claim `to` on the other. */
export function readChainPair(chain: unknown, from: string, to: string): AssetPairTerms | null {
  return readPair((chain as PairTable)?.[from]?.[to]);
}

/** `chain.BTC["L-USDT"]`: lock on-chain BTC, receive L-USDT on Liquid. */
export function readChainBtcLiquidUsdtPair(chain: unknown): AssetPairTerms | null {
  return readChainPair(chain, "BTC", "L-USDT");
}

/**
 * Check a chain swap's two locks against what was asked and the advertised
 * rate. The lock is exactly the requested amount (the request fixed it). The
 * claim-side lock sits inside the rate's fee headroom and above what the user
 * approved.
 *
 * `rate` is claim units per lock unit, as the maker publishes it. The flat
 * headroom is {@link MAX_FLAT_SAT} sat, converted into claim units: an L-USDT
 * claim values a sat at `satToUnits` units, a BTC or L-BTC claim at one.
 */
export function assertChainLockupAmount(args: {
  from?: string;
  to?: string;
  lockAmount: number;
  /** What the request asked this wallet to lock, in the lock asset's smallest unit. */
  amountSats: number;
  receiveAmount: number;
  /** Claim units per lock unit. */
  unitsPerSat: number;
  /** Claim units per sat, for the flat headroom; defaults to `unitsPerSat` on a BTC lock. */
  satToUnits?: number;
  minReceive?: number;
  partnerFeeBps?: number;
}): void {
  const { lockAmount, amountSats, receiveAmount, unitsPerSat, minReceive } = args;
  const to = args.to ?? "L-USDT";
  if (lockAmount !== amountSats) {
    throw new Error(
      `the maker asks this wallet to lock ${lockAmount}, not the ${amountSats} requested. Refusing.`,
    );
  }
  const label = to === "L-USDT" ? "L-USDT units" : "sat";
  if (!Number.isSafeInteger(receiveAmount) || receiveAmount <= 0) {
    throw new Error(`the maker quoted an unusable ${label} claim of ${receiveAmount}`);
  }
  if (!Number.isFinite(unitsPerSat) || unitsPerSat <= 0) {
    throw new Error(`the maker advertises no ${label} rate`);
  }
  const satToUnits =
    args.satToUnits ?? (args.from === "L-USDT" || to !== "L-USDT" ? 1 : unitsPerSat);
  const gross = amountSats * unitsPerSat;
  const floor = Math.floor(
    gross * (1 - maxFeeBps(args.partnerFeeBps) / 10_000) - MAX_FLAT_SAT * satToUnits,
  );
  const ceiling = Math.ceil(gross * 1.01);
  if (receiveAmount < floor || receiveAmount > ceiling) {
    throw new Error(
      `the maker would lock ${receiveAmount} ${label} for ${amountSats}, outside the ` +
        `${floor}–${ceiling} its own rate allows. Refusing.`,
    );
  }
  assertApprovedReceive(receiveAmount, minReceive, label);
}

/**
 * The most asset units this wallet will lock to have `invoiceSat` paid, at
 * `satPerUnit`: the invoice plus the same fee headroom the BTC routes allow
 * (5% and 2,000 sat, plus the declared partner fee), converted at the rate the create was priced at.
 */
export function maxAssetLockupUnits(
  invoiceSat: number,
  satPerUnit: number,
  partnerFeeBps = 0,
): number {
  const ceilingSat =
    Math.floor(invoiceSat * (1 + maxFeeBps(partnerFeeBps) / 10_000)) + MAX_FLAT_SAT;
  return Math.ceil(ceilingSat / satPerUnit);
}

/** Asset units the maker is expected to ask for `invoiceSat` under `terms`. */
export function expectedAssetLockupUnits(invoiceSat: number, terms: AssetPairTerms): number {
  const sat = invoiceSat + Math.ceil((invoiceSat * terms.feePercent) / 100) + terms.minerFeeSat;
  return Math.ceil(sat / terms.rate);
}

/**
 * Refuse an asset lockup the invoice does not justify. Called at create and
 * again right before the send, like `assertLockupWithinBound` for BTC.
 */
export function assertAssetLockupWithinBound(args: {
  expectedUnits: number;
  invoiceSat: number;
  satPerUnit: number;
  ticker: string;
  partnerFeeBps?: number;
}): void {
  const { expectedUnits, invoiceSat, satPerUnit, ticker } = args;
  if (!Number.isSafeInteger(invoiceSat) || invoiceSat <= 0) {
    throw new Error("this invoice carries no amount, so the lockup cannot be bounded");
  }
  if (invoiceSat > MAX_ASSET_SWAP_SAT) {
    throw new Error(`Swaps are capped at ${MAX_ASSET_SWAP_SAT} sat for now`);
  }
  if (!Number.isFinite(satPerUnit) || satPerUnit <= 0) {
    throw new Error(`the maker advertises no usable ${ticker} rate`);
  }
  if (!Number.isSafeInteger(expectedUnits) || expectedUnits <= 0) {
    throw new Error("the maker quoted no usable lockup amount");
  }
  const ceiling = maxAssetLockupUnits(invoiceSat, satPerUnit, args.partnerFeeBps);
  if (expectedUnits > ceiling) {
    throw new Error(
      `the maker asks for ${expectedUnits} ${ticker} units to settle a ${invoiceSat} sat invoice, ` +
        `above the ${ceiling} this wallet will lock at its own rate. Refusing.`,
    );
  }
}

/** An RGB lock as a submarine create response carries it, narrowed. */
export interface SubmarineRgbLock {
  readonly assetId: string;
  readonly amount: number;
  readonly recipientId: string;
  /** u64 as a decimal string: never a JS number, which cannot hold it. */
  readonly blinding: string;
  readonly htlcSat: number;
  readonly scriptPubkey?: string;
  /** Only from makers that relayed the lock through a proxy (before kaleidoswap 0.18). */
  readonly transportEndpoints?: string[];
  readonly minConfirmations: number;
  /** Early-refund protocol the maker co-signs, e.g. `rgb-coop-refund-v1`. */
  readonly cooperativeRefund?: string;
}

const U64_MAX = 18_446_744_073_709_551_615n;

function safeInt(value: unknown, field: string): number {
  const n = num(value);
  if (n === null || !Number.isSafeInteger(n))
    throw new Error(`the maker's RGB lock has no usable ${field}`);
  return n;
}

/**
 * Check the RGB half of a USDT-RGB submarine create and narrow it. The
 * contract is pinned, the amount is the amount to lock, and the HTLC value is
 * bounded so the maker cannot tie up the wallet's BTC.
 */
export function rgbSubmarineLockFromCreate(args: {
  created: Record<string, unknown>;
  contractId: string;
  expectedAmount: number;
  maxHtlcSat?: number;
}): SubmarineRgbLock {
  const { created, contractId, expectedAmount } = args;
  const maxHtlcSat = args.maxHtlcSat ?? RGB_SUBMARINE_MAX_HTLC_SAT;
  const rgb = created.rgb as Record<string, unknown> | undefined;
  if (!rgb || typeof rgb !== "object")
    throw new Error("the maker's create response has no RGB lock");
  const blinding = String(rgb.blinding ?? "");
  const lock: SubmarineRgbLock = {
    assetId: String(rgb.assetId ?? ""),
    amount: safeInt(rgb.amount, "amount"),
    recipientId: String(rgb.recipientId ?? ""),
    blinding,
    htlcSat: safeInt(rgb.htlcSat, "htlcSat"),
    ...(typeof rgb.scriptPubkey === "string" ? { scriptPubkey: rgb.scriptPubkey } : {}),
    minConfirmations: safeInt(rgb.minConfirmations, "minConfirmations"),
    ...(typeof rgb.cooperativeRefund === "string"
      ? { cooperativeRefund: rgb.cooperativeRefund }
      : {}),
  };
  if (lock.assetId !== contractId) {
    throw new Error(
      `the maker would have this wallet lock ${lock.assetId || "an unnamed asset"}, not USDT. Refusing.`,
    );
  }
  if (!/^\d{1,20}$/.test(blinding) || BigInt(blinding) > U64_MAX) {
    throw new Error("the maker's RGB lock carries no usable seal blinding");
  }
  if (!lock.recipientId) {
    throw new Error("the maker's RGB lock is missing its recipient");
  }
  if (lock.amount !== expectedAmount || lock.amount <= 0) {
    throw new Error(
      `the maker's RGB lock (${lock.amount}) does not match its quote (${expectedAmount})`,
    );
  }
  if (lock.htlcSat <= 0 || lock.htlcSat > maxHtlcSat) {
    throw new Error(
      `the maker wants ${lock.htlcSat} sat on the USDT HTLC output, above the ${maxHtlcSat} this wallet puts there. Refusing.`,
    );
  }
  return lock;
}

/** The Liquid half of an L-USDT create: the asset is Tether's, the fee asset L-BTC. */
export function assertLiquidUsdtCreate(args: {
  created: Record<string, unknown>;
  network: Network;
}): { assetId: string; feeAssetId: string } {
  const { created, network } = args;
  const expected = L_USDT_ASSETS[network];
  if (!expected) throw new Error(`L-USDT swaps are not offered on ${network} yet`);
  const assetId = String(created.assetId ?? "");
  if (assetId !== expected) {
    throw new Error(`the maker's swap is for asset ${assetId || "(none)"}, not L-USDT. Refusing.`);
  }
  const feeAssetId = String(created.feeAssetId ?? lbtcAssetIdFor(network));
  if (feeAssetId !== lbtcAssetIdFor(network)) {
    throw new Error(`the maker would charge fees in ${feeAssetId}, not L-BTC. Refusing.`);
  }
  return { assetId, feeAssetId };
}

/**
 * Check a Lightning → L-USDT lock against the advertised rate, with the same
 * headroom as the USDT-RGB reverse check, and against what the user approved.
 */
export function assertLiquidUsdtReverseLock(args: {
  onchainAmount: number;
  amountSats: number;
  unitsPerSat: number;
  /** The least the review promised, in L-USDT units. */
  minReceive?: number;
  partnerFeeBps?: number;
}): void {
  const { onchainAmount, amountSats, unitsPerSat, minReceive } = args;
  if (!Number.isSafeInteger(onchainAmount) || onchainAmount <= 0) {
    throw new Error(`the maker quoted an unusable L-USDT lock of ${onchainAmount}`);
  }
  if (!Number.isFinite(unitsPerSat) || unitsPerSat <= 0)
    throw new Error("the maker advertises no L-USDT rate");
  const gross = amountSats * unitsPerSat;
  const floor = Math.floor(
    gross * (1 - maxFeeBps(args.partnerFeeBps) / 10_000) - MAX_FLAT_SAT * unitsPerSat,
  );
  if (onchainAmount < floor || onchainAmount > Math.ceil(gross * 1.01)) {
    throw new Error(
      `the maker would lock ${onchainAmount} L-USDT units for ${amountSats} sat, outside the ` +
        `${floor}–${Math.ceil(gross * 1.01)} its own rate allows. Refusing.`,
    );
  }
  assertApprovedReceive(onchainAmount, minReceive, "L-USDT units");
}

/**
 * The maker's lock must be at least what the user approved on the review.
 * Checked at create and again just before the invoice is paid.
 */
export function assertApprovedReceive(
  onchainAmount: number,
  approvedMin: number | undefined,
  unit: string,
): void {
  if (approvedMin === undefined) return;
  if (!Number.isSafeInteger(approvedMin) || approvedMin < 0) {
    throw new Error("the approved amount is not usable");
  }
  if (onchainAmount < approvedMin) {
    throw new Error(
      `the maker would lock ${onchainAmount} ${unit}, less than the ${approvedMin} you approved. ` +
        "Review the swap again; nothing was paid.",
    );
  }
}

// ── What the wallet must be able to do ─────────────────────────────────────

/** Whether a route can run on this wallet, and why not. */
export interface AssetRouteReadiness {
  readonly ready: boolean;
  /** Plain-language reason, shown on the swap card when not ready. */
  readonly reason?: string;
}

export interface MakerV2AssetCapabilities {
  /** USDT on RGB → Lightning: lock USDT in the maker's HTLC, and refund it. */
  readonly usdtRgbToLightning: AssetRouteReadiness;
  /** L-USDT ⇄ Lightning: fund an L-USDT claim or refund's L-BTC fee. */
  readonly liquidUsdt: AssetRouteReadiness;
  /**
   * The swap SDK claims an L-USDT lockup from the L-BTC claim-fee output the
   * maker adds to it, so an L-USDT payout needs no L-BTC of the wallet's.
   */
  readonly liquidUsdtClaimsFromFeeOutput?: boolean;
}

export const RGB_FUNDING_UNSUPPORTED =
  "This wallet's RGB engine cannot lock USDT in a swap yet: it needs to fund the maker's HTLC with its exact 64-bit seal blinding and return the lock's consignment (wallet-engine fundRgbHtlcLock).";
export const LIQUID_PSET_UNSUPPORTED =
  "This wallet's Liquid engine cannot pay the L-BTC fee of an L-USDT claim or refund yet (wallet-engine fundLiquidPset).";
