/**
 * Pure helpers for the Bitcoin ⇄ Lightning swap (the maker-rs v2 venue's
 * on-chain BTC routes): the maker's terms for a route, what a swap is
 * expected to cost, and where a stored swap is in its life.
 *
 * Kept free of React and of the background so the mapping from maker wire
 * statuses to what the screen says can be tested on its own. The statuses are
 * maker-rs `wire_status()`; the background owns what they mean for funds
 * (maker-v2.ts), this only decides what to show.
 */

import type { SwapStepItem } from "kaleido-ui";
import {
  MAKER_LIQUID_TESTNET_USDT_ASSET_ID,
  MAKER_RGB_USDT_CONTRACT_ID,
} from "@/lib/assets/known-assets";

import type { MakerV2Pairs, MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";

/** `toLightning`: on-chain BTC in, Lightning out (submarine). `toBitcoin`: the reverse. */
export type BtcLightningDirection = "toLightning" | "toBitcoin";

/** What a Lightning payment comes out as on chain: bitcoin, USDT on RGB, or L-USDT. */
export type ReversePayout = "BTC" | "L-BTC" | "USDT-RGB" | "L-USDT";

/** The asset a submarine swap locks to have an invoice paid. */
export type SubmarineSource = "BTC" | "L-BTC" | "USDT-RGB" | "L-USDT";

/** Decimals of each USDT's smallest unit. */
export const USDT_DECIMALS = { "USDT-RGB": 6, "L-USDT": 8 } as const;

/**
 * L-BTC the Liquid account must hold for an L-USDT route: the lockup or claim
 * transaction's fee and the refund or claim PSET's, all paid in L-BTC. Mirrors
 * the background's `LIQUID_FEE_RESERVE_SAT`, which is the one enforced.
 */
export const LIQUID_FEE_RESERVE_SAT = 1_000;

/**
 * The maker deployment pins used to read balances for these swap routes.
 */
export const USDT_RGB_CONTRACT_IDS: readonly string[] = [MAKER_RGB_USDT_CONTRACT_ID];
export const L_USDT_ASSET_IDS: readonly string[] = [MAKER_LIQUID_TESTNET_USDT_ASSET_ID];

/** The maker's terms for one route, in sats and percent. */
export interface BtcLightningTerms {
  readonly minSat: number;
  readonly maxSat: number;
  readonly feePercent: number;
  /** The partner's part of `feePercent`, when the maker declares one. */
  readonly partnerPercent?: number;
  /** The maker's on-chain fees it charges on top: lockup and/or claim. */
  readonly minerFeeSat: number;
}

function finiteNumber(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** The partner fee a pair declares (`fees.partnerPercentage`), as a terms field. */
export function partnerPercentOf(pair: unknown): { partnerPercent?: number } {
  const fees = (pair as { fees?: { partnerPercentage?: unknown } } | undefined)?.fees;
  const percent = finiteNumber(fees?.partnerPercentage);
  return percent !== null && percent > 0 ? { partnerPercent: percent } : {};
}

/**
 * The maker's `BTC/BTC` terms for `direction`, read off its pair tables, or
 * null when the maker does not offer the route. Submarine `minerFees` is one
 * number; reverse `minerFees` is `{ lockup, claim }` and both are charged.
 */
export function readBtcLightningTerms(
  pairs: MakerV2Pairs | null | undefined,
  direction: BtcLightningDirection,
  asset: "BTC" | "L-BTC" | "ARKD" = "BTC",
): BtcLightningTerms | null {
  const table = (direction === "toLightning" ? pairs?.submarine : pairs?.reverse) as
    Record<string, Record<string, unknown> | undefined> | undefined;
  const pair = (direction === "toLightning" ? table?.[asset]?.BTC : table?.BTC?.[asset]) as
    | {
        limits?: { minimal?: unknown; maximal?: unknown };
        fees?: { percentage?: unknown; minerFees?: unknown };
      }
    | undefined;
  if (!pair) return null;
  const minSat = finiteNumber(pair.limits?.minimal);
  const maxSat = finiteNumber(pair.limits?.maximal);
  const feePercent = finiteNumber(pair.fees?.percentage);
  if (minSat === null || maxSat === null || feePercent === null) return null;
  if (feePercent < 0 || feePercent >= 100) return null;
  const miner = pair.fees?.minerFees;
  let minerFeeSat = finiteNumber(miner);
  if (minerFeeSat === null && miner && typeof miner === "object") {
    const { lockup, claim } = miner as { lockup?: unknown; claim?: unknown };
    minerFeeSat = (finiteNumber(lockup) ?? 0) + (finiteNumber(claim) ?? 0);
  }
  return { minSat, maxSat, feePercent, minerFeeSat: minerFeeSat ?? 0, ...partnerPercentOf(pair) };
}

/**
 * The maker's Lightning → USDT-RGB terms: limits in sats, the rate in USDT
 * units (six decimals) per sat, and the lockup fee it takes in USDT units.
 */
export interface UsdtRgbTerms {
  readonly minSat: number;
  readonly maxSat: number;
  readonly feePercent: number;
  /** The partner's part of `feePercent`, when the maker declares one. */
  readonly partnerPercent?: number;
  readonly unitsPerSat: number;
  readonly lockupFeeUnits: number;
  /** Decimals of the payout's smallest unit: 6 for USDT on RGB (the default), 8 for L-USDT. */
  readonly decimals?: number;
  /** L-USDT only: the claim's network fee, in L-BTC sats from the Liquid account. */
  readonly claimFeeSat?: number;
  /** The maker's published pair id, e.g. `BTC@LN/L-USDT`. */
  readonly pairId?: string;
}

export function readUsdtRgbTerms(pairs: MakerV2Pairs | null | undefined): UsdtRgbTerms | null {
  const table = pairs?.reverse as Record<string, Record<string, unknown> | undefined> | undefined;
  const pair = table?.BTC?.["USDT-RGB"] as
    | {
        rate?: unknown;
        limits?: { minimal?: unknown; maximal?: unknown };
        fees?: { percentage?: unknown; minerFees?: { lockup?: unknown } };
      }
    | undefined;
  if (!pair) return null;
  const minSat = finiteNumber(pair.limits?.minimal);
  const maxSat = finiteNumber(pair.limits?.maximal);
  const feePercent = finiteNumber(pair.fees?.percentage);
  const unitsPerSat = finiteNumber(pair.rate);
  if (minSat === null || maxSat === null || feePercent === null || !unitsPerSat) return null;
  return {
    minSat,
    maxSat,
    feePercent,
    ...partnerPercentOf(pair),
    unitsPerSat,
    lockupFeeUnits: finiteNumber(pair.fees?.minerFees?.lockup) ?? 0,
  };
}

/**
 * The maker's Lightning → L-USDT terms (`BTC@LN/L-USDT`): limits in sats, the
 * rate in L-USDT units (eight decimals) per sat. The lock is the rate less
 * the percentage and the pair's miner fees (lockup + claim) counted as units:
 * a live signet create on 2026-10-21 locked exactly that. The claim's actual
 * network fee is still L-BTC from the Liquid account.
 */
export function readLiquidUsdtTerms(pairs: MakerV2Pairs | null | undefined): UsdtRgbTerms | null {
  const table = pairs?.reverse as Record<string, Record<string, unknown> | undefined> | undefined;
  const pair = table?.BTC?.["L-USDT"] as
    | {
        pairId?: unknown;
        rate?: unknown;
        limits?: { minimal?: unknown; maximal?: unknown };
        fees?: { percentage?: unknown; minerFees?: { lockup?: unknown; claim?: unknown } };
      }
    | undefined;
  if (!pair) return null;
  const minSat = finiteNumber(pair.limits?.minimal);
  const maxSat = finiteNumber(pair.limits?.maximal);
  const feePercent = finiteNumber(pair.fees?.percentage);
  const unitsPerSat = finiteNumber(pair.rate);
  if (minSat === null || maxSat === null || feePercent === null || !unitsPerSat) return null;
  return {
    minSat,
    maxSat,
    feePercent,
    ...partnerPercentOf(pair),
    unitsPerSat,
    lockupFeeUnits:
      (finiteNumber(pair.fees?.minerFees?.lockup) ?? 0) +
      (finiteNumber(pair.fees?.minerFees?.claim) ?? 0),
    decimals: USDT_DECIMALS["L-USDT"],
    claimFeeSat: finiteNumber(pair.fees?.minerFees?.claim) ?? 0,
    ...(typeof pair.pairId === "string" ? { pairId: pair.pairId } : {}),
  };
}

/**
 * The maker's on-chain BTC → L-USDT terms (`chain.BTC["L-USDT"]`, pair
 * `BTC@L1/L-USDT@LIQUID`): limits in sats, the rate in L-USDT units (eight
 * decimals) per sat, the percentage, and the server's own fee in L-USDT units.
 * The user-side lockup and claim miner fees are paid in BTC and L-BTC.
 */
export function readChainLiquidUsdtTerms(
  pairs: MakerV2Pairs | null | undefined,
): UsdtRgbTerms | null {
  const table = pairs?.chain as Record<string, Record<string, unknown> | undefined> | undefined;
  const pair = table?.BTC?.["L-USDT"] as
    | {
        pairId?: unknown;
        rate?: unknown;
        limits?: { minimal?: unknown; maximal?: unknown };
        fees?: {
          percentage?: unknown;
          minerFees?: { server?: unknown; user?: { claim?: unknown } };
        };
      }
    | undefined;
  if (!pair) return null;
  const minSat = finiteNumber(pair.limits?.minimal);
  const maxSat = finiteNumber(pair.limits?.maximal);
  const feePercent = finiteNumber(pair.fees?.percentage);
  const unitsPerSat = finiteNumber(pair.rate);
  if (minSat === null || maxSat === null || feePercent === null || !unitsPerSat) return null;
  return {
    minSat,
    maxSat,
    feePercent,
    ...partnerPercentOf(pair),
    unitsPerSat,
    lockupFeeUnits: finiteNumber(pair.fees?.minerFees?.server) ?? 0,
    decimals: USDT_DECIMALS["L-USDT"],
    claimFeeSat: finiteNumber(pair.fees?.minerFees?.user?.claim) ?? 0,
    ...(typeof pair.pairId === "string" ? { pairId: pair.pairId } : {}),
  };
}

/**
 * The maker's terms for locking USDT to have a Lightning invoice paid
 * (`USDT-RGB/BTC@LN`, `L-USDT/BTC@LN`): limits in the asset's units, the rate
 * in sats per unit, and the fees in sats added to the invoice before the
 * conversion.
 */
export interface AssetSubmarineTerms {
  readonly asset: "USDT-RGB" | "L-USDT";
  readonly decimals: number;
  readonly minUnits: number;
  readonly maxUnits: number;
  readonly feePercent: number;
  /** The partner's part of `feePercent`, when the maker declares one. */
  readonly partnerPercent?: number;
  readonly minerFeeSat: number;
  readonly satPerUnit: number;
  readonly pairId?: string;
  /** L-USDT: the asset the network fees are paid in (L-BTC). */
  readonly feeAssetId?: string;
}

export function readAssetSubmarineTerms(
  pairs: MakerV2Pairs | null | undefined,
  asset: "USDT-RGB" | "L-USDT",
): AssetSubmarineTerms | null {
  const table = pairs?.submarine as Record<string, Record<string, unknown> | undefined> | undefined;
  return assetTermsFromPair(table?.[asset]?.BTC, asset);
}

/**
 * The maker's on-chain L-USDT → BTC terms (`chain["L-USDT"].BTC`, pair
 * `L-USDT@LIQUID/BTC@L1`): the same shape as the L-USDT submarine's, with the
 * limits in L-USDT units and the rate in sats per unit.
 */
export function readChainLusdtToBtcTerms(
  pairs: MakerV2Pairs | null | undefined,
): AssetSubmarineTerms | null {
  const table = pairs?.chain as Record<string, Record<string, unknown> | undefined> | undefined;
  return assetTermsFromPair(table?.["L-USDT"]?.BTC, "L-USDT");
}

/**
 * The maker's on-chain BTC → L-BTC terms (`chain.BTC["L-BTC"]`, pair
 * `BTC@L1/L-BTC@LIQUID`). Only a one-to-one rate is read: the estimate treats
 * L-BTC sats as BTC sats, so any other rate is not offered.
 */
export function readChainBtcLbtcTerms(
  pairs: MakerV2Pairs | null | undefined,
): BtcLightningTerms | null {
  const table = pairs?.chain as Record<string, Record<string, unknown> | undefined> | undefined;
  const pair = table?.BTC?.["L-BTC"] as
    | {
        rate?: unknown;
        limits?: { minimal?: unknown; maximal?: unknown };
        fees?: { percentage?: unknown; minerFees?: unknown };
      }
    | undefined;
  if (!pair) return null;
  const rate = finiteNumber(pair.rate);
  if (rate !== null && Math.abs(rate - 1) > 1e-9) return null;
  const minSat = finiteNumber(pair.limits?.minimal);
  const maxSat = finiteNumber(pair.limits?.maximal);
  const feePercent = finiteNumber(pair.fees?.percentage);
  if (minSat === null || maxSat === null || feePercent === null) return null;
  if (feePercent < 0 || feePercent >= 100) return null;
  const miner = pair.fees?.minerFees;
  let minerFeeSat = finiteNumber(miner);
  if (minerFeeSat === null && miner && typeof miner === "object") {
    const { lockup, claim, server } = miner as {
      lockup?: unknown;
      claim?: unknown;
      server?: unknown;
    };
    minerFeeSat =
      (finiteNumber(lockup) ?? 0) + (finiteNumber(claim) ?? 0) + (finiteNumber(server) ?? 0);
  }
  return { minSat, maxSat, feePercent, minerFeeSat: minerFeeSat ?? 0, ...partnerPercentOf(pair) };
}

function assetTermsFromPair(
  rawPair: unknown,
  asset: "USDT-RGB" | "L-USDT",
): AssetSubmarineTerms | null {
  const pair = rawPair as
    | {
        pairId?: unknown;
        rate?: unknown;
        limits?: { minimal?: unknown; maximal?: unknown };
        fees?: { percentage?: unknown; minerFees?: unknown };
        feeAssetId?: unknown;
      }
    | undefined;
  if (!pair) return null;
  const minUnits = finiteNumber(pair.limits?.minimal);
  const maxUnits = finiteNumber(pair.limits?.maximal);
  const feePercent = finiteNumber(pair.fees?.percentage);
  const satPerUnit = finiteNumber(pair.rate);
  if (minUnits === null || maxUnits === null || feePercent === null || !satPerUnit) return null;
  if (feePercent < 0 || feePercent >= 100) return null;
  if (satPerUnit <= 0) return null;
  const miner = pair.fees?.minerFees;
  let minerFeeSat = finiteNumber(miner);
  if (minerFeeSat === null && miner && typeof miner === "object") {
    const { lockup, claim } = miner as { lockup?: unknown; claim?: unknown };
    minerFeeSat = (finiteNumber(lockup) ?? 0) + (finiteNumber(claim) ?? 0);
  }
  return {
    asset,
    decimals: USDT_DECIMALS[asset],
    minUnits,
    maxUnits,
    feePercent,
    ...partnerPercentOf(pair),
    minerFeeSat: minerFeeSat ?? 0,
    satPerUnit,
    ...(typeof pair.pairId === "string" ? { pairId: pair.pairId } : {}),
    ...(typeof pair.feeAssetId === "string" ? { feeAssetId: pair.feeAssetId } : {}),
  };
}

/** Asset units the maker is expected to ask to settle `invoiceSat`. */
export function assetLockupFor(invoiceSat: number, terms: AssetSubmarineTerms): number {
  const sat = invoiceSat + Math.ceil((invoiceSat * terms.feePercent) / 100) + terms.minerFeeSat;
  return Math.ceil(sat / terms.satPerUnit);
}

/** Rounding moves an invoice sized backwards from a lockup by a few sats at most. */
const MAX_SIZING_STEPS = 8;

/**
 * The invoice nearest below `grossSat` once the maker's fee is taken out, and
 * whose lockup `fits`. 0 when the fee makes no sense or nothing nearby fits.
 */
export function invoiceBeforeFee(
  grossSat: number,
  feePercent: number,
  fits: (invoiceSat: number) => boolean,
): number {
  const divisor = 1 + feePercent / 100;
  if (!(divisor > 0)) return 0;
  const largest = Math.floor(grossSat / divisor);
  if (!Number.isSafeInteger(largest)) return 0;
  for (let step = 0; step < MAX_SIZING_STEPS; step += 1) {
    const invoice = largest - step;
    if (invoice <= 0) return 0;
    if (fits(invoice)) return invoice;
  }
  return 0;
}

/**
 * The largest invoice whose expected lockup fits in `sendUnits`: the user
 * types the USDT that leaves the account, the invoice is sized backwards.
 */
export function assetInvoiceForSend(sendUnits: number, terms: AssetSubmarineTerms): number {
  if (!Number.isSafeInteger(sendUnits) || sendUnits <= 0) return 0;
  return invoiceBeforeFee(
    sendUnits * terms.satPerUnit - terms.minerFeeSat,
    terms.feePercent,
    (invoice) => assetLockupFor(invoice, terms) <= sendUnits,
  );
}

/** Parse a typed USDT amount ("12.5", "1,000.25") into smallest units, or 0. */
export function parseUsdtInput(raw: string, decimals: number): number {
  const clean = raw.replace(/,/g, "").trim();
  if (!/^\d*\.?\d*$/.test(clean) || clean === "" || clean === ".") return 0;
  const [whole = "0", frac = ""] = clean.split(".");
  const units =
    Number(whole || "0") * 10 ** decimals + Number(frac.slice(0, decimals).padEnd(decimals, "0"));
  return Number.isSafeInteger(units) ? units : 0;
}

/** USDT units a Lightning → USDT-RGB swap of `amountSat` is expected to lock. */
export function estimateUsdtReceiveUnits(amountSat: number, terms: UsdtRgbTerms): number {
  const gross = amountSat * terms.unitsPerSat;
  return Math.max(0, Math.floor(gross * (1 - terms.feePercent / 100) - terms.lockupFeeUnits));
}

/** USDT units as text for the amount field, e.g. 12_500_000 → "12.5". */
export function unitsToInput(units: number, decimals: number): string {
  if (!Number.isFinite(units) || units <= 0) return "";
  const whole = Math.floor(units / 10 ** decimals);
  const frac = String(Math.floor(units) % 10 ** decimals)
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

export function formatUsdt(units: number, decimals = 6): string {
  return `${(units / 10 ** decimals).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} USDT`;
}

/** Like `formatUsdt`, without rounding to the cent: what a lock really holds. */
export function formatUsdtExact(units: number, decimals = 6): string {
  return `${(units / 10 ** decimals).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: decimals,
  })} USDT`;
}

/**
 * A USDT submarine's lock is priced from the payout invoice, which can come in
 * a few sats under the review's: the maker's quote then locks a little less
 * USDT than the review showed. Never more; the hook refuses that.
 */
export function lockedBelowReview(
  swap: Pick<MakerV2SwapSummary, "kind" | "expectedAmount">,
  reviewedDebit: number | undefined,
): boolean {
  return (
    reviewedDebit !== undefined && swap.kind === "submarine" && swap.expectedAmount < reviewedDebit
  );
}

/** The payout a stored reverse swap claims, read off its pair. */
export function reversePayoutOf(swap: Pick<MakerV2SwapSummary, "pairId">): ReversePayout | null {
  const to = swap.pairId.split("/")[1];
  return to === "BTC" || to === "L-BTC" || to === "USDT-RGB" || to === "L-USDT" ? to : null;
}

/** What a stored submarine swap locked, read off its pair. */
export function submarineSourceOf(
  swap: Pick<MakerV2SwapSummary, "pairId">,
): SubmarineSource | null {
  const from = swap.pairId.split("/")[0];
  return from === "BTC" || from === "L-BTC" || from === "USDT-RGB" || from === "L-USDT"
    ? from
    : null;
}

/** A submarine that locked USDT (on RGB or Liquid): settled only on the chain's word. */
export function isAssetSubmarineSwap(swap: Pick<MakerV2SwapSummary, "pairId" | "kind">): boolean {
  const source = swap.kind === "reverse" || swap.kind === "chain" ? null : submarineSourceOf(swap);
  return source === "USDT-RGB" || source === "L-USDT";
}

/** Decimals of a stored swap's USDT, for amounts in its smallest unit. */
export function swapUsdtDecimals(swap: Pick<MakerV2SwapSummary, "pairId" | "kind">): number {
  if (swap.kind === "chain") return USDT_DECIMALS["L-USDT"];
  const asset = swap.kind === "reverse" ? reversePayoutOf(swap) : submarineSourceOf(swap);
  return asset === "L-USDT" ? USDT_DECIMALS["L-USDT"] : USDT_DECIMALS["USDT-RGB"];
}

/** The from and to assets of a stored chain swap, read off its pair. */
export function chainSwapAssets(swap: Pick<MakerV2SwapSummary, "pairId">): {
  from: "BTC" | "L-USDT";
  to: "BTC" | "L-USDT" | "L-BTC";
} {
  const [from, to] = swap.pairId.split("/");
  return {
    from: from === "L-USDT" ? "L-USDT" : "BTC",
    to: to === "BTC" ? "BTC" : to === "L-BTC" ? "L-BTC" : "L-USDT",
  };
}

/** What the maker takes on `amountSat`: its percentage plus its miner fees. */
export function makerFeeSat(amountSat: number, terms: BtcLightningTerms): number {
  return Math.ceil((amountSat * terms.feePercent) / 100) + terms.minerFeeSat;
}

/**
 * Sats a reverse swap of `amountSat` is expected to land on chain, before
 * this wallet's own claim fee. An estimate: the maker's quote is what counts.
 */
export function estimateReverseReceiveSat(amountSat: number, terms: BtcLightningTerms): number {
  return Math.max(0, amountSat - makerFeeSat(amountSat, terms));
}

/** The maker limit an amount breaks, as sats the user can enter instead. */
export interface AmountLimitProblem {
  readonly kind: "min" | "max";
  readonly limitSat: number;
}

/** Which of `terms`' limits `amountSat` breaks, or null. */
export function amountProblem(
  amountSat: number,
  terms: Pick<BtcLightningTerms, "minSat" | "maxSat"> | null,
): AmountLimitProblem | null {
  if (!Number.isSafeInteger(amountSat) || amountSat <= 0) return null;
  if (!terms) return null;
  if (amountSat < terms.minSat) return { kind: "min", limitSat: terms.minSat };
  if (amountSat > terms.maxSat) return { kind: "max", limitSat: terms.maxSat };
  return null;
}

export function formatSats(value: number): string {
  return `${Math.round(value).toLocaleString("en-US")} sat`;
}

export function shortId(value: string | undefined, length = 10): string {
  if (!value) return "";
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

/** A BOLT11 invoice for Bitcoin mainnet, signet or testnet, by its prefix. */
export function looksLikeBolt11(value: string): boolean {
  return /^(lightning:)?ln(bc|tbs|tb|bcrt)[0-9]/i.test(value.trim());
}

/** Strip a `lightning:` URI scheme and whitespace from a pasted invoice. */
export function normalizeInvoice(value: string): string {
  return value.trim().replace(/^lightning:/i, "");
}

// ── Where a swap is ────────────────────────────────────────────────────────

/** Where a swap is, for the screen: still moving, finished, or given up. */
export type BtcLightningPhase = "pending" | "done" | "failed";

/**
 * A maker wire status in the vocabulary the sets below use. maker-rs reports
 * its own refund as `transaction.refunded.mempool` / `.confirmed` on a chain
 * swap; both mean the same thing as `transaction.refunded` here.
 */
export function canonicalSwapStatus(status: string | null | undefined): string {
  const value = status ?? "";
  return value.startsWith("transaction.refunded.") ? "transaction.refunded" : value;
}

/** The swap's status as the screen should read it: live from the maker when known. */
function statusOf(swap: MakerV2SwapSummary, liveStatus?: string | null): string {
  return canonicalSwapStatus(liveStatus || swap.status || "");
}

const SUBMARINE_CONFIRMED = new Set([
  "transaction.confirmed",
  "invoice.pending",
  "invoice.paid",
  "transaction.claim.pending",
  "transaction.claimed",
]);
const SUBMARINE_PAID = new Set([
  "invoice.paid",
  "transaction.claim.pending",
  "transaction.claimed",
]);
const SUBMARINE_FAILED = new Set([
  "invoice.failedToPay",
  "swap.expired",
  "transaction.failed",
  "transaction.lockupFailed",
  "transaction.refunded",
]);
const REVERSE_LOCKED = new Set(["transaction.mempool", "transaction.confirmed", "invoice.settled"]);
const REVERSE_LOCKUP_CONFIRMED = new Set(["transaction.confirmed", "invoice.settled"]);
const REVERSE_ABANDONED = new Set([
  "invoice.expired",
  "transaction.refunded",
  "transaction.failed",
  "swap.expired",
]);

const CHAIN_SERVER_LOCKED = new Set([
  "transaction.server.mempool",
  "transaction.server.confirmed",
  "transaction.claim.pending",
  "transaction.claimed",
]);
const CHAIN_SERVER_CONFIRMED = new Set([
  "transaction.server.confirmed",
  "transaction.claim.pending",
  "transaction.claimed",
]);
const CHAIN_FAILED = new Set([
  "swap.expired",
  "transaction.failed",
  "transaction.lockupFailed",
  "transaction.refunded",
]);

export function swapPhase(swap: MakerV2SwapSummary, liveStatus?: string | null): BtcLightningPhase {
  const status = statusOf(swap, liveStatus);
  if (swap.fundingNotSeen) return "failed";
  if (swap.kind === "chain") {
    if (swap.claimConfirmed) return "done";
    if (swap.refunded || swap.lockupLost) return "failed";
    if (swap.claimed) return "pending";
    if (swap.refundTxid || swap.refundable || CHAIN_FAILED.has(status)) return "failed";
    return "pending";
  }
  if (swap.kind === "reverse") {
    if (swap.claimConfirmed) return "done";
    if (swap.lockupLost) return "failed";
    if (!swap.claimed && REVERSE_ABANDONED.has(status)) return "failed";
    return "pending";
  }
  // An asset lockup is done when this wallet's Esplora shows the maker took
  // it, not when the maker says so; a paid invoice is shown as paid meanwhile.
  if (isAssetSubmarineSwap(swap)) {
    if (swap.lockupClaimed) return "done";
    if (swap.refunded) return "failed";
    if (swap.refundTxid || swap.refundable) return "failed";
    if (SUBMARINE_PAID.has(status)) return "pending";
    if (SUBMARINE_FAILED.has(status)) return "failed";
    return "pending";
  }
  if (SUBMARINE_PAID.has(status)) return "done";
  if (swap.refunded) return "failed";
  if (swap.refundTxid || swap.refundable || SUBMARINE_FAILED.has(status)) return "failed";
  return "pending";
}

/** The only step of a swap whose expired funding was never seen on chain. */
function notSeenStep(source: string | null): SwapStepItem {
  return {
    id: "lockup",
    label:
      source === "USDT-RGB"
        ? "USDT probably not sent"
        : source === "L-USDT"
          ? "L-USDT probably not sent"
          : "Bitcoin probably not sent",
    description: "No funds seen on chain",
    status: "failed",
  };
}

/**
 * The steps a submarine swap (on-chain BTC → Lightning) shows: the lockup,
 * its confirmation, the maker paying the invoice — and, when the maker never
 * pays, the refund.
 */
export function submarineSteps(
  swap: MakerV2SwapSummary,
  liveStatus?: string | null,
): SwapStepItem[] {
  const status = statusOf(swap, liveStatus);
  if (swap.fundingNotSeen) return [notSeenStep(submarineSourceOf(swap))];
  // A reserved attempt without a txid counts: the lockup may be out, and the
  // step must not read as "nothing sent yet".
  const funded = swap.funded || Boolean(swap.fundedTxid);
  const confirmed = SUBMARINE_CONFIRMED.has(status);
  const paid = SUBMARINE_PAID.has(status);
  const failed =
    !paid && (SUBMARINE_FAILED.has(status) || swap.refundable || Boolean(swap.refundTxid));
  const source = submarineSourceOf(swap);
  const asset = isAssetSubmarineSwap(swap);
  const steps: SwapStepItem[] = [
    {
      id: "lockup",
      label:
        source === "USDT-RGB" ? "USDT sent" : source === "L-USDT" ? "L-USDT sent" : "Bitcoin sent",
      description: funded ? shortId(swap.fundedTxid, 16) : undefined,
      status: funded ? "done" : "active",
    },
    {
      id: "confirm",
      label: "Confirmed on chain",
      status: confirmed ? "done" : funded && !failed ? "active" : failed ? "failed" : "pending",
    },
    {
      id: "pay",
      label: "Lightning invoice paid",
      status: paid ? "done" : failed ? "failed" : confirmed ? "active" : "pending",
    },
  ];
  if (asset && !failed) {
    // The maker's word that it claimed is not enough for an asset lockup:
    // this step completes once the chain shows the lockup spent.
    steps.push({
      id: "verify",
      label: "Maker's claim checked on chain",
      status: swap.lockupClaimed ? "done" : paid ? "active" : "pending",
    });
  }
  if (failed) {
    steps.push({
      id: "refund",
      label:
        source === "USDT-RGB"
          ? "USDT refund to your wallet"
          : source === "L-USDT"
            ? "L-USDT refund to your wallet"
            : "Refund to your wallet",
      description: swap.refunded
        ? shortId(swap.refundTxid, 16)
        : swap.refundTxid
          ? `Waiting for confirmation · ${shortId(swap.refundTxid, 12)}`
          : swap.refundableAtHeight !== undefined && !swap.timedOut
            ? `Unlocks at block ${swap.refundableAtHeight}`
            : swap.timeoutBlockHeight !== undefined && !swap.refundable
              ? `Unlocks at block ${swap.timeoutBlockHeight}`
              : undefined,
      status: swap.refunded ? "done" : "active",
    });
  }
  return steps;
}

/**
 * The steps a chain swap (on-chain BTC → L-USDT) shows: the Bitcoin lockup, the
 * maker's Liquid lockup, this wallet's claim — and, when the maker never
 * locks, the refund.
 */
export function chainSteps(swap: MakerV2SwapSummary, liveStatus?: string | null): SwapStepItem[] {
  const status = statusOf(swap, liveStatus);
  const { from, to } = chainSwapAssets(swap);
  if (swap.fundingNotSeen) return [notSeenStep(from)];
  const lusdtLock = from === "L-USDT";
  const serverLabel =
    to === "BTC"
      ? "Maker locks Bitcoin on chain"
      : to === "L-BTC"
        ? "Maker locks L-BTC on Liquid"
        : "Maker locks L-USDT on Liquid";
  const claimLabel =
    to === "BTC" ? "Claimed to your Bitcoin account" : "Claimed to your Liquid account";
  const funded = Boolean(swap.fundedTxid);
  const serverLocked = swap.claimed || CHAIN_SERVER_LOCKED.has(status) || Boolean(swap.lockupTxid);
  const serverConfirmed =
    swap.claimed ||
    CHAIN_SERVER_CONFIRMED.has(status) ||
    (swap.lockupConfirmationsNeeded !== undefined &&
      (swap.lockupConfirmations ?? 0) >= swap.lockupConfirmationsNeeded);
  const failed = swapPhase(swap, liveStatus) === "failed";
  const steps: SwapStepItem[] = [
    {
      id: "lockup",
      label: lusdtLock ? "L-USDT sent" : "Bitcoin sent",
      description: funded ? shortId(swap.fundedTxid, 16) : undefined,
      status: funded ? "done" : failed ? "failed" : "active",
    },
    {
      id: "server",
      label: serverLabel,
      status: serverConfirmed
        ? "done"
        : failed
          ? "failed"
          : serverLocked || funded
            ? "active"
            : "pending",
    },
    {
      id: "claim",
      label: claimLabel,
      description: swap.claimTxid ? shortId(swap.claimTxid, 16) : undefined,
      status: swap.claimConfirmed
        ? "done"
        : failed
          ? "failed"
          : serverConfirmed
            ? "active"
            : "pending",
    },
  ];
  if (failed) {
    steps.push({
      id: "refund",
      label: lusdtLock ? "L-USDT refund to your wallet" : "Bitcoin refund to your wallet",
      description: swap.refunded
        ? shortId(swap.refundTxid, 16)
        : swap.refundTxid
          ? `Waiting for confirmation · ${shortId(swap.refundTxid, 12)}`
          : swap.refundableAtHeight !== undefined && !swap.timedOut
            ? `Unlocks at block ${swap.refundableAtHeight}`
            : swap.timeoutBlockHeight !== undefined && !swap.refundable
              ? `Unlocks at block ${swap.timeoutBlockHeight}`
              : undefined,
      status: swap.refunded ? "done" : "active",
    });
  }
  return steps;
}

/**
 * The steps a reverse swap (Lightning → on-chain BTC or USDT-RGB) shows: the
 * payment, the maker's lockup, this wallet's claim.
 */
export function reverseSteps(swap: MakerV2SwapSummary, liveStatus?: string | null): SwapStepItem[] {
  const status = statusOf(swap, liveStatus);
  // The maker keeps an RGB lock at `transaction.mempool` after it confirms, so
  // the wallet's own chain check counts too.
  const deepEnough =
    swap.lockupConfirmationsNeeded !== undefined &&
    (swap.lockupConfirmations ?? 0) >= swap.lockupConfirmationsNeeded;
  const locked = swap.claimed || REVERSE_LOCKED.has(status) || Boolean(swap.lockupTxid);
  const lockupConfirmed = swap.claimed || REVERSE_LOCKUP_CONFIRMED.has(status) || deepEnough;
  const failed = swapPhase(swap, liveStatus) === "failed";
  return [
    {
      id: "pay",
      label: "Lightning payment",
      status: locked ? "done" : failed ? "failed" : "active",
    },
    {
      id: "lockup",
      label:
        reversePayoutOf(swap) === "USDT-RGB"
          ? "Maker locks USDT on chain"
          : reversePayoutOf(swap) === "L-USDT"
            ? "Maker locks L-USDT on chain"
            : "Maker locks BTC on chain",
      status: lockupConfirmed ? "done" : failed ? "failed" : locked ? "active" : "pending",
    },
    {
      id: "claim",
      label: "Claimed to your wallet",
      description: swap.claimTxid ? shortId(swap.claimTxid, 16) : undefined,
      status: swap.claimConfirmed
        ? "done"
        : failed
          ? "failed"
          : lockupConfirmed
            ? "active"
            : "pending",
    },
  ];
}

/** Whether a swap settles native on-chain BTC against Lightning. */
export function isBtcLightningSwap(swap: Pick<MakerV2SwapSummary, "pairId">): boolean {
  return swap.pairId === "BTC/BTC";
}

/** The route a stored swap took, for the list. */
export function swapRouteLabel(swap: Pick<MakerV2SwapSummary, "pairId" | "kind">): string {
  const reverse = swap.kind === "reverse";
  if (swap.kind === "chain") {
    const { from, to } = chainSwapAssets(swap);
    return `${from === "BTC" ? "Bitcoin" : from} → ${to === "BTC" ? "Bitcoin" : to}`;
  }
  if (swap.pairId === "BTC/USDT-RGB") return "Lightning → USDT";
  if (swap.pairId === "BTC/L-USDT") return "Lightning → L-USDT";
  if (swap.pairId === "USDT-RGB/BTC") return "USDT → Lightning";
  if (swap.pairId === "L-USDT/BTC") return "L-USDT → Lightning";
  if (isBtcLightningSwap(swap)) return reverse ? "Lightning → Bitcoin" : "Bitcoin → Lightning";
  return reverse ? "Lightning → Liquid" : "Liquid → Lightning";
}

/** A short line for a swap in the list. */
export function swapStatusLabel(swap: MakerV2SwapSummary): string {
  const phase = swapPhase(swap);
  if (phase === "done") return "Completed";
  if (swap.kind === "chain" && swap.claimed) return "Claim pending";
  if (swap.kind !== "reverse") {
    if (swap.refunded) return "Refunded";
    if (swap.refundTxid) return "Refund pending";
    if (swap.refundable) return "Refundable";
    if (swap.fundingNotSeen) return "Probably not sent";
    if (phase === "failed") return "Failed";
    return "In progress";
  }
  if (phase === "failed") return swap.lockupLost ? "Failed" : "Expired";
  if (swap.claimed) return "Claim pending";
  if (!swap.status || swap.status === "swap.created" || swap.status === "invoice.set") {
    return "Awaiting payment";
  }
  return "In progress";
}

/** How many finished swaps Activity's swap section lists behind its toggle. */
const RECENT_SWAPS_MAX_ROWS = 10;

/** A swap that moved funds: a funded lockup, or a reverse swap whose invoice was paid. */
function swapMovedFunds(swap: MakerV2SwapSummary): boolean {
  if (swap.kind === "reverse") return swap.paying || swap.claimed || swap.claimConfirmed;
  if (swap.fundingNotSeen) return false;
  return swap.funded || Boolean(swap.fundedTxid);
}

/** Whether a swap still needs the wallet or the user: in flight, refundable, or refunding. */
export function makerSwapNeedsAttention(swap: MakerV2SwapSummary): boolean {
  if (swap.refunded) return false;
  if (swap.refundable || swap.refundTxid) return true;
  return swapPhase(swap) === "pending";
}

/**
 * Activity's maker swap section: every swap that moved funds, chain swaps
 * included, split into the ones still needing attention (shown open) and the
 * finished ones (behind a "Recent swaps" toggle). Newest first, as listed.
 */
export function selectMakerSwapsForActivity(swaps: MakerV2SwapSummary[]): {
  attention: MakerV2SwapSummary[];
  recent: MakerV2SwapSummary[];
} {
  const moved = swaps.filter(swapMovedFunds);
  return {
    attention: moved.filter(makerSwapNeedsAttention),
    recent: moved.filter((swap) => !makerSwapNeedsAttention(swap)).slice(0, RECENT_SWAPS_MAX_ROWS),
  };
}

/** Enough to act on; the full history, running swaps included, is in Activity. */
const IN_PROGRESS_MAX_ROWS = 3;

/**
 * Maker-rs v2 swaps that need the user: a refund to take. A swap in flight
 * finishes on its own and shows in Activity; an unfunded submarine is a quote
 * nobody sent.
 */
export function selectSwapsInProgress(swaps: MakerV2SwapSummary[]): MakerV2SwapSummary[] {
  return swaps
    .filter((swap) => swap.funded || swap.kind === "reverse")
    .filter((swap) => swap.refundable && swapPhase(swap) !== "done")
    .slice(0, IN_PROGRESS_MAX_ROWS);
}
