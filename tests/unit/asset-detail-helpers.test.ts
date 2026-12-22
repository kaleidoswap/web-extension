import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatDate,
  getActivityFilterLabel,
  getRgbBalanceBreakdown,
  mapStatusToBadge,
  matchesAssetActivityFilter,
  matchesBtcActivityFilter,
} from "@/components/asset-detail/helpers";

describe("mapStatusToBadge", () => {
  it("maps confirmed → completed, failed → failed", () => {
    expect(mapStatusToBadge("confirmed")).toBe("completed");
    expect(mapStatusToBadge("failed")).toBe("failed");
  });

  // Activity's mapStatusToBadge has an explicit "pending" case; AssetDetail's
  // collapses both "pending" and unknown statuses onto the same fallback.
  // Locking that in so the two helpers don't accidentally drift to identical
  // behavior and tempt someone to dedupe them without checking semantics.
  it("falls back to 'pending' for pending AND unknown statuses (AssetDetail-specific)", () => {
    expect(mapStatusToBadge("pending")).toBe("pending");
    expect(mapStatusToBadge("anything-else")).toBe("pending");
    expect(mapStatusToBadge("")).toBe("pending");
  });
});

describe("getRgbBalanceBreakdown", () => {
  it("matches desktop RGB wallet balances: spendable on-chain plus future incoming", () => {
    expect(
      getRgbBalanceBreakdown({
        spendable: 100,
        settled: 100,
        future: 200,
        offchain_outbound: 60_971_047,
      }),
    ).toEqual({
      onchain: 100,
      incoming: 100,
      offchain: 60_971_047,
      total: 60_971_247,
    });
  });

  it("does not render negative incoming for pending outgoing balance changes", () => {
    expect(
      getRgbBalanceBreakdown({
        spendable: 200,
        future: 150,
        offchain_outbound: 25,
      }),
    ).toEqual({
      onchain: 200,
      incoming: 0,
      offchain: 25,
      total: 225,
    });
  });

  it("falls back to settled when spendable is unavailable", () => {
    expect(
      getRgbBalanceBreakdown({
        settled: 75,
        future: 90,
      }),
    ).toEqual({
      onchain: 75,
      incoming: 15,
      offchain: 0,
      total: 90,
    });
  });

  it("accepts the unified asset balance aliases used by stored assets", () => {
    expect(
      getRgbBalanceBreakdown({
        available: 100,
        pending: 125,
        locked: 50,
      }),
    ).toEqual({
      onchain: 100,
      incoming: 25,
      offchain: 50,
      total: 175,
    });
  });

  it("moves pending incoming activity out of the confirmed on-chain amount when the balance already folded it in", () => {
    expect(
      getRgbBalanceBreakdown(
        {
          spendable: 336,
          future: 336,
          offchain_outbound: 60_971_047,
        },
        136,
      ),
    ).toEqual({
      onchain: 200,
      incoming: 136,
      offchain: 60_971_047,
      total: 60_971_383,
    });
  });
});

describe("formatDate", () => {
  // Pin `Date.now()` so the relative-time output is deterministic. The
  // formatter reads Date.now() directly, so fake timers replace it cleanly.
  const NOW = Date.UTC(2024, 5, 15, 12, 0, 0); // 2024-06-15 12:00:00 UTC

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the em-dash for undefined / 0 (falsy timestamps)", () => {
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate(0)).toBe("—");
  });

  it("returns 'Just now' for the current minute", () => {
    expect(formatDate(NOW)).toBe("Just now");
    expect(formatDate(NOW - 30_000)).toBe("Just now"); // 30s ago
    expect(formatDate(NOW - 59_999)).toBe("Just now"); // 59.999s ago
  });

  it("returns minutes ago for the first hour", () => {
    expect(formatDate(NOW - 60_000)).toBe("1m ago");
    expect(formatDate(NOW - 45 * 60_000)).toBe("45m ago");
    expect(formatDate(NOW - 59 * 60_000)).toBe("59m ago");
  });

  it("returns hours ago between 1h and 24h", () => {
    expect(formatDate(NOW - 60 * 60_000)).toBe("1h ago");
    expect(formatDate(NOW - 23 * 3_600_000)).toBe("23h ago");
  });

  it("returns days ago between 1d and 7d", () => {
    expect(formatDate(NOW - 24 * 3_600_000)).toBe("1d ago");
    expect(formatDate(NOW - 6 * 86_400_000)).toBe("6d ago");
  });

  it("falls back to a short month/day at 7+ days", () => {
    // 7 days ago from 2024-06-15 is 2024-06-08
    expect(formatDate(NOW - 7 * 86_400_000)).toMatch(/Jun 8/);
    // Older still
    expect(formatDate(Date.UTC(2024, 2, 15))).toMatch(/Mar 15/);
  });
});

describe("matchesBtcActivityFilter", () => {
  it("'all' matches every BTC layer", () => {
    expect(matchesBtcActivityFilter("L1", "all")).toBe(true);
    expect(matchesBtcActivityFilter("LN", "all")).toBe(true);
    expect(matchesBtcActivityFilter("Spark", "all")).toBe(true);
    expect(matchesBtcActivityFilter("Arkade", "all")).toBe(true);
  });

  it("BTC 'onchain' is L1 only (does NOT include RGB-L1 — that's the asset filter)", () => {
    expect(matchesBtcActivityFilter("L1", "onchain")).toBe(true);
    expect(matchesBtcActivityFilter("LN", "onchain")).toBe(false);
    expect(matchesBtcActivityFilter("Spark", "onchain")).toBe(false);
  });

  it("BTC 'lightning' is LN only (not RGB-LN)", () => {
    expect(matchesBtcActivityFilter("LN", "lightning")).toBe(true);
    expect(matchesBtcActivityFilter("L1", "lightning")).toBe(false);
  });

  it("'spark' / 'arkade' match the corresponding layer 1:1", () => {
    expect(matchesBtcActivityFilter("Spark", "spark")).toBe(true);
    expect(matchesBtcActivityFilter("Arkade", "spark")).toBe(false);
    expect(matchesBtcActivityFilter("Arkade", "arkade")).toBe(true);
    expect(matchesBtcActivityFilter("Spark", "arkade")).toBe(false);
  });
});

describe("matchesAssetActivityFilter", () => {
  it("'all' matches every layer in an RGB asset's activity", () => {
    expect(matchesAssetActivityFilter("RGB-L1", "all")).toBe(true);
    expect(matchesAssetActivityFilter("RGB-LN", "all")).toBe(true);
  });

  it("RGB asset 'onchain' is RGB-L1 only", () => {
    expect(matchesAssetActivityFilter("RGB-L1", "onchain")).toBe(true);
    expect(matchesAssetActivityFilter("RGB-LN", "onchain")).toBe(false);
  });

  it("RGB asset 'lightning' is RGB-LN only", () => {
    expect(matchesAssetActivityFilter("RGB-LN", "lightning")).toBe(true);
    expect(matchesAssetActivityFilter("RGB-L1", "lightning")).toBe(false);
  });
});

describe("getActivityFilterLabel", () => {
  it("renders the canonical label for each filter id", () => {
    expect(getActivityFilterLabel("onchain")).toBe("On-chain");
    expect(getActivityFilterLabel("lightning")).toBe("Lightning");
    expect(getActivityFilterLabel("spark")).toBe("Spark");
    expect(getActivityFilterLabel("arkade")).toBe("Arkade");
    expect(getActivityFilterLabel("all")).toBe("All");
  });
});
