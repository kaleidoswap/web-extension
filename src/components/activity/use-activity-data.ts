import { rgbFailureReason } from "@/lib/transfers/rgb-failure-reason";
import type {
  RgbInstantOfferRow,
  RgbInstantPurchaseRow,
} from "@/lib/runtime/background-api-protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { i18n } from "@/i18n";
import { rgbTransferPhase, type RgbTransferPhase } from "@/lib/transfers/rgb-transfer-phase";
import { useTranslation } from "react-i18next";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import { isCanonicalRgbAssetId, isRgbAssetView } from "@/lib/assets/utils";
import { isAdapterBtcAsset } from "@/lib/assets/known-assets";
import { isLiquidPolicyAsset } from "@/lib/wallet/liquid-assets";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { buildSparkActivityFilter } from "@/protocols/spark/activity";
import { getNostrDappActivity, type NostrDappActivityEntry } from "@/protocols/nostr/dapp-activity";
import { getTransferAmount } from "@/protocols/rgb/assignment";
import { loadCrossChainOrders, type CrossChainOrderRecord } from "@/lib/crosschain-order-history";
import {
  buildArkadeIntentsActivity,
  removeArkadeIntentsCoveredLegs,
} from "./arkade-intents-activity";
import { buildMakerSwapActivity, removeMakerSwapCoveredLegs } from "./maker-swaps-activity";
import { removeFlashnetCoveredLegs } from "./flashnet-swap-activity";
import {
  normalizePaymentSummaryStatus,
  normalizeTransferSummaryStatus,
  normalizeUnifiedTransactionSummaryStatus,
} from "@/lib/transfers/status";
import type {
  ArkadeIntentsSwapView,
  MakerV2SwapSummary,
  NodePayment,
  NodeSwap,
  LightningNwcHistoryItemView,
} from "@/lib/runtime/background-api-protocol";
import type { UnifiedTransaction } from "@/protocols/types/base";
import type { ActivityItem, ActivityItemType } from "./types";
import { formatAssetAmount, formatOnchainBtc, formatSats } from "./formatters";
import { mapSwapStatus } from "@/protocols/rgb/helpers";
import { exactWholeSats } from "@/lib/transfers/lightning-nwc";
import {
  mapNodeTransactionMovement,
  type OnchainBtcMovement,
} from "@/lib/transfers/onchain-btc-movement";

/** The row's sub-line: an unsettled RGB transfer's phase, or a mint. */
function rgbActivityLabel(phase: RgbTransferPhase | null, kind: string): string | undefined {
  if (phase) return i18n.t(`rgbPhase.${phase}`);
  return kind === "Mint" ? i18n.t("rgbPhase.minted") : undefined;
}

export interface UseActivityData {
  items: ActivityItem[];
  isLoading: boolean;
  /** The first load has painted but some sources have not answered yet. */
  isSettling: boolean;
  isRefreshing: boolean;
  loadError: string | null;
  loadWarning: string | null;
  refresh: () => Promise<void>;
}

const LEGACY_CROSSCHAIN_ASSET_DECIMALS: Readonly<Record<string, number>> = {
  BTC: 8,
  ETH: 18,
  SOL: 9,
  USDB: 6,
  USDC: 6,
  USDT: 6,
};

/** Compatibility inference for history written before route decimals were persisted. */
function legacyCrossChainDecimals(ticker: string): number | undefined {
  return LEGACY_CROSSCHAIN_ASSET_DECIMALS[ticker.trim().toUpperCase()];
}

function persistedDecimals(value: number | undefined, ticker: string): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0
    ? value
    : legacyCrossChainDecimals(ticker);
}

function formatCrossChainAmount(raw: string, precision: number | undefined): string {
  return precision === undefined ? "Amount unavailable" : formatAssetAmount(raw, precision);
}

export function mapCrossChainOrderActivityItem(o: CrossChainOrderRecord): ActivityItem {
  const isBridge = o.direction === "bridge";
  const isSparkSwap = o.direction === "swap";
  const showSource = isSparkSwap && !o.destAmountRaw;
  const sourcePrecision = persistedDecimals(o.sourceDecimals, o.sourceAsset);
  const destPrecision = persistedDecimals(o.destDecimals, o.destToken);
  const destIsBtc = o.destToken.toUpperCase() === "BTC";
  const destSats =
    destIsBtc && destPrecision === 8 && o.destAmountRaw ? Number(o.destAmountRaw) : undefined;
  const displayAmount = o.destAmountRaw
    ? formatCrossChainAmount(o.destAmountRaw, destPrecision)
    : o.sourceAmountRaw
      ? formatCrossChainAmount(o.sourceAmountRaw, sourcePrecision)
      : "—";
  const chainSuffix = (chain: string) =>
    chain && chain.toLowerCase() !== "spark"
      ? ` on ${chain.charAt(0).toUpperCase()}${chain.slice(1)}`
      : chain
        ? " on Spark"
        : "";
  const sourceSide = o.sourceAmountRaw
    ? `${formatCrossChainAmount(o.sourceAmountRaw, sourcePrecision)} ${o.sourceAsset}${chainSuffix(o.sourceChain)}`
    : o.sourceAsset
      ? `${o.sourceAsset}${chainSuffix(o.sourceChain)}`
      : undefined;
  const destSide = o.destAmountRaw
    ? `${displayAmount} ${o.destToken}${chainSuffix(o.destChain)}`
    : `${o.destToken}${chainSuffix(o.destChain)}`;

  return {
    id: `crosschain-${o.orderId}`,
    type: "swap",
    source: "transfer",
    direction: isBridge ? "inbound" : "outbound",
    asset: showSource ? o.sourceAsset : o.destToken,
    assetName: showSource
      ? `${o.sourceAsset} on Spark`
      : `${o.destToken}${chainSuffix(isBridge ? "spark" : o.destChain)}`,
    assetTicker: showSource ? o.sourceAsset : o.destToken,
    assetPrecision: (showSource ? sourcePrecision : destPrecision) ?? 0,
    amount: displayAmount,
    rawSats: destSats,
    status:
      isSparkSwap && o.status === "refunded"
        ? "refunded"
        : o.status === "completed"
          ? "confirmed"
          : o.status === "failed" || o.status === "refunded" || o.status === "expired"
            ? "failed"
            : "pending",
    timestamp: o.completedAt,
    txid: o.sparkTxHash || o.externalTxHash || o.orderId,
    ...(isSparkSwap && { paymentHash: o.orderId }),
    layer: "Spark",
    from: sourceSide,
    to: destSide,
    kind: isSparkSwap
      ? `Flashnet Orchestra swap · ${o.status}`
      : `Cross-chain ${isBridge ? "deposit" : "withdrawal"} · ${o.status}`,
  };
}

export function mapOnchainMovementActivityItem(movement: OnchainBtcMovement): ActivityItem {
  return {
    id: movement.id,
    type: movement.direction === "inbound" ? "receive" : "send",
    source: "onchain",
    asset: "BTC",
    assetName: "Bitcoin",
    assetTicker: "sats",
    assetPrecision: 0,
    amount: formatOnchainBtc(movement.amountSat),
    rawSats: movement.amountSat,
    status: movement.status,
    timestamp: movement.timestamp,
    txid: movement.txid,
    layer: "L1",
    fee: movement.feeSat,
    label: movement.label,
  };
}

/**
 * A collaborative exit (offboard): a send settled in a commitment transaction
 * rather than an Ark transaction, whose output lands on-chain.
 */
export function isArkadeExitHistoryTx(tx: UnifiedTransaction): boolean {
  if (tx.type !== "send") return false;
  const key = (tx.protocolData as { key?: Record<string, unknown> } | undefined)?.key;
  return (
    typeof key?.commitmentTxid === "string" &&
    key.commitmentTxid !== "" &&
    !key.arkTxid &&
    !key.boardingTxid
  );
}

/**
 * One Arkade wallet history entry (send, receive, boarding or offboard) as
 * activity. The engine reports every send settled; an offboard is pending
 * until its commitment transaction confirms, per `exitConfirmed`.
 */
export function mapArkadeHistoryActivityItem(
  tx: UnifiedTransaction,
  exitConfirmed?: Readonly<Record<string, boolean>>,
): ActivityItem | null {
  if (tx.type !== "send" && tx.type !== "receive") return null;
  if (!isAdapterBtcAsset(tx.asset)) return null;
  const key = (tx.protocolData as { key?: { boardingTxid?: unknown } } | undefined)?.key;
  const isBoarding = typeof key?.boardingTxid === "string" && key.boardingTxid !== "";
  const isExit = isArkadeExitHistoryTx(tx);
  const sats = Number(tx.amount) || 0;
  const status =
    isExit && exitConfirmed?.[tx.id] === false
      ? "pending"
      : normalizeUnifiedTransactionSummaryStatus(tx.status);
  return {
    id: `arkade-${tx.type}-${tx.id}`,
    type: tx.type,
    source: isBoarding || isExit ? "onchain" : "payment",
    asset: "BTC",
    assetName: "Bitcoin",
    assetTicker: "sats",
    assetPrecision: 0,
    amount: formatOnchainBtc(sats),
    rawSats: sats,
    status,
    timestamp: tx.timestamp > 0 ? tx.timestamp : undefined,
    txid: tx.id,
    layer: "Arkade",
    label: isBoarding ? "Boarding" : isExit ? "Offboard" : undefined,
  };
}

/**
 * One Spark send or receive as activity. Native BTC is the adapter's "BTC"
 * id; a token is shown under its own id whatever ticker its issuer chose.
 */
export function mapSparkActivityItem(
  tx: UnifiedTransaction,
  liveAssetMap: Record<string, { ticker: string; precision: number; name: string }>,
): ActivityItem | null {
  if (tx.type !== "send" && tx.type !== "receive") return null;
  const isBtc = !tx.asset || isAdapterBtcAsset(tx.asset);
  // The engine only knows metadata for tokens still in the balance; the
  // inventory fills the gap for the rest.
  const known = !isBtc && tx.asset?.id ? liveAssetMap[tx.asset.id] : undefined;
  const precision = known?.precision ?? tx.asset?.precision ?? 0;
  const protocolData = tx.protocolData as
    { type?: unknown; paymentHash?: unknown; preimage?: unknown } | undefined;
  const paymentHash =
    typeof protocolData?.paymentHash === "string" && protocolData.paymentHash
      ? protocolData.paymentHash
      : undefined;
  const preimage =
    typeof protocolData?.preimage === "string" && protocolData.preimage
      ? protocolData.preimage
      : undefined;
  const status = normalizeUnifiedTransactionSummaryStatus(tx.status);
  return {
    id: `spark-${tx.id}`,
    type: tx.type,
    source: "payment",
    asset: isBtc ? "BTC" : (tx.asset?.id ?? ""),
    assetName: known?.name ?? tx.asset?.name,
    assetTicker: isBtc ? "sats" : (known?.ticker ?? tx.asset?.ticker ?? ""),
    assetPrecision: precision,
    amount:
      precision > 0 && !isBtc
        ? formatAssetAmount(tx.amount, precision)
        : formatOnchainBtc(tx.amount),
    rawSats: isBtc ? tx.amount : undefined,
    status,
    timestamp: tx.timestamp,
    txid: paymentHash ?? tx.id,
    paymentHash,
    preimage: tx.type === "send" && status === "confirmed" ? preimage : undefined,
    fee: typeof tx.fee === "number" && tx.fee > 0 ? tx.fee : undefined,
    layer: "Spark",
    kind: typeof protocolData?.type === "string" ? protocolData.type : undefined,
  };
}

/**
 * A Liquid history row as Activity shows it. A transaction the adapter has
 * no timestamp for — unconfirmed, or whose block time is not known yet — has
 * no timestamp here either: `0` would be 1970, which sorts a brand-new
 * send to the very bottom of the list.
 */
export function mapLiquidHistoryActivityItem(tx: UnifiedTransaction): ActivityItem | null {
  // A self transfer (consolidation, redeposit) moved nothing but its fee: it
  // is listed as an outgoing row of that fee, labelled, not as a receive.
  const isSelf = (tx.type as string) === "self";
  if (!isSelf && tx.type !== "send" && tx.type !== "receive") return null;
  const ticker = tx.asset?.ticker;
  const isBtc = !tx.asset || isLiquidPolicyAsset(tx.asset.id ?? "");
  const precision = tx.asset?.precision ?? 0;
  return {
    id: `liquid-${tx.id}`,
    type: isSelf ? "send" : (tx.type as "send" | "receive"),
    label: isSelf ? "Self-transfer" : undefined,
    source: "payment",
    asset: tx.asset?.id ?? "BTC",
    assetName: tx.asset?.name,
    assetTicker: isBtc ? "sats" : ticker!,
    assetPrecision: precision,
    amount:
      precision > 0 && !isBtc
        ? formatAssetAmount(tx.amount, precision)
        : formatOnchainBtc(tx.amount),
    rawSats: isBtc ? tx.amount : undefined,
    status: normalizeUnifiedTransactionSummaryStatus(tx.status),
    timestamp: tx.timestamp > 0 ? tx.timestamp : undefined,
    txid: tx.id,
    layer: "Liquid",
  };
}

/**
 * Newest first. An item without a timestamp is one the chain has not dated
 * yet — a pending send or receive — and belongs at the top with the newest,
 * not at the bottom as if it were from 1970.
 */
export function sortActivityNewestFirst(items: ActivityItem[]): ActivityItem[] {
  return [...items].sort((a, b) => {
    if (a.timestamp === undefined || b.timestamp === undefined) {
      if (a.timestamp === b.timestamp) return 0;
      return a.timestamp === undefined ? -1 : 1;
    }
    return b.timestamp - a.timestamp;
  });
}

export function mapNostrDappActivityItem(entry: NostrDappActivityEntry): ActivityItem | null {
  if (!entry.type.startsWith("nwc_payment_")) return null;
  const sats = entry.amountSats ?? Math.ceil((entry.amountMsat ?? 0) / 1000);
  if (sats <= 0) return null;
  const status =
    entry.type === "nwc_payment_paid"
      ? "confirmed"
      : entry.type === "nwc_payment_failed" || entry.type === "nwc_payment_cancelled"
        ? "failed"
        : "pending";
  const isZap = !!entry.zap;
  const kind =
    entry.type === "nwc_payment_prompted"
      ? isZap
        ? "Nostr Zap Approval"
        : "NWC Payment Approval"
      : entry.type === "nwc_payment_failed"
        ? isZap
          ? "Nostr Zap Failed"
          : "NWC Payment Failed"
        : entry.type === "nwc_payment_cancelled"
          ? isZap
            ? "Nostr Zap Cancelled"
            : "NWC Payment Cancelled"
          : isZap
            ? "Nostr Zap"
            : "NWC Payment";

  return {
    id: `nostr-${entry.id}`,
    type: isZap ? "nostr_zap" : "send",
    source: "payment",
    asset: "BTC",
    assetName: "Bitcoin",
    assetTicker: "sats",
    assetPrecision: 0,
    amount: formatOnchainBtc(sats),
    rawSats: sats,
    status,
    timestamp: entry.createdAt,
    txid: entry.result?.paymentHash || entry.id,
    layer: "LN",
    paymentHash: entry.result?.paymentHash,
    preimage: status === "confirmed" ? entry.result?.preimage || undefined : undefined,
    recipientId: entry.zap?.recipient || entry.destination,
    kind,
    origin: entry.origin || entry.label,
    clientPubkey: entry.clientPubkey,
    relay: entry.relay,
    invoicePreview: entry.invoicePreview,
    zapRequestId: entry.zap?.requestId,
    zapReceiptStatus:
      isZap && entry.type === "nwc_payment_paid"
        ? (entry.zap?.receiptStatus ?? "pending")
        : undefined,
    fee:
      entry.result?.feesPaidMsat && entry.result.feesPaidMsat > 0
        ? Math.ceil(entry.result.feesPaidMsat / 1000)
        : undefined,
    sparkTransferId: entry.result?.sparkTransferId,
  };
}

/**
 * An NWC payment over Spark is both a Spark transfer row (the real debit,
 * fee included) and an NWC dapp row (origin, zap, hash). Fold the dapp
 * context into the Spark row and drop the duplicate.
 */
export function mergeNwcPaymentsIntoSparkRows(items: ActivityItem[]): void {
  const sparkRows = new Map<string, ActivityItem>();
  for (const item of items) {
    if (item.layer === "Spark" && item.type === "send")
      sparkRows.set(item.txid.toLowerCase(), item);
  }
  if (sparkRows.size === 0) return;
  for (let i = items.length - 1; i >= 0; i--) {
    const nwc = items[i];
    const spark = nwc.sparkTransferId && sparkRows.get(nwc.sparkTransferId.toLowerCase());
    if (!spark) continue;
    Object.assign(spark, {
      type: nwc.type,
      kind: nwc.kind,
      origin: nwc.origin,
      clientPubkey: nwc.clientPubkey,
      relay: nwc.relay,
      invoicePreview: nwc.invoicePreview,
      paymentHash: nwc.paymentHash,
      preimage: nwc.preimage,
      recipientId: nwc.recipientId,
      zapRequestId: nwc.zapRequestId,
      zapReceiptStatus: nwc.zapReceiptStatus,
      fee: spark.fee ?? nwc.fee,
    } satisfies Partial<ActivityItem>);
    items.splice(i, 1);
  }
}

export function mapLightningNwcHistoryItem(entry: LightningNwcHistoryItemView): ActivityItem {
  const incoming = entry.direction === "incoming";
  const status = incoming
    ? entry.status === "paid"
      ? "confirmed"
      : entry.status === "unpaid" || entry.status === "unknown"
        ? "pending"
        : "failed"
    : entry.status === "succeeded"
      ? "confirmed"
      : entry.status === "pending" || entry.status === "unknown"
        ? "pending"
        : "failed";
  const timestampSeconds = entry.settledAtUnixSeconds ?? entry.createdAtUnixSeconds;

  return {
    id: `lightning-nwc-${entry.direction}-${entry.paymentHash}`,
    type: incoming ? "receive" : "send",
    source: "payment",
    asset: "BTC",
    assetName: "Bitcoin",
    assetTicker: "sats",
    assetPrecision: 0,
    amount: entry.amountSats ?? "Amount unavailable",
    rawSats: exactWholeSats(entry.amountSats),
    status,
    timestamp: timestampSeconds === undefined ? undefined : timestampSeconds * 1_000,
    txid: entry.paymentHash,
    layer: "LN",
    paymentHash: entry.paymentHash,
    preimage: !incoming && status === "confirmed" ? entry.preimage : undefined,
    kind: incoming ? "Lightning deposit" : "Lightning payment",
  };
}

export function mapRlnSwapActivityItem(
  swap: NodeSwap,
  side: "maker" | "taker",
  assetMap: Record<string, { ticker: string; precision: number; name: string }>,
): ActivityItem {
  const resolve = (assetId?: string | null) => {
    const isBtc = !assetId || assetId.toLowerCase() === "btc";
    if (isBtc) {
      return {
        id: "BTC",
        ticker: "BTC",
        precision: 0,
        name: "Bitcoin",
        isBtc: true,
      };
    }
    const metadata = assetMap[assetId];
    return {
      id: assetId,
      ticker: metadata?.ticker ?? "RGB",
      precision: metadata?.precision ?? 0,
      name: metadata?.name ?? "RGB asset",
      isBtc: false,
    };
  };
  const from = resolve(swap.from_asset);
  const to = resolve(swap.to_asset);
  const fromRaw = swap.qty_from;
  const fromRawString = String(fromRaw).trim();
  const fromAmount: bigint | null =
    typeof fromRaw === "number"
      ? Number.isSafeInteger(fromRaw) && fromRaw >= 0
        ? BigInt(fromRaw)
        : null
      : /^\d+$/.test(fromRawString)
        ? BigInt(fromRawString)
        : null;
  // A legacy/injected transport may hand us an already-rounded unsafe number.
  // Its original digits are unrecoverable, so never present that number as an
  // exact asset amount. The HTTP listSwaps path supplies decimal strings.
  const displayAmountUnavailable = fromAmount === null;
  // Maker/RLN represents the BTC leg in msat, while RGB legs are raw asset
  // units. Convert only BTC to sats for the standard Activity formatter.
  const fromSats = from.isBtc && fromAmount !== null ? fromAmount / 1_000n : undefined;
  const tsSec = swap.completed_at ?? swap.initiated_at ?? swap.requested_at;

  return {
    id: `rln-swap-${side}-${swap.payment_hash}`,
    type: "swap",
    source: "payment",
    asset: from.id,
    assetName: from.name,
    assetTicker: from.isBtc ? "sats" : from.ticker,
    assetPrecision: from.precision,
    amount: displayAmountUnavailable
      ? "Amount unavailable"
      : from.isBtc
        ? formatOnchainBtc(fromSats ?? 0n)
        : formatAssetAmount(fromAmount, from.precision),
    rawSats: fromSats,
    status: mapSwapStatus(swap.status),
    timestamp: tsSec ? tsSec * 1000 : undefined,
    txid: swap.payment_hash,
    layer: "RGB-LN",
    paymentHash: swap.payment_hash,
    from: from.ticker,
    to: to.ticker,
    kind: `KaleidoSwap atomic swap · ${side}`,
  };
}

/**
 * Aggregates wallet activity across every source (RGB Lightning payments,
 * on-chain BTC, RGB transfers, Spark, Arkade VTXOs/boarding) into a single
 * timestamp-sorted {@link ActivityItem} list. Owns the loading/refresh/error
 * state. Extracted from Activity.tsx so the component file stays focused on
 * filtering + rendering.
 */
/** An instant offer listed for sale, as an activity row: nothing moved yet. */
export function mapInstantOfferActivityItem(
  offer: RgbInstantOfferRow,
  asset: { id: string; ticker: string; precision: number; name: string },
): ActivityItem {
  return {
    id: `offer-${offer.origin}-${offer.offerId}`,
    type: "offer",
    source: "transfer",
    asset: asset.id,
    assetName: asset.name,
    assetTicker: asset.ticker,
    assetPrecision: asset.precision,
    amount: formatAssetAmount(offer.amount, asset.precision),
    status: offer.stage === "moving" ? "pending" : "confirmed",
    label: i18n.t("instantOffers.activity.listed", {
      amount: Number(offer.priceSats).toLocaleString(),
    }),
    timestamp: offer.createdAt * 1000,
    txid: "",
    layer: "RGB-L1",
    origin: offer.origin,
  };
}

/** Labels for the RGB transfers of instant offers, by TXID, and the listings themselves. */
export function instantOfferActivity(
  offers: RgbInstantOfferRow[],
  purchases: RgbInstantPurchaseRow[],
): { labels: Map<string, string>; listed: RgbInstantOfferRow[] } {
  const labels = new Map<string, string>();
  for (const o of offers) {
    if (!o.txid) continue;
    const price = Number(o.priceSats).toLocaleString();
    if (o.stage === "sold")
      labels.set(o.txid, i18n.t("instantOffers.activity.sold", { amount: price }));
    else if (o.stage === "cancelled")
      labels.set(o.txid, i18n.t("instantOffers.activity.cancelled"));
    else if (o.stage === "moving") labels.set(o.txid, i18n.t("instantOffers.activity.moved"));
  }
  for (const p of purchases) {
    labels.set(
      p.txid,
      i18n.t("instantOffers.activity.bought", { amount: Number(p.priceSats).toLocaleString() }),
    );
  }
  return { labels, listed: offers };
}

async function loadInstantOfferActivity(): Promise<ReturnType<typeof instantOfferActivity> | null> {
  try {
    const { offers, purchases } = await backgroundApi.listRgbInstantOffers();
    return instantOfferActivity(offers, purchases);
  } catch (err) {
    log.warn("Failed to load instant offers:", err);
    return null;
  }
}

export function useActivityData(): UseActivityData {
  const { t } = useTranslation();
  // Read through a ref so a language switch relabels the next load without
  // re-arming every effect keyed on `loadActivity`.
  const tRef = useRef(t);
  tRef.current = t;
  const loadAssets = useWalletStore((state) => state.loadAssets);
  // RGB activity comes from whichever backing is connected — node-backed
  // RGB_LN or node-less RGB_L1. The background resolves "RGB_LN" → RGB_L1 when
  // only L1 is up, so gating on either backing surfaces L1 deposits/transfers.
  const isRgbConnected = useWalletStore(
    (state) => state.accounts.RGB.connected || state.accounts.RGB_L1.connected,
  );
  const isRgbLnConnected = useWalletStore((state) => state.accounts.RGB.connected);
  const isRgbL1Connected = useWalletStore((state) => state.accounts.RGB_L1.connected);

  const [items, setItems] = useState<ActivityItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  // True from the first paint until every source has answered: the list on
  // screen is still filling in, so an empty tab is not yet an empty tab.
  const [isSettling, setIsSettling] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const loadRun = useRef(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadWarning, setLoadWarning] = useState<string | null>(null);

  const loadActivity = useCallback(
    async (progressive = false) => {
      // A newer load owns the list. An older one that is still in flight must
      // not publish over it.
      const run = ++loadRun.current;
      const superseded = () => run !== loadRun.current;
      const allItems: ActivityItem[] = [];
      const errors: string[] = [];
      let lightningNwcHistoryComplete = true;
      // Populated by the Flashnet swap-history source below and consumed
      // after every source has resolved (see the dedup pass before the final
      // commit): a Flashnet swap's two legs (IN-asset send, OUT-asset
      // receive) each also surface as a plain Spark send/receive elsewhere,
      // since neither leg alone carries the pairing or the fee.
      const flashnetCoveredTransferIds = new Set<string>();
      let arkadeIntentsSwaps: ArkadeIntentsSwapView[] = [];
      let makerSwaps: MakerV2SwapSummary[] = [];

      const liveAssetMap: Record<
        string,
        { id: string; ticker: string; precision: number; name: string }
      > = {};
      const rgbAssetMap: Record<
        string,
        { id: string; ticker: string; precision: number; name: string }
      > = {};
      // Build the asset metadata map (name/ticker/precision, for RGB naming)
      // from the inventory the dashboard/connect flow already populated. Do NOT
      // block the whole activity load on a fresh loadAssets — that awaits the
      // slowest protocol SDK (Spark/Arkade balance fetches run ~7-11s), which was
      // the dominant chunk of the page's load time. Only a genuine cold start
      // (nothing cached yet) waits once; otherwise we refresh in the background
      // so balances stay fresh for other screens without stalling here.
      const buildAssetMaps = () => {
        for (const key of Object.keys(liveAssetMap)) delete liveAssetMap[key];
        for (const key of Object.keys(rgbAssetMap)) delete rgbAssetMap[key];
        for (const asset of useWalletStore.getState().assetInventory) {
          liveAssetMap[asset.asset_id] = {
            id: asset.asset_id,
            ticker: asset.ticker,
            precision: asset.precision ?? 8,
            name: asset.name,
          };
          if (isRgbAssetView(asset) && isCanonicalRgbAssetId(asset.asset_id)) {
            rgbAssetMap[asset.asset_id] = liveAssetMap[asset.asset_id];
          }
        }
      };
      buildAssetMaps();
      // Cold start (nothing cached): don't hold every source hostage to the
      // slowest protocol's asset load — only the RGB tasks truly need the
      // metadata map for naming/iteration, so they alone await assetsReady;
      // Spark/Arkade/Liquid/local sources start immediately.
      let assetsReady: Promise<void> = Promise.resolve();
      if (Object.keys(liveAssetMap).length === 0) {
        assetsReady = loadAssets()
          .then(buildAssetMaps)
          .catch(() => {
            // Non-fatal — RGB amounts may show raw values, transfers skipped.
          });
      } else {
        // Warm — refresh balances in the background, never awaited here.
        void loadAssets();
      }

      // Every source below is independent and network-bound, so they run
      // concurrently — total load time is the slowest single source. Each task
      // owns its try/catch and pushes into the shared list (safe under JS's
      // single thread); the final sort reorders regardless, so push order
      // doesn't matter.
      //
      // Sections that hit the RGB node are skipped when RGB is disconnected so
      // we don't surface a misleading error banner.
      const sparkConnected = useWalletStore.getState().accounts.SPARK.connected;
      const liquidConnected = useWalletStore.getState().accounts.LIQUID.connected;
      const arkadeConnected = useWalletStore.getState().accounts.ARKADE.connected;

      // Progressive paint: on the initial load, publish each source's rows the
      // moment it resolves so fast sources (on-chain, Liquid, RGB) show in well
      // under a second instead of waiting on the slowest (Spark ~7s). The list
      // is hidden while isLoading is true, so flip it off at the first paint that
      // has something to show (or once everything has settled, even if empty).
      // On refresh we only commit the final result, so the visible list never
      // momentarily shrinks to a single source and back.
      let painted = false;
      const commit = (final = false) => {
        if (superseded() || (!progressive && !final)) return;
        // A swap's legs also arrive as plain sends and receives. Drop the ones
        // the swaps known so far already stand for, so they never show as rows
        // of their own only to vanish on the final pass.
        const visible = final ? allItems : [...allItems];
        if (!final) {
          removeFlashnetCoveredLegs(visible, flashnetCoveredTransferIds);
          removeArkadeIntentsCoveredLegs(visible, arkadeIntentsSwaps);
          removeMakerSwapCoveredLegs(visible, makerSwaps);
        }
        const sorted = sortActivityNewestFirst(visible);
        setItems(sorted);
        if (!painted && (sorted.length > 0 || final)) {
          painted = true;
          setIsLoading(false);
        }
      };

      await Promise.all([
        // 1. Lightning payments (BTC LN + RGB LN). node-less RGB_L1 has no
        //    channels/payments, so skip it there.
        (async () => {
          if (!isRgbLnConnected) return;
          // RGB-LN payment naming reads liveAssetMap — wait for the cold load.
          await assetsReady;
          try {
            const paymentsRes = (await backgroundApi.listNodePayments("RGB_LN")) as {
              payments?: NodePayment[];
            };
            const payments = paymentsRes?.payments || [];
            for (const p of payments) {
              const isRgb = !!p.asset_id;
              const assetInfo = p.asset_id ? liveAssetMap[p.asset_id] : null;
              const summaryStatus = normalizePaymentSummaryStatus(p.status);

              // Skip zero-amount pending invoices: amountless invoices we generated
              // but that were never paid have no BTC or asset amount and sit forever
              // in "pending" — they clutter history with no useful information.
              const hasBtcAmount = (p.amt_msat ?? 0) > 0;
              const hasAssetAmount = (p.asset_amount ?? 0) > 0;
              if (summaryStatus === "pending" && !hasBtcAmount && !hasAssetAmount) continue;

              let displayAmount: string;
              let assetTicker: string;
              let assetPrecision: number;

              if (isRgb && assetInfo) {
                // Show the RGB asset amount as the primary amount; BTC leg stored separately
                displayAmount = formatAssetAmount(p.asset_amount ?? 0, assetInfo.precision);
                assetTicker = assetInfo.ticker;
                assetPrecision = assetInfo.precision;
              } else if (isRgb) {
                // asset_id present but not in map — show asset_amount raw, label unknown
                displayAmount = String(p.asset_amount ?? 0);
                assetTicker = "asset";
                assetPrecision = 0;
              } else {
                displayAmount = formatSats(p.amt_msat ?? 0);
                assetTicker = "sats";
                assetPrecision = 0;
              }

              const rawSats = !isRgb ? Math.floor((p.amt_msat ?? 0) / 1000) : undefined;

              allItems.push({
                id: `payment-${p.payment_hash || `${p.created_at ?? 0}-${p.amt_msat ?? 0}-${p.asset_id ?? "btc"}`}`,
                type: p.inbound ? "receive" : "send",
                source: "payment",
                asset: p.asset_id || "BTC",
                assetName: assetInfo?.name ?? (isRgb ? "Asset" : "Bitcoin"),
                assetTicker,
                assetPrecision,
                amount: displayAmount,
                rawSats,
                // Keep the msat value so the expanded detail can show the BTC leg
                btcAmountMsat: isRgb ? (p.amt_msat ?? undefined) : undefined,
                status: summaryStatus,
                timestamp: p.created_at ? p.created_at * 1000 : undefined,
                txid: p.payment_hash || "",
                layer: isRgb ? "RGB-LN" : "LN",
                paymentHash: p.payment_hash,
                preimage:
                  !p.inbound && summaryStatus === "confirmed" ? p.preimage || undefined : undefined,
              });
            }
          } catch (err) {
            log.warn("Failed to load payments:", err);
            errors.push("payments");
          }
          commit();
        })(),

        // 1b. Maker/RLN atomic swaps. Payments expose individual Lightning
        // legs; listNodeSwaps is the authoritative atomic settlement tying
        // the BTC and RGB sides together under one payment hash.
        (async () => {
          if (!isRgbLnConnected) return;
          await assetsReady;
          try {
            const swapRes = await backgroundApi.listNodeSwaps("RGB_LN");
            const byPaymentHash = new Map<string, { swap: NodeSwap; side: "maker" | "taker" }>();
            for (const swap of swapRes.maker ?? []) {
              byPaymentHash.set(swap.payment_hash, { swap, side: "maker" });
            }
            // Prefer taker when both sides are returned for the local node:
            // this popup's quote/review/confirm journey is the taker.
            for (const swap of swapRes.taker ?? []) {
              byPaymentHash.set(swap.payment_hash, { swap, side: "taker" });
            }
            for (const { swap, side } of byPaymentHash.values()) {
              allItems.push(mapRlnSwapActivityItem(swap, side, liveAssetMap));
            }
          } catch (err) {
            log.warn("Failed to load maker/RLN swap activity:", err);
            errors.push("swaps");
          }
          commit();
        })(),

        // 2. On-chain BTC transactions.
        (async () => {
          if (!isRgbConnected) return;
          try {
            const txRes = await backgroundApi.listNodeTransactions(undefined, "RGB_LN");
            const transactions = txRes?.transactions || [];
            transactions.forEach((tx, index) => {
              const movement = mapNodeTransactionMovement(tx, index);
              if (movement) allItems.push(mapOnchainMovementActivityItem(movement));
            });
          } catch (err) {
            log.warn("Failed to load on-chain transactions:", err);
            errors.push("onchain");
          }
          commit();
        })(),

        // 3. RGB on-chain transfers — one node call per asset. These ran in a
        //    sequential loop before (N round-trips back to back); fan them out.
        (async () => {
          if (!isRgbConnected) return;
          // Iterates rgbAssetMap — needs the cold asset load to have landed.
          await assetsReady;
          const offers = isRgbL1Connected ? await loadInstantOfferActivity() : null;
          await Promise.all(
            Object.values(rgbAssetMap).map(async (asset) => {
              try {
                const transferRes = await backgroundApi.listNodeTransfers(
                  { asset_id: asset.id },
                  "RGB_LN",
                );
                const transfers = transferRes?.transfers || [];
                for (const t of transfers) {
                  const kind = t.kind || "Send";
                  let type: ActivityItemType = "send";
                  if (kind === "ReceiveBlind" || kind === "ReceiveWitness") type = "receive";
                  // a mint this wallet made pays its recipient: it is outgoing
                  else if (kind === "Issuance" || kind === "Inflation") type = "issuance";
                  else if (kind === "Send") type = "send";

                  const rawAmount = getTransferAmount(t);

                  allItems.push({
                    id: `transfer-${t.txid || asset.id}-${t.idx ?? t.created_at ?? 0}`,
                    type,
                    source: "transfer",
                    asset: asset.id,
                    assetName: asset.name,
                    assetTicker: asset.ticker,
                    assetPrecision: asset.precision,
                    amount: formatAssetAmount(rawAmount, asset.precision),
                    status: normalizeTransferSummaryStatus(t.status),
                    phase: rgbTransferPhase(t.status, kind, t.mint_lock_pending),
                    failureReason: rgbFailureReason(t),
                    expiresAt: typeof t.expiration === "number" ? t.expiration : undefined,
                    label:
                      (t.txid ? offers?.labels.get(t.txid) : undefined) ??
                      rgbActivityLabel(rgbTransferPhase(t.status, kind, t.mint_lock_pending), kind),
                    timestamp: t.created_at ? t.created_at * 1000 : undefined,
                    txid: t.txid || "",
                    layer: "RGB-L1",
                    recipientId: t.recipient_id,
                    kind: t.kind,
                    batchTransferIdx: t.batch_transfer_idx,
                  });
                }
              } catch (err) {
                log.warn(`Failed to load transfers for ${asset.ticker}:`, err);
              }
            }),
          );
          for (const offer of offers?.listed ?? []) {
            const asset = rgbAssetMap[offer.assetId];
            if (!asset) continue;
            allItems.push(mapInstantOfferActivityItem(offer, asset));
          }
          commit();
        })(),

        // 4. Spark activity (BTC + token transactions)
        (async () => {
          try {
            if (sparkConnected) {
              const sparkTransactions = await backgroundApi.listTransactions(
                buildSparkActivityFilter(),
                "SPARK",
              );
              for (const tx of sparkTransactions) {
                const item = mapSparkActivityItem(tx, liveAssetMap);
                if (item) allItems.push(item);
              }
            }
          } catch (err) {
            log.warn("Failed to load Spark activity:", err);
          }
          commit();
        })(),

        // 4b. Liquid activity (L-BTC + Liquid asset transactions)
        (async () => {
          try {
            if (liquidConnected) {
              const liquidTransactions = await backgroundApi.listTransactions(undefined, "LIQUID");
              for (const tx of liquidTransactions) {
                const item = mapLiquidHistoryActivityItem(tx);
                if (item) allItems.push(item);
              }
            }
          } catch (err) {
            log.warn("Failed to load Liquid activity:", err);
          }
          commit();
        })(),

        // 4c. Nostr Wallet Connect activity. These rows make browser-initiated
        // zap/payment budget decisions visible in the same history as wallet sends.
        (async () => {
          try {
            const nostrActivity = await getNostrDappActivity();
            for (const entry of nostrActivity) {
              const item = mapNostrDappActivityItem(entry);
              if (item) allItems.push(item);
            }
          } catch (err) {
            log.warn("Failed to load Nostr wallet activity:", err);
          }
          commit();
        })(),

        // 4d. External Lightning wallet history. The background
        // returns a strict public view; unsupported list_transactions simply
        // yields no rows without affecting the other Activity sources.
        (async () => {
          try {
            const status = await backgroundApi.lightningNwcGetStatus();
            if (!status.connected || !status.configured) return;
            const history = await backgroundApi.lightningNwcListHistory({ limit: 50 });
            if (!history.supported) return;
            if (!history.complete) lightningNwcHistoryComplete = false;
            for (const entry of history.items) {
              allItems.push(mapLightningNwcHistoryItem(entry));
            }
          } catch (err) {
            log.warn("Failed to load Lightning activity:", err);
            lightningNwcHistoryComplete = false;
          }
          commit();
        })(),

        // 5. Arkade Intents corridor swaps. Their own source because neither
        // leg is visible to the queries below: the Arkade side is a covenant
        // spend no VTXO listing attributes to a payment, and the Lightning
        // side never touches this wallet's node.
        (async () => {
          try {
            if (arkadeConnected) {
              const { swaps } = await backgroundApi.listArkadeIntentsSwaps();
              arkadeIntentsSwaps = swaps;
              allItems.push(
                ...buildArkadeIntentsActivity(swaps, (key, options) =>
                  String(tRef.current(key, options)),
                ),
              );
            }
          } catch (err) {
            log.warn("Failed to load Arkade Intents swap history:", err);
          }
          commit();
        })(),

        // Maker-rs v2 swaps between this wallet's own accounts, read from the
        // background's swap records.
        (async () => {
          try {
            const { swaps } = await backgroundApi.listMakerV2Swaps();
            makerSwaps = swaps;
            allItems.push(...buildMakerSwapActivity(swaps));
          } catch (err) {
            log.warn("Failed to load maker swap history:", err);
          }
          commit();
        })(),

        // 6. Arkade history (sends, receives, boarding) and asset VTXOs. BTC
        //    rows come from the wallet's transaction history, not current
        //    VTXOs: a send's change VTXO is not a receive, and spent VTXOs
        //    are still history.
        (async () => {
          try {
            if (arkadeConnected) {
              const [history, vtxos] = await Promise.all([
                backgroundApi.listTransactions(undefined, "ARKADE"),
                backgroundApi.getArkVtxos().catch((err) => {
                  log.warn("Failed to load Arkade asset VTXOs:", err);
                  return [];
                }),
              ]);

              const exitTxids = history
                .filter(isArkadeExitHistoryTx)
                .sort((a, b) => b.timestamp - a.timestamp)
                .map((tx) => tx.id);
              const exitConfirmed = exitTxids.length
                ? await backgroundApi.getArkTxConfirmed(exitTxids).catch((err) => {
                    log.warn("Failed to read Arkade offboard confirmations:", err);
                    return {};
                  })
                : {};

              for (const tx of history) {
                const item = mapArkadeHistoryActivityItem(tx, exitConfirmed);
                if (item) allItems.push(item);
              }

              for (const v of vtxos ?? []) {
                const txid = String(v.txid) || "";
                const vout = String(v.vout ?? "");
                const state =
                  String(
                    v.state ?? (v.virtualStatus as { state?: string } | undefined)?.state ?? "",
                  ) || undefined;
                const timestamp =
                  typeof v.createdAt === "number" && Number.isFinite(v.createdAt)
                    ? Number(v.createdAt)
                    : Date.now();
                const assetEntries = Array.isArray(v.assets)
                  ? (v.assets as Array<Record<string, unknown>>)
                  : [];

                for (const assetEntry of assetEntries) {
                  const assetId = String(assetEntry.assetId ?? "");
                  const rawAmount = Number(assetEntry.amount ?? 0) || 0;
                  if (!assetId || rawAmount <= 0) continue;
                  const assetInfo = liveAssetMap[assetId];
                  const precision = assetInfo?.precision ?? 0;
                  allItems.push({
                    id: `ark-vtxo-${txid}-${vout}-${assetId}`,
                    type: "receive",
                    source: "payment",
                    asset: assetId,
                    assetName: assetInfo?.name ?? "Arkade Asset",
                    assetTicker: assetInfo?.ticker ?? `${assetId.slice(0, 6)}…`,
                    assetPrecision: precision,
                    amount: formatAssetAmount(rawAmount, precision),
                    // Assets ride on the VTXO's sats — surface that
                    // carrier leg like the RGB-LN btcAmountMsat (card
                    // sub-line + details).
                    btcAmountMsat:
                      (Number(v.value) || 0) > 0 ? (Number(v.value) || 0) * 1000 : undefined,
                    status: normalizeTransferSummaryStatus(state),
                    timestamp,
                    txid,
                    vout:
                      typeof v.vout === "number" && Number.isFinite(v.vout) ? v.vout : undefined,
                    layer: "Arkade",
                    recipientId: v.batchTxid ? String(v.batchTxid) : undefined,
                    kind: state ? `Asset ${state}` : "Asset receive",
                  });
                }
              }
            }
          } catch (err) {
            log.warn("Failed to load Arkade activity:", err);
          }
          commit();
        })(),

        // 7. Cross-chain withdrawals (Spark → EVM/Solana via Flashnet
        //    Orchestra). Orchestra orders, not a wallet transfer any protocol
        //    reports — read from the locally-persisted terminal-order history.
        (async () => {
          try {
            const ccOrders = await loadCrossChainOrders();
            for (const o of ccOrders) {
              if (o.direction === "swap") {
                if (o.sparkTxHash) flashnetCoveredTransferIds.add(o.sparkTxHash);
                if (o.destinationTxHash) flashnetCoveredTransferIds.add(o.destinationTxHash);
              }
              allItems.push(mapCrossChainOrderActivityItem(o));
            }
          } catch (err) {
            log.warn("Failed to load cross-chain orders:", err);
          }
          commit();
        })(),
      ]);

      if (superseded()) return;

      // Every other source has resolved by now, so the Spark legs an Orchestra
      // order also produced are already in allItems: drop them, the order row
      // stands for both.
      removeFlashnetCoveredLegs(allItems, flashnetCoveredTransferIds);
      removeArkadeIntentsCoveredLegs(allItems, arkadeIntentsSwaps);
      removeMakerSwapCoveredLegs(allItems, makerSwaps);
      mergeNwcPaymentsIntoSparkRows(allItems);

      // Final commit — guarantees the full sorted list is published and the
      // list is revealed even when every source came back empty.
      commit(true);

      if (errors.length === 3 && allItems.length === 0) {
        setLoadError("Failed to load activity. Check your connection.");
      } else {
        setLoadError(null);
      }
      setLoadWarning(
        lightningNwcHistoryComplete ? null : "Some Lightning activity could not be verified.",
      );
    },
    [loadAssets, isRgbConnected, isRgbLnConnected, isRgbL1Connected],
  );

  useEffect(() => {
    setIsLoading(true);
    setIsSettling(true);
    let replaced = false;
    // Progressive: reveal fast sources immediately, let slow ones fill in.
    loadActivity(true).finally(() => {
      if (replaced) return;
      setIsLoading(false);
      setIsSettling(false);
    });
    return () => {
      replaced = true;
    };
  }, [loadActivity]);

  const refresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      // Manual refresh means "fetch fresh data" — bust the asset-inventory
      // TTL first so loadActivity doesn't reuse a cached snapshot, then
      // re-pull every source. Non-progressive: keep the current list on
      // screen and swap it once at the end, so the refresh never flickers
      // down to a single source.
      await loadAssets({ force: true }).catch(() => {});
      await loadActivity(false);
    } finally {
      setIsRefreshing(false);
    }
  }, [loadActivity, loadAssets]);

  return { items, isLoading, isSettling, isRefreshing, loadError, loadWarning, refresh };
}
