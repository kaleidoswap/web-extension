import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPrices, getPrice, invalidateCache } from "@/lib/assets/price-service";

/**
 * Regression: the BTC price cache must not serve a request for a currency it
 * doesn't hold. CoinGecko (the primary source) returns only the currencies you
 * ask for, so a cache seeded with USD-only was satisfying later EUR/GBP
 * requests — use-btc-price then saw the currency missing and fell back to the
 * USD price, so every non-USD currency rendered the USD amount.
 */

const RATES: Record<string, number> = { usd: 65000, eur: 60000, gbp: 52000 };

/** CoinGecko-shaped mock: returns only the `vs_currencies` actually requested. */
function installCoinGeckoMock() {
  const fetchMock = vi.fn(async (url: string | URL) => {
    const vs = (new URL(String(url)).searchParams.get("vs_currencies") ?? "")
      .split(",")
      .filter(Boolean);
    const bitcoin: Record<string, number> = {};
    for (const c of vs) if (RATES[c] != null) bitcoin[c] = RATES[c];
    return { ok: true, status: 200, json: async () => ({ bitcoin }) } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("price-service fetchPrices cache", () => {
  beforeEach(() => {
    invalidateCache();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does not serve a USD-only cache for a later EUR request (the fiat bug)", async () => {
    const fetchMock = installCoinGeckoMock();

    const usd = await fetchPrices(["USD"]);
    expect(usd.USD).toBe(65000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // USD-only cache must NOT satisfy this — it must fetch again and return EUR.
    const withEur = await fetchPrices(["USD", "EUR"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(withEur.EUR).toBe(60000);
    expect(withEur.EUR).not.toBe(withEur.USD);
  });

  it("serves from cache once every requested currency is present", async () => {
    const fetchMock = installCoinGeckoMock();

    await fetchPrices(["USD", "EUR"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const again = await fetchPrices(["EUR"]);
    expect(fetchMock).toHaveBeenCalledTimes(1); // cache hit, no new fetch
    expect(again.EUR).toBe(60000);
  });

  it("merges newly fetched currencies into the existing fresh cache", async () => {
    const fetchMock = installCoinGeckoMock();

    await fetchPrices(["USD", "EUR"]);
    const merged = await fetchPrices(["GBP"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // GBP fetched, and USD/EUR from the earlier request are retained.
    expect(merged.GBP).toBe(52000);
    expect(merged.EUR).toBe(60000);
    expect(merged.USD).toBe(65000);
  });

  it("getPrice returns the requested currency's rate, not USD", async () => {
    installCoinGeckoMock();
    await fetchPrices(["USD"]); // seed USD-only first
    expect(await getPrice("EUR")).toBe(60000);
  });
});
