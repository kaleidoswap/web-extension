/**
 * The maker-rs v2 venue's routes as pairs between this wallet's own accounts.
 *
 * The swap screen lists them next to the RFQ pairs: the user picks where the
 * bitcoin comes from and where it lands, and the wallet handles the Lightning
 * side itself. A Lightning destination means a submarine swap, paying an
 * invoice this wallet creates on that account. A Bitcoin or USDT-on-RGB
 * destination means a reverse swap, paying the maker's invoice from the
 * source account.
 *
 * Pure: no React, no background calls, so the route table and the amount
 * arithmetic can be tested on their own.
 */

import type {
  MakerV2AssetCapabilities,
  MakerV2Pairs,
  MakerV2ReversePaymentProtocol,
} from "@/lib/runtime/background-api-protocol";

import {
  assetInvoiceForSend,
  invoiceBeforeFee,
  formatSats,
  formatUsdt,
  LIQUID_FEE_RESERVE_SAT,
  makerFeeSat,
  partnerPercentOf,
  readAssetSubmarineTerms,
  readBtcLightningTerms,
  readChainBtcLbtcTerms,
  readChainLiquidUsdtTerms,
  readChainLusdtToBtcTerms,
  readLiquidUsdtTerms,
  readUsdtRgbTerms,
  type AssetSubmarineTerms,
  type BtcLightningTerms,
  type UsdtRgbTerms,
} from "./btc-lightning-model";
import type { SwapSelectorNetwork } from "./swap-selector-options";

/**
 * A wallet account the maker routes touch. RGB_L1 holds on-chain BTC and USDT
 * on RGB; LIQUID holds L-USDT (and the L-BTC its fees are paid in).
 */
export type MakerAccount = "RGB_L1" | "SPARK" | "RGB_LN" | "EXTERNAL_LN" | "ARKADE" | "LIQUID";

/** One side of a maker route: an asset held by an account. */
export interface MakerEndpoint {
  readonly account: MakerAccount;
  readonly ticker: "BTC" | "USDT";
}

export interface MakerRoute {
  readonly from: MakerEndpoint;
  readonly to: MakerEndpoint;
  /**
   * Submarine: on-chain BTC in, Lightning out. Reverse: Lightning in, on chain
   * out. Chain: lock on one chain, claim on the other (BTC → L-USDT, L-USDT →
   * BTC, BTC → L-BTC), no Lightning leg.
   */
  readonly kind: "submarine" | "reverse" | "intents" | "chain";
}

/** Which accounts are connected and able to take part. */
export interface MakerAccountAvailability {
  readonly bitcoin: boolean;
  readonly spark: boolean;
  readonly lightningNode: boolean;
  /** A connected NWC/LND wallet that can pay invoices. */
  readonly externalPay: boolean;
  /** The same wallet can also issue invoices (NWC `make_invoice`). */
  readonly externalInvoice: boolean;
  readonly arkade: boolean;
  /** The Liquid account, for the L-USDT routes. Absent reads as not connected. */
  readonly liquid?: boolean;
  readonly intentsSend?: boolean;
  readonly intentsReceive?: boolean;
}

export const MAKER_ACCOUNT_NETWORK: Record<MakerAccount, SwapSelectorNetwork> = {
  RGB_L1: "Bitcoin",
  SPARK: "Spark",
  RGB_LN: "LN",
  EXTERNAL_LN: "Lightning wallet",
  ARKADE: "Arkade",
  LIQUID: "Liquid",
};

export const MAKER_OPTION_PREFIX = "maker:";

export function makerOptionId(endpoint: MakerEndpoint): string {
  return `${MAKER_OPTION_PREFIX}${endpoint.account}:${endpoint.ticker}`;
}

export function parseMakerOptionId(id: string | null | undefined): MakerEndpoint | null {
  if (!id?.startsWith(MAKER_OPTION_PREFIX)) return null;
  const [account, ticker] = id.slice(MAKER_OPTION_PREFIX.length).split(":");
  if (!(account in MAKER_ACCOUNT_NETWORK)) return null;
  if (ticker !== "BTC" && ticker !== "USDT") return null;
  return { account: account as MakerAccount, ticker };
}

/** The network an endpoint shows under; USDT on RGB L1 gets the RGB badge, L-USDT Liquid's. */
export function makerEndpointNetwork(endpoint: MakerEndpoint): SwapSelectorNetwork {
  if (endpoint.ticker === "USDT") return endpoint.account === "LIQUID" ? "Liquid" : "RGB";
  return MAKER_ACCOUNT_NETWORK[endpoint.account];
}

/** The maker's symbol for an endpoint's asset: BTC, USDT-RGB or L-USDT. */
export function makerAssetOf(endpoint: MakerEndpoint): "BTC" | "L-BTC" | "USDT-RGB" | "L-USDT" {
  if (endpoint.ticker !== "USDT") return endpoint.account === "LIQUID" ? "L-BTC" : "BTC";
  return endpoint.account === "LIQUID" ? "L-USDT" : "USDT-RGB";
}

/** A route that locks or receives USDT on RGB or L-USDT through the asset paths. */
export function isAssetRoute(route: MakerRoute): boolean {
  if (route.kind === "chain") return route.from.ticker === "USDT" || route.to.ticker === "USDT";
  return route.kind === "submarine"
    ? route.from.ticker === "USDT"
    : makerAssetOf(route.to) === "L-USDT";
}

/** A route whose network fees are L-BTC from the Liquid account. */
export function usesLiquidFees(route: MakerRoute): boolean {
  // A BTC → L-BTC chain claim is a plain Liquid spend: no wallet-funded PSET.
  if (route.kind === "chain") return isAssetRoute(route);
  return route.from.account === "LIQUID" || route.to.account === "LIQUID";
}

/**
 * Whether the wallet's own L-BTC pays this route's Liquid fees. Not for an
 * L-USDT payout from a non-Liquid source when the swap SDK claims from the
 * L-BTC the maker's lockup carries for it: the claim is the only Liquid
 * transaction this wallet makes there, and the maker's quote covers its fee.
 */
export function walletPaysLiquidFees(
  route: MakerRoute,
  capabilities: MakerV2AssetCapabilities | null | undefined,
): boolean {
  if (!usesLiquidFees(route)) return false;
  const lusdtPayout =
    (route.kind === "reverse" || route.kind === "chain") &&
    route.to.account === "LIQUID" &&
    route.to.ticker === "USDT" &&
    route.from.account !== "LIQUID";
  return !(lusdtPayout && capabilities?.liquidUsdtClaimsFromFeeOutput === true);
}

/**
 * Executable maker routes between connected accounts. Direct Arkade/Lightning
 * routes require a live Intents capability; the composed Arkade → USDT-RGB
 * route remains on the maker reverse flow. The one chain swap the maker
 * serves, on-chain BTC → L-USDT on Liquid, needs both the Bitcoin and the
 * Liquid account and no Lightning account.
 */
export function buildMakerRoutes(
  pairs: MakerV2Pairs | null | undefined,
  accounts: MakerAccountAvailability,
): MakerRoute[] {
  if (!pairs) return [];
  const routes: MakerRoute[] = [];
  const bitcoin: MakerEndpoint = { account: "RGB_L1", ticker: "BTC" };
  const lightningPayers: MakerAccount[] = [
    ...(accounts.lightningNode ? (["RGB_LN"] as const) : []),
    ...(accounts.externalPay ? (["EXTERNAL_LN"] as const) : []),
  ];
  const lightningPayees: MakerAccount[] = [
    ...(accounts.lightningNode ? (["RGB_LN"] as const) : []),
    ...(accounts.externalInvoice ? (["EXTERNAL_LN"] as const) : []),
  ];

  const arkade: MakerEndpoint = { account: "ARKADE", ticker: "BTC" };
  if (accounts.arkade && accounts.intentsSend && readArkadeCorridorTerms(pairs)) {
    for (const account of lightningPayees) {
      routes.push({ from: arkade, to: { account, ticker: "BTC" }, kind: "intents" });
    }
  }
  if (
    accounts.arkade &&
    accounts.intentsReceive &&
    readBtcLightningTerms(pairs, "toBitcoin", "ARKD")
  ) {
    for (const account of lightningPayers) {
      routes.push({ from: { account, ticker: "BTC" }, to: arkade, kind: "intents" });
    }
  }

  if (accounts.bitcoin && readBtcLightningTerms(pairs, "toLightning")) {
    for (const account of lightningPayees) {
      routes.push({ from: bitcoin, to: { account, ticker: "BTC" }, kind: "submarine" });
    }
  }
  if (accounts.bitcoin && readBtcLightningTerms(pairs, "toBitcoin")) {
    for (const account of lightningPayers) {
      routes.push({ from: { account, ticker: "BTC" }, to: bitcoin, kind: "reverse" });
    }
  }
  const usdtRgb: MakerEndpoint = { account: "RGB_L1", ticker: "USDT" };
  if (accounts.bitcoin && readUsdtRgbTerms(pairs)) {
    for (const account of [
      ...lightningPayers,
      ...(accounts.arkade && readArkadeCorridorTerms(pairs) ? (["ARKADE"] as const) : []),
    ]) {
      routes.push({ from: { account, ticker: "BTC" }, to: usdtRgb, kind: "reverse" });
    }
    // On-chain BTC pays the same reverse's hold invoice through a submarine,
    // which the maker pays in-process.
    if (readBtcLightningTerms(pairs, "toLightning")) {
      routes.push({ from: bitcoin, to: usdtRgb, kind: "submarine" });
    }
  }
  // USDT on RGB → Lightning: the RGB-L1 account locks USDT, the maker pays
  // an invoice on one of this wallet's Lightning accounts. On-chain BTC and
  // Arkade are reached the same way: the invoice is the maker's own hold
  // invoice for a Lightning → BTC reverse or an Intents receive, which the
  // maker pays in-process.
  if (accounts.bitcoin && readAssetSubmarineTerms(pairs, "USDT-RGB")) {
    for (const account of lightningPayees) {
      routes.push({ from: usdtRgb, to: { account, ticker: "BTC" }, kind: "submarine" });
    }
    if (readBtcLightningTerms(pairs, "toBitcoin")) {
      routes.push({ from: usdtRgb, to: bitcoin, kind: "submarine" });
    }
    if (
      accounts.arkade &&
      accounts.intentsReceive &&
      readBtcLightningTerms(pairs, "toBitcoin", "ARKD")
    ) {
      routes.push({ from: usdtRgb, to: arkade, kind: "submarine" });
    }
  }
  const lbtc: MakerEndpoint = { account: "LIQUID", ticker: "BTC" };
  if (accounts.liquid && readBtcLightningTerms(pairs, "toLightning", "L-BTC")) {
    for (const account of lightningPayees) {
      routes.push({ from: lbtc, to: { account, ticker: "BTC" }, kind: "submarine" });
    }
  }
  if (accounts.liquid && readBtcLightningTerms(pairs, "toBitcoin", "L-BTC")) {
    for (const account of lightningPayers) {
      routes.push({ from: { account, ticker: "BTC" }, to: lbtc, kind: "reverse" });
    }
  }
  const lusdt: MakerEndpoint = { account: "LIQUID", ticker: "USDT" };
  if (accounts.liquid && readAssetSubmarineTerms(pairs, "L-USDT")) {
    for (const account of lightningPayees) {
      routes.push({ from: lusdt, to: { account, ticker: "BTC" }, kind: "submarine" });
    }
  }
  // Lightning → L-USDT. No Arkade: the maker pays its own invoice in-process
  // only for a USDT-RGB lock.
  if (accounts.liquid && readLiquidUsdtTerms(pairs)) {
    for (const account of lightningPayers) {
      routes.push({ from: { account, ticker: "BTC" }, to: lusdt, kind: "reverse" });
    }
  }
  // Chain swaps between the Bitcoin and Liquid accounts. No Lightning leg.
  if (accounts.bitcoin && accounts.liquid) {
    if (readChainLiquidUsdtTerms(pairs)) routes.push({ from: bitcoin, to: lusdt, kind: "chain" });
    if (readChainLusdtToBtcTerms(pairs)) routes.push({ from: lusdt, to: bitcoin, kind: "chain" });
    if (readChainBtcLbtcTerms(pairs)) routes.push({ from: bitcoin, to: lbtc, kind: "chain" });
  }
  return routes;
}

/**
 * A submarine whose payout is not a Lightning account: it pays the maker's
 * own hold invoice for a Lightning → on-chain BTC or USDT-RGB reverse, or an
 * Arkade Intents receive, and the maker pays it in-process.
 */
export function isHopPayout(route: MakerRoute): boolean {
  return (
    route.kind === "submarine" && (route.to.account === "RGB_L1" || route.to.account === "ARKADE")
  );
}

export function sameEndpoint(a: MakerEndpoint, b: MakerEndpoint): boolean {
  return a.account === b.account && a.ticker === b.ticker;
}

export function findMakerRoute(
  routes: readonly MakerRoute[],
  from: MakerEndpoint | null,
  to: MakerEndpoint | null,
): MakerRoute | null {
  if (!from || !to) return null;
  return routes.find((r) => sameEndpoint(r.from, from) && sameEndpoint(r.to, to)) ?? null;
}

/** The account that pays the maker's invoice on a reverse route. */
export function reversePayer(route: MakerRoute): MakerV2ReversePaymentProtocol | null {
  if (route.kind !== "reverse") return null;
  const account = route.from.account;
  return account === "RGB_L1" || account === "LIQUID" ? null : account;
}

// ── Amounts ───────────────────────────────────────────────────────────────

/** What the maker is expected to ask this wallet to lock for an invoice. */
export function submarineLockupFor(invoiceSat: number, terms: BtcLightningTerms): number {
  return invoiceSat + makerFeeSat(invoiceSat, terms);
}

/**
 * The largest invoice whose expected lockup fits in `sendSat`. The user types
 * what leaves the Bitcoin account; the invoice is sized backwards from it, and
 * rounding favours the user, so the maker's real ask should not exceed it.
 */
export function submarineInvoiceForSend(sendSat: number, terms: BtcLightningTerms): number {
  if (!Number.isSafeInteger(sendSat) || sendSat <= terms.minerFeeSat) return 0;
  return invoiceBeforeFee(
    sendSat - terms.minerFeeSat,
    terms.feePercent,
    (invoice) => submarineLockupFor(invoice, terms) <= sendSat,
  );
}

/** The partner fee inside a route's fees, over every maker swap the route makes. */
export interface PartnerFee {
  readonly sat: number;
  readonly usdtUnits: number;
  /** One percentage per maker swap that charges it. */
  readonly percents: readonly number[];
}

/** Sum the partner fee of each swap in a route; empty when none declares one. */
function partnerFeeOf(
  legs: readonly {
    terms: { partnerPercent?: number } | null | undefined;
    amount: number;
    unit?: "usdt";
  }[],
): { partnerFee?: PartnerFee } {
  let sat = 0;
  let usdtUnits = 0;
  const percents: number[] = [];
  for (const { terms, amount, unit } of legs) {
    const percent = terms?.partnerPercent;
    if (!percent || amount <= 0) continue;
    const fee = Math.round((amount * percent) / 100);
    if (unit === "usdt") usdtUnits += fee;
    else sat += fee;
    percents.push(percent);
  }
  return percents.length > 0 ? { partnerFee: { sat, usdtUnits, percents } } : {};
}

/** The partner fee as the review shows it, e.g. "5,000 sat · 5%", or null. */
export function partnerFeeText(estimate: MakerEstimate): string | null {
  const fee = estimate.partnerFee;
  if (!fee) return null;
  const amounts = [
    ...(fee.usdtUnits > 0 ? [formatUsdt(fee.usdtUnits, estimate.receiveDecimals ?? 6)] : []),
    ...(fee.sat > 0 ? [formatSats(fee.sat)] : []),
  ];
  return `${amounts.join(" + ")} · ${fee.percents.map((percent) => `${percent}%`).join(" + ")}`;
}

/** What a route is expected to deliver for `sendSat`, and what the maker keeps. */
export interface MakerEstimate {
  /**
   * The swap's own amount: what leaves a Bitcoin lockup, or the reverse
   * invoice. From a USDT source, USDT units (see `sourceDecimals`).
   */
  readonly sendSat: number;
  /**
   * Sats leaving the source account. Equal to `sendSat` except from Arkade,
   * which locks the invoice plus the Intents corridor's fee to pay it.
   */
  readonly debitSat: number;
  /** Sats (BTC) or USDT units (six decimals) expected to arrive. */
  readonly receive: number;
  /** The maker's cut in sats, corridor fee included; a USDT payout's cut is in `feeUsdtUnits`. */
  readonly feeSat: number;
  readonly feeUsdtUnits: number;
  /** The partner's part of the fees above, when the maker declares one. */
  readonly partnerFee?: PartnerFee;
  /** For submarine routes, the invoice amount the wallet will issue. */
  readonly invoiceSat: number;
  /** The amount the maker's limits apply to. */
  readonly limitedSat: number;
  /** Set when the source is USDT: `sendSat`/`debitSat` are units with these decimals. */
  readonly sourceDecimals?: number;
  /** Set when the payout is USDT: `receive` is units with these decimals. */
  readonly receiveDecimals?: number;
  /** The route's network fees are paid in L-BTC from the Liquid account. */
  readonly lbtcFees?: boolean;
}

export interface MakerTerms {
  readonly btc: BtcLightningTerms | null;
  readonly usdt: UsdtRgbTerms | null;
  /** USDT → Lightning: the asset submarine pair. */
  readonly asset?: AssetSubmarineTerms | null;
  /** USDT → on-chain BTC or Arkade: the Lightning → BTC leg its invoice pays. */
  readonly payout?: BtcLightningTerms | null;
  /** The Arkade → Lightning corridor, when Arkade pays the reverse invoice. */
  readonly corridor: BtcLightningTerms | null;
}

/**
 * The maker's Arkade → Lightning corridor terms (`ARKD/BTC` submarine): what
 * Arkade locks on top of an invoice it pays through Intents. An estimate when
 * another solver serves the corridor; the background bounds the real quote.
 */
export function readArkadeCorridorTerms(
  pairs: MakerV2Pairs | null | undefined,
): BtcLightningTerms | null {
  const table = pairs?.submarine as Record<string, Record<string, unknown> | undefined> | undefined;
  const pair = table?.ARKD?.BTC as
    | {
        limits?: { minimal?: unknown; maximal?: unknown };
        fees?: { percentage?: unknown; minerFees?: unknown };
      }
    | undefined;
  if (!pair) return null;
  const num = (value: unknown) => {
    const n = typeof value === "string" ? Number(value) : value;
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  };
  const minSat = num(pair.limits?.minimal);
  const maxSat = num(pair.limits?.maximal);
  const feePercent = num(pair.fees?.percentage);
  if (minSat === null || maxSat === null || feePercent === null) return null;
  return {
    minSat,
    maxSat,
    feePercent,
    minerFeeSat: num(pair.fees?.minerFees) ?? 0,
    ...partnerPercentOf(pair),
  };
}

export function readMakerTerms(
  pairs: MakerV2Pairs | null | undefined,
  route: MakerRoute | null,
): MakerTerms {
  if (!route) return { btc: null, usdt: null, corridor: null };
  if (route.kind === "intents") {
    return {
      btc: readBtcLightningTerms(
        pairs,
        route.from.account === "ARKADE" ? "toLightning" : "toBitcoin",
        "ARKD",
      ),
      usdt: null,
      corridor: null,
    };
  }
  const corridor = route.from.account === "ARKADE" ? readArkadeCorridorTerms(pairs) : null;
  if (route.kind === "submarine") {
    const source = makerAssetOf(route.from);
    if (source === "USDT-RGB" || source === "L-USDT") {
      const payout = isHopPayout(route)
        ? readBtcLightningTerms(pairs, "toBitcoin", route.to.account === "ARKADE" ? "ARKD" : "BTC")
        : undefined;
      return {
        btc: null,
        usdt: null,
        asset: readAssetSubmarineTerms(pairs, source),
        corridor,
        ...(payout !== undefined ? { payout } : {}),
      };
    }
    return {
      btc: readBtcLightningTerms(pairs, "toLightning", source),
      // On-chain BTC → USDT-RGB: the Lightning → USDT-RGB leg its invoice pays.
      usdt: route.to.ticker === "USDT" ? readUsdtRgbTerms(pairs) : null,
      corridor,
    };
  }
  if (route.kind === "chain") {
    if (route.from.ticker === "USDT") {
      return { btc: null, usdt: null, asset: readChainLusdtToBtcTerms(pairs), corridor: null };
    }
    if (route.to.ticker === "USDT") {
      return { btc: null, usdt: readChainLiquidUsdtTerms(pairs), corridor: null };
    }
    return { btc: readChainBtcLbtcTerms(pairs), usdt: null, corridor: null };
  }
  if (makerAssetOf(route.to) === "L-USDT") {
    return { btc: null, usdt: readLiquidUsdtTerms(pairs), corridor };
  }
  if (route.to.ticker === "USDT") return { btc: null, usdt: readUsdtRgbTerms(pairs), corridor };
  return {
    btc: readBtcLightningTerms(pairs, "toBitcoin", route.to.account === "LIQUID" ? "L-BTC" : "BTC"),
    usdt: null,
    corridor,
  };
}

/** What Arkade locks to pay an invoice of `invoiceSat` through the corridor. */
export function corridorDebitFor(invoiceSat: number, corridor: BtcLightningTerms): number {
  return submarineLockupFor(invoiceSat, corridor);
}

/** The largest swap amount whose source debit fits in `debitSat`. */
export function makerSendForDebit(route: MakerRoute, terms: MakerTerms, debitSat: number): number {
  if (route.from.account === "LIQUID" && route.from.ticker === "BTC") {
    return Math.max(0, Math.floor(debitSat) - LIQUID_FEE_RESERVE_SAT);
  }
  if (route.from.account !== "ARKADE" || !terms.corridor) return Math.max(0, Math.floor(debitSat));
  return submarineInvoiceForSend(Math.floor(debitSat), terms.corridor);
}

/** Share of an asset lockup left free at confirm for the rate to move before the maker prices it. */
export const ASSET_LOCKUP_HEADROOM = 0.003;

/**
 * The invoice to issue at confirm for an asset submarine whose review sized it
 * as `reviewedInvoiceSat` for `sendUnits`. The maker prices the lockup from its
 * live rate at create, so the invoice is resized from `live` (the terms read at
 * confirm) and kept `ASSET_LOCKUP_HEADROOM` below what they would allow; never
 * above the reviewed invoice. 0 when the live terms are unreadable.
 */
export function assetInvoiceAtConfirm(
  sendUnits: number,
  reviewedInvoiceSat: number,
  live: AssetSubmarineTerms | null | undefined,
): number {
  if (!live) return 0;
  const fits = assetInvoiceForSend(Math.floor(sendUnits * (1 - ASSET_LOCKUP_HEADROOM)), live);
  return Math.max(0, Math.min(reviewedInvoiceSat, fits));
}

export function estimateMakerRoute(
  route: MakerRoute,
  terms: MakerTerms,
  sendSat: number,
): MakerEstimate | null {
  if (!Number.isSafeInteger(sendSat) || sendSat <= 0) return null;
  if ((route.kind === "submarine" || route.kind === "chain") && route.from.ticker === "USDT") {
    const asset = terms.asset;
    if (!asset) return null;
    const invoiceSat = assetInvoiceForSend(sendSat, asset);
    const valueSat = Math.floor(sendSat * asset.satPerUnit);
    let receive = invoiceSat;
    if (route.kind === "submarine" && isHopPayout(route)) {
      if (!terms.payout) return null;
      receive = Math.max(0, invoiceSat - makerFeeSat(invoiceSat, terms.payout));
    }
    return {
      sendSat,
      debitSat: sendSat,
      receive,
      feeSat: Math.max(0, valueSat - receive),
      feeUsdtUnits: 0,
      ...partnerFeeOf([
        { terms: asset, amount: invoiceSat },
        { terms: isHopPayout(route) ? terms.payout : null, amount: invoiceSat },
      ]),
      invoiceSat,
      limitedSat: sendSat,
      sourceDecimals: asset.decimals,
      ...(asset.asset === "L-USDT" ? { lbtcFees: true } : {}),
    };
  }
  if (route.kind === "submarine" || route.kind === "intents") {
    if (!terms.btc) return null;
    const invoiceSat = submarineInvoiceForSend(sendSat, terms.btc);
    if (route.to.ticker === "USDT") {
      if (!terms.usdt) return null;
      const payout = usdtForInvoice(invoiceSat, terms.usdt);
      return {
        sendSat,
        debitSat: sendSat,
        receive: payout.receive,
        feeSat: sendSat - invoiceSat,
        feeUsdtUnits: payout.feeUsdtUnits,
        ...partnerFeeOf([
          { terms: terms.btc, amount: invoiceSat },
          { terms: terms.usdt, amount: invoiceSat * terms.usdt.unitsPerSat, unit: "usdt" },
        ]),
        invoiceSat,
        limitedSat: invoiceSat,
        receiveDecimals: terms.usdt.decimals ?? 6,
      };
    }
    return {
      sendSat,
      debitSat: sendSat,
      receive: invoiceSat,
      feeSat: sendSat - invoiceSat,
      feeUsdtUnits: 0,
      ...partnerFeeOf([{ terms: terms.btc, amount: invoiceSat }]),
      invoiceSat,
      limitedSat: invoiceSat,
    };
  }
  const debitSat =
    route.from.account === "ARKADE" && terms.corridor
      ? corridorDebitFor(sendSat, terms.corridor)
      : sendSat;
  const corridorFeeSat = debitSat - sendSat;
  if (route.to.ticker === "USDT") {
    const usdt = terms.usdt;
    if (!usdt) return null;
    const { receive, feeUsdtUnits } = usdtForInvoice(sendSat, usdt);
    return {
      sendSat,
      debitSat,
      receive,
      feeSat: corridorFeeSat,
      feeUsdtUnits,
      ...partnerFeeOf([
        { terms: terms.corridor, amount: sendSat },
        { terms: usdt, amount: sendSat * usdt.unitsPerSat, unit: "usdt" },
      ]),
      invoiceSat: 0,
      limitedSat: sendSat,
      receiveDecimals: usdt.decimals ?? 6,
      ...(usesLiquidFees(route) ? { lbtcFees: true } : {}),
    };
  }
  if (!terms.btc) return null;
  const feeSat = makerFeeSat(sendSat, terms.btc);
  return {
    sendSat,
    debitSat,
    receive: Math.max(0, sendSat - feeSat),
    feeSat: feeSat + corridorFeeSat,
    feeUsdtUnits: 0,
    ...partnerFeeOf([
      { terms: terms.corridor, amount: sendSat },
      { terms: terms.btc, amount: sendSat },
    ]),
    invoiceSat: 0,
    limitedSat: sendSat,
  };
}

/** What a USDT reverse locks for an invoice of `invoiceSat`, and its cut. */
function usdtForInvoice(
  invoiceSat: number,
  usdt: UsdtRgbTerms,
): { receive: number; feeUsdtUnits: number } {
  const gross = invoiceSat * usdt.unitsPerSat;
  const receive = Math.max(
    0,
    Math.floor(gross * (1 - usdt.feePercent / 100) - usdt.lockupFeeUnits),
  );
  return { receive, feeUsdtUnits: Math.max(0, Math.round(gross) - receive) };
}

/**
 * The tighter of the maker's limits for the route, of the USDT reverse an
 * on-chain BTC submarine pays and, from Arkade, of the corridor.
 */
export function makerLimits(terms: MakerTerms): { minSat: number; maxSat: number } | null {
  const source = terms.btc ?? terms.usdt;
  if (!source) return null;
  const bounds: { minSat: number; maxSat: number }[] = [source];
  if (terms.btc && terms.usdt) bounds.push(terms.usdt);
  if (terms.corridor) bounds.push(terms.corridor);
  return {
    minSat: Math.max(...bounds.map((bound) => bound.minSat)),
    maxSat: Math.min(...bounds.map((bound) => bound.maxSat)),
  };
}

/** Confirmations this wallet waits for before a route settles, for the "Arrives" row. */
export function makerConfirmations(route: MakerRoute): number {
  if (route.kind === "intents") return 0;
  // The on-chain payout leg is claimed like a reverse.
  if (route.kind === "submarine") return route.to.account === "RGB_L1" ? 3 : 1;
  // A chain swap claims the maker's lockup on its to-side.
  if (route.kind === "chain") return route.to.account === "LIQUID" ? 2 : 3;
  // A Liquid lockup is final at two confirmations (maker-v2-settle.ts).
  return usesLiquidFees(route) ? 2 : 3;
}

// ── Asset routes: limits, balance and fee checks ───────────────────────────

/** Most sats an asset swap's invoice may carry; the background's per-swap cap. */
export const MAX_ASSET_SWAP_SAT = 1_000_000;

/** Why an asset route cannot run, as an i18n key under `makerSwap`, or null. */
export type AssetRouteProblem =
  "engineMissing" | "unavailable" | "insufficient" | "notEnoughLbtc" | "belowMin" | "aboveMax";

export function assetRouteProblem(args: {
  route: MakerRoute;
  terms: MakerTerms;
  estimate: MakerEstimate | null;
  /** In the source's own unit, as `estimate.debitSat`. */
  balance: number | null;
  /** Confirmed L-BTC in the Liquid account, for L-USDT routes. */
  lbtcSat: number | null;
  /** The wallet engine can run this route. */
  engineReady: boolean;
  /** The background's asset-route probe, for {@link walletPaysLiquidFees}. */
  capabilities?: MakerV2AssetCapabilities | null;
}): AssetRouteProblem | null {
  const { route, terms, estimate, balance, lbtcSat, engineReady } = args;
  if (!engineReady) return "engineMissing";
  if (!estimate) return "unavailable";
  if (balance !== null && estimate.debitSat > balance) return "insufficient";
  if (
    walletPaysLiquidFees(route, args.capabilities) &&
    lbtcSat !== null &&
    lbtcSat < LIQUID_FEE_RESERVE_SAT
  ) {
    return "notEnoughLbtc";
  }
  if (route.kind === "submarine" || (route.kind === "chain" && route.from.ticker === "USDT")) {
    const asset = terms.asset;
    if (!asset) return "unavailable";
    if (estimate.sendSat < assetMinUnits(route, asset) || estimate.invoiceSat <= 0) {
      return "belowMin";
    }
    if (estimate.sendSat > asset.maxUnits || estimate.invoiceSat > MAX_ASSET_SWAP_SAT) {
      return "aboveMax";
    }
    return null;
  }
  const usdt = terms.usdt;
  if (!usdt) return "unavailable";
  if (estimate.sendSat < usdt.minSat) return "belowMin";
  if (estimate.sendSat > Math.min(usdt.maxSat, MAX_ASSET_SWAP_SAT)) return "aboveMax";
  return null;
}

/**
 * Headroom over the maker's minimum for a hop payout. Its invoice comes from
 * the payout leg's own quote and can land a little under the review's, and
 * the USDT lock is priced from that invoice, so a swap of exactly the minimum
 * would lock just under it and be refused.
 */
const HOP_MIN_HEADROOM_BPS = 100;

/** The least a USDT-source route accepts, in source units. */
export function assetMinUnits(route: MakerRoute, asset: AssetSubmarineTerms): number {
  if (!isHopPayout(route)) return asset.minUnits;
  return Math.ceil((asset.minUnits * (10_000 + HOP_MIN_HEADROOM_BPS)) / 10_000);
}

/**
 * A swap failure as the swap screen shows it: the wallet's internal checks
 * speak in raw units and pair cards, which mean nothing to the user.
 */
export function makerErrorText(message: string): string {
  if (/\bunfunded_reservation_limit\b/.test(message)) {
    return "The maker's liquidity is reserved for pending swaps. Try again after those reservations expire.";
  }
  if (/units; this invoice needs about/.test(message)) {
    return "Amount too close to this route's minimum. Try a slightly larger amount.";
  }
  if (/accepted pair card implies|this wallet will lock at its own rate/.test(message)) {
    return "The maker's quote didn't pass the wallet's price check, so nothing was sent. Try again in a moment.";
  }
  return message;
}

/** What the swap screen says for each asset-route problem (static i18n keys). */
export const ASSET_ROUTE_PROBLEM_TEXT: Record<AssetRouteProblem, string> = {
  engineMissing: "Not available in this wallet yet",
  unavailable: "Route unavailable",
  insufficient: "Insufficient Balance",
  notEnoughLbtc: "Not enough L-BTC for fees",
  belowMin: "Below the minimum",
  aboveMax: "Above the maximum",
};

/**
 * Whether the wallet engine can run an asset route, from the background's
 * capability probe. Unknown reads as not ready: the background refuses the
 * route anyway, and the probe answers with the first state read.
 */
export function assetRouteReady(
  route: MakerRoute,
  capabilities: MakerV2AssetCapabilities | null | undefined,
): boolean {
  if (!isAssetRoute(route)) return true;
  if (!capabilities) return false;
  return usesLiquidFees(route)
    ? capabilities.liquidUsdt.ready
    : capabilities.usdtRgbToLightning.ready;
}

/** The route's limits as text in the unit the user types. */
export function assetRouteLimitsText(route: MakerRoute, terms: MakerTerms): string | null {
  if (route.kind === "submarine" || (route.kind === "chain" && route.from.ticker === "USDT")) {
    const asset = terms.asset;
    if (!asset) return null;
    return `${formatUsdt(assetMinUnits(route, asset), asset.decimals).replace(/ USDT$/, "")} – ${formatUsdt(
      asset.maxUnits,
      asset.decimals,
    )}`;
  }
  const usdt = terms.usdt;
  if (!usdt) return null;
  return `${formatSats(usdt.minSat).replace(/ sat$/, "")} – ${formatSats(
    Math.min(usdt.maxSat, MAX_ASSET_SWAP_SAT),
  )}`;
}

/** The maker's fee terms for the route, e.g. "0.5% + 1,000 sat". */
export function assetRouteFeeTermsText(route: MakerRoute, terms: MakerTerms): string | null {
  if (route.kind === "submarine" || (route.kind === "chain" && route.from.ticker === "USDT")) {
    const asset = terms.asset;
    if (!asset) return null;
    return `${asset.feePercent}% + ${formatSats(asset.minerFeeSat)}`;
  }
  const usdt = terms.usdt;
  if (!usdt) return null;
  return `${usdt.feePercent}%`;
}
