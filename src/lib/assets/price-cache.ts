/**
 * The BTC price snapshot the background keeps in `chrome.storage.session`.
 * The popup reads it at boot so fiat values are there on the first frame
 * instead of appearing after the first fetch.
 */
export const BTC_PRICE_CACHE_KEY = "btcPriceCache";

export interface PriceCache {
  prices: Record<string, number>;
  timestamp: number;
}

/** Old enough that showing it as the current price would mislead. */
const SEED_MAX_AGE_MS = 30 * 60 * 1000;

export async function readSeedPrices(): Promise<Record<string, number> | null> {
  try {
    const stored = (await chrome.storage.session.get(BTC_PRICE_CACHE_KEY))[BTC_PRICE_CACHE_KEY] as
      PriceCache | undefined;
    if (!stored || typeof stored.timestamp !== "number" || !stored.prices) return null;
    if (Date.now() - stored.timestamp > SEED_MAX_AGE_MS) return null;
    return Object.keys(stored.prices).length > 0 ? stored.prices : null;
  } catch {
    return null;
  }
}
