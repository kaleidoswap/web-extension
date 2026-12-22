import { describe, expect, it } from "vitest";
import {
  formatAssetAmount,
  formatFullDate,
  formatOnchainBtc,
  formatSats,
  getAmountPrefix,
  getTypeColor,
  getTypeLabel,
  mapStatusToBadge,
  matchesActivityNetwork,
  matchesActivitySearch,
  matchesActivityTab,
  truncateId,
} from "@/components/activity/formatters";
import type { ActivityItem, ActivityItemType } from "@/components/activity/types";

function item(overrides: Partial<ActivityItem> & Pick<ActivityItem, "type">): ActivityItem {
  return {
    id: "i1",
    source: "payment",
    asset: "BTC",
    assetTicker: "BTC",
    assetPrecision: 0,
    amount: "0",
    status: "confirmed",
    txid: "tx",
    layer: "RGB-LN",
    ...overrides,
  };
}

describe("formatSats", () => {
  it("floors msat to sats and groups thousands", () => {
    expect(formatSats(1_234_567)).toBe("1,234"); // 1_234_567 msat → 1234 sats
  });

  it("returns '0' for sub-sat amounts", () => {
    expect(formatSats(999)).toBe("0");
  });

  it("handles exact-sat boundaries", () => {
    expect(formatSats(1000)).toBe("1");
    expect(formatSats(2000)).toBe("2");
  });
});

describe("formatOnchainBtc", () => {
  it("formats whole sat counts with thousands separator", () => {
    expect(formatOnchainBtc(123_456_789)).toBe("123,456,789");
    expect(formatOnchainBtc(0)).toBe("0");
  });
});

describe("formatAssetAmount", () => {
  it("scales by precision and formats with grouping", () => {
    // 1_234_500_000 / 10^8 = 12.345
    expect(formatAssetAmount(1_234_500_000, 8)).toBe("12.345");
  });

  it("returns integer assets without trailing zeros", () => {
    expect(formatAssetAmount(42, 0)).toBe("42");
  });

  it("rounds when precision can't represent the value exactly", () => {
    // 1 / 10^2 = 0.01, but Number.toLocaleString may shave trailing zeros
    expect(formatAssetAmount(1, 2)).toBe("0.01");
  });
});

describe("formatFullDate", () => {
  it("renders an em-dash when timestamp is undefined or 0 (falsy)", () => {
    expect(formatFullDate(undefined)).toBe("—");
    expect(formatFullDate(0)).toBe("—");
  });

  it("produces a date with month, day, year, hour, minute", () => {
    // 2024-03-15 12:00:00 UTC
    const ts = Date.UTC(2024, 2, 15, 12, 0, 0);
    const out = formatFullDate(ts);
    expect(out).toMatch(/Mar/);
    expect(out).toMatch(/15/);
    expect(out).toMatch(/2024/);
    // Hour rendering depends on locale/TZ; just assert it has a ':' minute sep
    expect(out).toMatch(/\d{1,2}:\d{2}/);
  });
});

describe("truncateId", () => {
  it("passes through when the id fits within prefix + suffix + '...'", () => {
    expect(truncateId("short")).toBe("short");
    // 8 + 8 + 3 = 19 — exactly the threshold; not truncated
    expect(truncateId("0123456789abcdefghi")).toBe("0123456789abcdefghi");
  });

  it("truncates longer ids with the default 8-char window", () => {
    const id = "0".repeat(8) + "MIDDLE_PART_DROPPED" + "9".repeat(8);
    expect(truncateId(id)).toBe("00000000...99999999");
  });

  it("respects a custom chars parameter", () => {
    expect(truncateId("0123456789abcdef", 3)).toBe("012...def");
  });
});

describe("getTypeLabel", () => {
  it("maps every ActivityItemType to a stable label", () => {
    expect(getTypeLabel(item({ type: "send" }))).toBe("Sent");
    expect(getTypeLabel(item({ type: "receive" }))).toBe("Received");
    expect(getTypeLabel(item({ type: "swap" }))).toBe("Swap");
    expect(getTypeLabel(item({ type: "channel_open" }))).toBe("Channel Open");
    expect(getTypeLabel(item({ type: "channel_close" }))).toBe("Channel Close");
    expect(getTypeLabel(item({ type: "ark_vtxo" }))).toBe("Arkade VTXO");
    expect(getTypeLabel(item({ type: "ark_boarding" }))).toBe("Arkade Boarding UTXO");
    expect(getTypeLabel(item({ type: "nostr_zap" }))).toBe("Nostr Zap");
  });

  it("distinguishes Issuance from Inflation by item.kind", () => {
    expect(getTypeLabel(item({ type: "issuance" }))).toBe("Issuance");
    expect(getTypeLabel(item({ type: "issuance", kind: "Inflation" }))).toBe("Inflation");
    expect(getTypeLabel(item({ type: "issuance", kind: "Other" }))).toBe("Issuance");
    expect(getTypeLabel(item({ type: "nostr_zap", kind: "Nostr Zap Failed" }))).toBe(
      "Nostr Zap Failed",
    );
  });

  it("falls back to 'Transaction' for unknown types", () => {
    expect(getTypeLabel(item({ type: "totally_made_up" as ActivityItemType }))).toBe("Transaction");
  });
});

describe("getTypeColor", () => {
  it("returns the expected token bundle per type", () => {
    expect(getTypeColor("send")).toEqual({
      icon: "text-tx-sent",
      bg: "bg-tx-sent/10",
      amount: "text-tx-sent",
    });
    expect(getTypeColor("receive")).toEqual({
      icon: "text-tx-receive",
      bg: "bg-tx-receive/10",
      amount: "text-tx-receive",
    });
    expect(getTypeColor("swap")).toEqual({
      icon: "text-tx-swap",
      bg: "bg-tx-swap/10",
      amount: "text-tx-swap",
    });
  });

  it("collapses issuance + channel_open onto the arkade palette", () => {
    expect(getTypeColor("issuance").icon).toBe("text-network-arkade");
    expect(getTypeColor("channel_open").icon).toBe("text-network-arkade");
  });

  it("uses the bitcoin palette for channel_close", () => {
    expect(getTypeColor("channel_close").icon).toBe("text-network-bitcoin");
  });

  it("uses the warning palette for ark_boarding (boarding UTXOs need attention)", () => {
    expect(getTypeColor("ark_boarding").icon).toBe("text-warning");
    expect(getTypeColor("nostr_zap").icon).toBe("text-tx-sent");
  });

  it("falls through to a neutral white/60 palette for unknown types", () => {
    expect(getTypeColor("unknown" as ActivityItemType).icon).toBe("text-white/60");
  });
});

describe("mapStatusToBadge", () => {
  it("maps the three real statuses to badge variants", () => {
    expect(mapStatusToBadge("confirmed")).toBe("completed");
    expect(mapStatusToBadge("pending")).toBe("pending");
    expect(mapStatusToBadge("failed")).toBe("failed");
  });

  it("defaults to 'pending' for unrecognized statuses", () => {
    expect(mapStatusToBadge("frozen")).toBe("pending");
    expect(mapStatusToBadge("")).toBe("pending");
  });
});

describe("getAmountPrefix", () => {
  it("uses '-' for send, '+' for receive/issuance", () => {
    expect(getAmountPrefix("send")).toBe("-");
    expect(getAmountPrefix("receive")).toBe("+");
    expect(getAmountPrefix("issuance")).toBe("+");
  });

  it("returns empty for arkade vtxo/boarding (sign is context-dependent)", () => {
    expect(getAmountPrefix("ark_vtxo")).toBe("");
    expect(getAmountPrefix("ark_boarding")).toBe("");
    expect(getAmountPrefix("nostr_zap")).toBe("-");
  });

  it("returns empty for swap and channel ops", () => {
    expect(getAmountPrefix("swap")).toBe("");
    expect(getAmountPrefix("channel_open")).toBe("");
    expect(getAmountPrefix("channel_close")).toBe("");
  });
});

describe("matchesActivityNetwork", () => {
  it("'rgb' keeps RGB on-chain and RGB Lightning, nothing else", () => {
    expect(matchesActivityNetwork("RGB-L1", "rgb")).toBe(true);
    expect(matchesActivityNetwork("RGB-LN", "rgb")).toBe(true);
    expect(matchesActivityNetwork("L1", "rgb")).toBe(false);
    expect(matchesActivityNetwork("LN", "rgb")).toBe(false);
  });

  it("matches everything when filter is 'all'", () => {
    expect(matchesActivityNetwork("L1", "all")).toBe(true);
    expect(matchesActivityNetwork("Arkade", "all")).toBe(true);
  });

  it("'onchain' matches L1 and RGB-L1", () => {
    expect(matchesActivityNetwork("L1", "onchain")).toBe(true);
    expect(matchesActivityNetwork("RGB-L1", "onchain")).toBe(true);
    expect(matchesActivityNetwork("LN", "onchain")).toBe(false);
    expect(matchesActivityNetwork("Spark", "onchain")).toBe(false);
  });

  it("'lightning' matches LN and RGB-LN", () => {
    expect(matchesActivityNetwork("LN", "lightning")).toBe(true);
    expect(matchesActivityNetwork("RGB-LN", "lightning")).toBe(true);
    expect(matchesActivityNetwork("L1", "lightning")).toBe(false);
    expect(matchesActivityNetwork("Spark", "lightning")).toBe(false);
  });

  it("'spark' matches only Spark", () => {
    expect(matchesActivityNetwork("Spark", "spark")).toBe(true);
    expect(matchesActivityNetwork("LN", "spark")).toBe(false);
    expect(matchesActivityNetwork("Arkade", "spark")).toBe(false);
  });

  it("'arkade' matches only Arkade", () => {
    expect(matchesActivityNetwork("Arkade", "arkade")).toBe(true);
    expect(matchesActivityNetwork("Spark", "arkade")).toBe(false);
    expect(matchesActivityNetwork("L1", "arkade")).toBe(false);
  });
});

describe("matchesActivityTab", () => {
  it("matches everything for 'all'", () => {
    expect(matchesActivityTab("send", "all")).toBe(true);
    expect(matchesActivityTab("nostr_zap", "all")).toBe(true);
  });

  it("'received' matches receive and issuance", () => {
    expect(matchesActivityTab("receive", "received")).toBe(true);
    expect(matchesActivityTab("issuance", "received")).toBe(true);
    expect(matchesActivityTab("send", "received")).toBe(false);
  });

  it("'sent' matches send and nostr_zap (zaps are outgoing payments)", () => {
    expect(matchesActivityTab("send", "sent")).toBe(true);
    expect(matchesActivityTab("nostr_zap", "sent")).toBe(true);
    expect(matchesActivityTab("receive", "sent")).toBe(false);
  });

  it("'swaps' matches only swap", () => {
    expect(matchesActivityTab("swap", "swaps")).toBe(true);
    expect(matchesActivityTab("send", "swaps")).toBe(false);
  });
});

describe("matchesActivitySearch", () => {
  it("finds a BTC-to-USDB swap by its output ticker", () => {
    const swap = item({
      type: "swap",
      assetTicker: "sats",
      assetName: "Bitcoin",
      from: "BTC",
      to: "USDB",
      txid: "flashnet-swap-record",
    });

    expect(matchesActivitySearch(swap, "USDB")).toBe(true);
  });

  it("finds a token-to-BTC swap by its output ticker", () => {
    const swap = item({
      type: "swap",
      assetTicker: "TOK",
      assetName: "Example Token",
      from: "TOK",
      to: "BTC",
      txid: "rln-swap-record",
    });

    expect(matchesActivitySearch(swap, "BTC")).toBe(true);
  });

  it("keeps an exact payment hash discoverable", () => {
    const swap = item({
      type: "swap",
      assetTicker: "TOK",
      txid: "different-transaction-id",
      paymentHash: "exact-payment-hash",
    });

    expect(matchesActivitySearch(swap, "exact-payment-hash")).toBe(true);
  });

  it("finds activity by asset name", () => {
    const swap = item({
      type: "swap",
      assetTicker: "TOK",
      assetName: "Example Token",
      txid: "asset-name-record",
    });

    expect(matchesActivitySearch(swap, "Example Token")).toBe(true);
  });
});
