import { useEffect } from "react";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import { getBtcPriceMulti } from "@/lib/runtime/background-api-protocol";
import { FIAT_CURRENCY_CODES } from "@/lib/assets/fiat-currencies";

const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes (mirrors background alarm)
const INITIAL_DELAY_MS = 1_500; // Small delay so popup renders first

/**
 * Automatically fetches and updates BTC price in the wallet store.
 *
 * - Fetches immediately on mount (with a small delay)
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

    const initialTimer = setTimeout(fetchPrice, INITIAL_DELAY_MS);
    const pollTimer = setInterval(fetchPrice, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearTimeout(initialTimer);
      clearInterval(pollTimer);
    };
  }, [currentCurrency, setBtcPrices]);

  return null;
}
