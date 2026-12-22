import { log } from "@/lib/log";
/**
 * BTC Price Service — runs in the background service worker.
 *
 * Sources (in order of preference):
 *  1. CoinGecko free API  (multi-currency, reliable, generous rate-limit)
 *  2. Mempool.space API   (USD only, no CORS issues)
 *  3. Blockchain.info     (USD only, last resort)
 *
 * Prices are cached in memory for CACHE_TTL_MS and are also written to
 * chrome.storage.session so that the popup can seed an initial value
 * without waiting for a fresh fetch.
 */

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface PriceCache {
  prices: Record<string, number>; // currency → USD-equivalent price
  timestamp: number;
}

let cache: PriceCache | null = null;

// ---------------------------------------------------------------------------
// Source implementations
// ---------------------------------------------------------------------------

async function fetchCoinGecko(currencies: string[]): Promise<Record<string, number>> {
  const vs = currencies.map((c) => c.toLowerCase()).join(",");
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=${vs}&precision=2`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
  const data: Record<string, Record<string, number>> = await res.json();
  const btc = data?.bitcoin;
  if (!btc) throw new Error("CoinGecko: unexpected response");
  const result: Record<string, number> = {};
  for (const [k, v] of Object.entries(btc)) {
    result[k.toUpperCase()] = v;
  }
  return result;
}

async function fetchMempoolSpace(): Promise<Record<string, number>> {
  const res = await fetch("https://mempool.space/api/v1/prices", {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Mempool.space ${res.status}`);
  // Returns: { time: number, USD: number, EUR: number, GBP: number, CAD: number, CHF: number, AUD: number, JPY: number }
  const data: Record<string, number> = await res.json();
  const result: Record<string, number> = {};
  for (const [k, v] of Object.entries(data)) {
    if (k !== "time") result[k.toUpperCase()] = v;
  }
  return result;
}

async function fetchBlockchainInfo(): Promise<Record<string, number>> {
  const res = await fetch("https://blockchain.info/ticker", { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Blockchain.info ${res.status}`);
  // Returns: { USD: { last: number, ... }, EUR: { last: number, ... }, ... }
  const data: Record<string, { last: number }> = await res.json();
  const result: Record<string, number> = {};
  for (const [k, v] of Object.entries(data)) {
    if (typeof v?.last === "number") result[k.toUpperCase()] = v.last;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Fetch fresh prices for the requested currencies.
 * Falls back through sources; always resolves (returns empty on total failure).
 */
export async function fetchPrices(currencies: string[] = ["USD"]): Promise<Record<string, number>> {
  const wanted = currencies.map((c) => c.toUpperCase());

  // Serve from cache only when it's fresh AND already holds EVERY requested
  // currency. CoinGecko (the primary source) returns only the currencies you
  // ask for, so a cache seeded with USD-only must not satisfy a later EUR/GBP
  // request — otherwise the caller (use-btc-price) sees the currency missing
  // and silently falls back to the USD price, which is why every non-USD
  // currency rendered the USD amount.
  const cacheFresh = cache !== null && Date.now() - cache.timestamp < CACHE_TTL_MS;
  if (cacheFresh && wanted.every((c) => c in cache!.prices)) {
    return cache!.prices;
  }

  let prices: Record<string, number> = {};

  // Try CoinGecko first (supports all currencies)
  try {
    prices = await fetchCoinGecko(currencies);
    log.info("[PriceService] Fetched from CoinGecko:", prices);
  } catch (err) {
    log.warn("[PriceService] CoinGecko failed, trying Mempool.space:", err);

    // Try Mempool.space (multi-currency)
    try {
      prices = await fetchMempoolSpace();
      log.info("[PriceService] Fetched from Mempool.space:", prices);
    } catch (err2) {
      log.warn("[PriceService] Mempool.space failed, trying Blockchain.info:", err2);

      // Last resort: Blockchain.info
      try {
        prices = await fetchBlockchainInfo();
        log.info("[PriceService] Fetched from Blockchain.info:", prices);
      } catch (err3) {
        log.error("[PriceService] All price sources failed:", err3);
      }
    }
  }

  if (Object.keys(prices).length > 0) {
    // Merge into a still-fresh cache so a request for one currency subset
    // doesn't drop currencies fetched by an earlier request (the alarm fetches
    // the full set; the popup fetches USD + the chosen currency). A stale cache
    // is discarded — old prices shouldn't be served.
    const base = cacheFresh ? cache!.prices : {};
    cache = { prices: { ...base, ...prices }, timestamp: Date.now() };
    // Persist to session storage so popup can read immediately
    try {
      await chrome.storage.session.set({ btcPriceCache: cache });
    } catch {
      // session storage may not be available in all contexts
    }
    return cache.prices;
  }

  // Total fetch failure: fall back to whatever (possibly stale) cache we have
  // rather than nothing.
  return cache?.prices ?? prices;
}

/**
 * Get price for a single currency. Returns 0 on failure.
 */
export async function getPrice(currency: string = "USD"): Promise<number> {
  const prices = await fetchPrices([currency]);
  return prices[currency.toUpperCase()] ?? 0;
}

/**
 * Seed the cache from chrome.storage.session on startup.
 * Call this once when the service worker starts.
 */
export async function seedCacheFromStorage(): Promise<void> {
  try {
    const result = await chrome.storage.session.get("btcPriceCache");
    if (result.btcPriceCache) {
      const stored = result.btcPriceCache as PriceCache;
      // Only use if fresher than TTL
      if (Date.now() - stored.timestamp < CACHE_TTL_MS) {
        cache = stored;
        log.info("[PriceService] Seeded cache from storage:", cache.prices);
      }
    }
  } catch {
    // session storage may not be available
  }
}

/**
 * Invalidate the in-memory cache (forces fresh fetch on next call).
 */
export function invalidateCache(): void {
  cache = null;
}
