/**
 * Pure presentation helpers for the Activity screen.
 *
 * Extracted from src/components/Activity.tsx to keep the component focused
 * on data fetching + JSX. Everything in this file is side-effect free and
 * is covered by tests/unit/activity-formatters.test.ts.
 */

import type { StatusType, NetworkType } from "kaleido-ui";
import { formatBitcoin } from "@/lib/assets/bitcoin-units";
import type { ActivityItem, ActivityItemType, ActivityNetworkFilter, ActivityTab } from "./types";

/** Above this the carrier value reads better as BTC than as a long sats figure. */
export const CARRIER_BTC_THRESHOLD_SATS = 1_000_000;

/**
 * Sats value of the output that carried an asset transfer (LN payment for
 * RGB-LN, VTXO for Arkade assets). Always shown in sats — it's a technical
 * detail, independent of the user's display-unit preference — until the
 * figure is long enough that BTC is easier to read.
 */
export function formatCarrierValue(sats: number): string {
  return formatBitcoin(sats, sats >= CARRIER_BTC_THRESHOLD_SATS ? "BTC" : "sats");
}

export function formatSats(amtMsat: number): string {
  const sats = Math.floor(amtMsat / 1000);
  return sats.toLocaleString("en-US", {
    maximumFractionDigits: 0,
    useGrouping: true,
  });
}

type RawIntegerAmount = number | string | bigint;

function exactInteger(amount: RawIntegerAmount): bigint | null {
  if (typeof amount === "bigint") return amount;
  if (typeof amount === "number") {
    return Number.isSafeInteger(amount) ? BigInt(amount) : null;
  }
  const normalized = amount.trim();
  return /^[+-]?\d+$/.test(normalized) ? BigInt(normalized) : null;
}

export function formatOnchainBtc(sats: RawIntegerAmount): string {
  const exact = exactInteger(sats);
  if (exact !== null) {
    return exact.toLocaleString("en-US");
  }
  const numeric = Number(sats);
  return (Number.isFinite(numeric) ? numeric : 0).toLocaleString("en-US", {
    maximumFractionDigits: 0,
    useGrouping: true,
  });
}

export function formatAssetAmount(amount: RawIntegerAmount, precision: number): string {
  const exact = exactInteger(amount);
  if (exact !== null && Number.isSafeInteger(precision) && precision >= 0) {
    const negative = exact < 0n;
    const digits = (negative ? -exact : exact).toString().padStart(precision + 1, "0");
    const wholeDigits = precision === 0 ? digits : digits.slice(0, -precision);
    const fraction = precision === 0 ? "" : digits.slice(-precision).replace(/0+$/, "");
    const whole = BigInt(wholeDigits).toLocaleString("en-US");
    return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
  }
  const formatted = Number(amount) / Math.pow(10, precision);
  return formatted.toLocaleString("en-US", {
    maximumFractionDigits: precision,
    minimumFractionDigits: 0,
    useGrouping: true,
  });
}

export function formatFullDate(timestamp?: number): string {
  if (!timestamp) return "—";
  return new Date(timestamp).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function truncateId(id: string, chars = 8): string {
  if (id.length <= chars * 2 + 3) return id;
  return `${id.slice(0, chars)}...${id.slice(-chars)}`;
}

export function getTypeLabel(item: ActivityItem): string {
  switch (item.type) {
    case "send":
      return "Sent";
    case "receive":
      return "Received";
    case "swap":
      return "Swap";
    case "issuance":
      return item.kind === "Inflation" ? "Inflation" : "Issuance";
    case "channel_open":
      return "Channel Open";
    case "channel_close":
      return "Channel Close";
    case "ark_vtxo":
      return "Arkade VTXO";
    case "ark_boarding":
      return "Arkade Boarding UTXO";
    case "nostr_zap":
      return item.kind || "Nostr Zap";
    case "offer":
      return "Offer";
    default:
      return "Transaction";
  }
}

export function getTypeColor(type: ActivityItemType): { icon: string; bg: string; amount: string } {
  switch (type) {
    case "send":
      return { icon: "text-tx-sent", bg: "bg-tx-sent/10", amount: "text-tx-sent" };
    case "receive":
      return { icon: "text-tx-receive", bg: "bg-tx-receive/10", amount: "text-tx-receive" };
    case "swap":
      return { icon: "text-tx-swap", bg: "bg-tx-swap/10", amount: "text-tx-swap" };
    case "issuance":
    case "channel_open":
      return {
        icon: "text-network-arkade",
        bg: "bg-network-arkade/10",
        amount: "text-network-arkade",
      };
    case "channel_close":
      return {
        icon: "text-network-bitcoin",
        bg: "bg-network-bitcoin/10",
        amount: "text-network-bitcoin",
      };
    case "ark_vtxo":
      return {
        icon: "text-network-arkade",
        bg: "bg-network-arkade/10",
        amount: "text-network-arkade",
      };
    case "ark_boarding":
      return { icon: "text-warning", bg: "bg-warning/10", amount: "text-warning" };
    case "nostr_zap":
      return { icon: "text-tx-sent", bg: "bg-tx-sent/10", amount: "text-tx-sent" };
    default:
      return { icon: "text-white/60", bg: "bg-white/5", amount: "text-white" };
  }
}

/** A refunded swap: money returned. Neither success nor failure. */
export const REFUNDED_STATUS = "refunded";

/**
 * Status for the list row (TransactionCard). kaleido-ui styles any status it
 * does not know as neutral (muted card, "remove" overlay icon) — exactly the
 * treatment a refund wants — so "refunded" is passed through on purpose.
 */
export function mapStatusToListStatus(status: string): StatusType {
  if (status === REFUNDED_STATUS) return REFUNDED_STATUS as StatusType;
  return mapStatusToBadge(status);
}

/**
 * Status for kaleido-ui's StatusBadge, which only knows its five values (an
 * unknown one would crash it). Callers render refunded with their own badge.
 */
export function mapStatusToBadge(status: string): StatusType {
  switch (status) {
    case "confirmed":
      return "completed";
    case "pending":
      return "pending";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

export function getAmountPrefix(type: ActivityItemType): string {
  switch (type) {
    case "send":
      return "-";
    case "receive":
      return "+";
    case "issuance":
      return "+";
    case "ark_vtxo":
      return ""; // Can be arbitrary depending on context, leave blank for now
    case "ark_boarding":
      return "";
    case "nostr_zap":
      return "-";
    default:
      return "";
  }
}

/** Nostr zaps are outgoing payments, so they belong in the "Sent" tab even though
 * their type is "nostr_zap" rather than "send". Arkade VTXOs and boarding
 * UTXOs are incoming funds, so they belong under "Received" even though their
 * types are the Arkade-specific ones (they render as inbound on the card). */
export function matchesActivityTab(type: ActivityItemType, tab: ActivityTab): boolean {
  switch (tab) {
    case "all":
      return true;
    case "received":
      return (
        type === "receive" || type === "issuance" || type === "ark_vtxo" || type === "ark_boarding"
      );
    case "sent":
      return type === "send" || type === "nostr_zap";
    case "swaps":
      return type === "swap";
    default:
      return true;
  }
}

export function matchesActivityNetwork(layer: NetworkType, filter: ActivityNetworkFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "onchain":
      return layer === "L1" || layer === "RGB-L1";
    case "lightning":
      return layer === "LN" || layer === "RGB-LN";
    case "rgb":
      return layer === "RGB-L1" || layer === "RGB-LN" || layer === "RGB20" || layer === "RGB21";
    case "spark":
      return layer === "Spark";
    case "arkade":
      return layer === "Arkade";
    case "liquid":
      return layer === "Liquid";
    default:
      return true;
  }
}

export function matchesActivitySearch(item: ActivityItem, searchTerm: string): boolean {
  if (!searchTerm) return true;
  const term = searchTerm.toLowerCase();
  return (
    item.txid.toLowerCase().includes(term) ||
    item.assetTicker.toLowerCase().includes(term) ||
    (item.assetName || "").toLowerCase().includes(term) ||
    (item.from || "").toLowerCase().includes(term) ||
    (item.to || "").toLowerCase().includes(term) ||
    item.type.toLowerCase().includes(term) ||
    item.status.toLowerCase().includes(term) ||
    (item.paymentHash || "").toLowerCase().includes(term) ||
    (item.recipientId || "").toLowerCase().includes(term)
  );
}
