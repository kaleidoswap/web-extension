import { useEffect } from "react";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import { getBtcPriceMulti } from "@/lib/runtime/background-api-protocol";
import { FIAT_CURRENCY_CODES } from "@/lib/assets/fiat-currencies";

const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes (mirrors background alarm)
// With a seeded price the first fetch can wait for the popup to render. With
// none, fiat values are missing until it lands, so it goes out at once.
const INITIAL_DELAY_MS = 1_500;

/**
 * Automatically fetches and updates BTC price in the wallet store.
 *
 * - Fetches on mount: at once without a seeded price, after a short delay with one
 * - Re-fetches whenever `currentCurrency` changes
 * - Polls every 5 minutes in the background
 *
 * Mount once in <App /> — the hook manages its own lifecycle.
 */
export function useBtcPrice() {
  const currentCurrency = useWalletStore((s) => s.currentCurrency);
  const setBtcPrices = useWalletStore((s) => s.setBtcPrices);

  useEffect(() => {
    // All supported currencies share a single request. A previous preference's
    // delayed response must never replace a newer snapshot.
    const currencies = new Set([...FIAT_CURRENCY_CODES, currentCurrency.toUpperCase()]);
    let active = true;
    let fetching = false;
    const fetchPrice = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const prices = await getBtcPriceMulti([...currencies]);
        if (active) setBtcPrices(prices);
      } catch (err) {
        log.warn("[useBtcPrice] Failed to fetch price:", err);
      } finally {
        fetching = false;
      }
    };

    const hasSeedPrice = Object.keys(useWalletStore.getState().btcPrices).length > 0;
    const initialTimer = setTimeout(fetchPrice, hasSeedPrice ? INITIAL_DELAY_MS : 0);
    const pollTimer = setInterval(fetchPrice, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearTimeout(initialTimer);
      clearInterval(pollTimer);
    };
  }, [currentCurrency, setBtcPrices]);

  return null;
}
