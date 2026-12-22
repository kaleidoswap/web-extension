import { useCallback } from "react";
import { useWalletStore } from "@/store/wallet-store";
import {
  formatBitcoin,
  formatFiat,
  cycleUnit,
  unitLabel,
  stripUnitLabel,
  type BitcoinAmount,
  type BitcoinUnit,
} from "@/lib/assets/bitcoin-units";
import { isFiatValuedNetwork } from "@/lib/portfolio/fiat-valuation";
import { btcRateFor } from "@/lib/assets/fiat-currencies";
import type { WalletAccountNetwork } from "@/lib/wallet/networks";

/**
 * Hook that wraps bitcoin-units formatting with user preference from the store.
 *
 * Usage:
 *   const { format, formatFiatValue, unit, label, cycle } = useBitcoinFormat()
 *   <span>{format(1_234_567)}</span>   // "1 234 567 sats"   (default)
 *   <span>{formatFiatValue(1_234_567)}</span>  // "~$123.45"
 */
export function useBitcoinFormat(options: { fiat?: boolean } = {}) {
  const preferredUnit = useWalletStore((s) => s.bitcoinUnit);
  const setBitcoinUnit = useWalletStore((s) => s.setBitcoinUnit);
  const preferredRate = useWalletStore((s) => btcRateFor(s.btcPrices, s.currentCurrency));
  const currentCurrency = useWalletStore((s) => s.currentCurrency);
  // `fiat: false` is for test-network amounts: they have no fiat value, so the
  // fiat unit reads as sats and fiat hints come back empty.
  const fiatAllowed = options.fiat !== false;
  const btcPrice = fiatAllowed ? preferredRate : 0;
  const bitcoinUnit: BitcoinUnit =
    !fiatAllowed && preferredUnit === "fiat" ? "sats" : (preferredUnit as BitcoinUnit);

  /** Format sats in the user's preferred unit. */
  const format = useCallback(
    (sats: BitcoinAmount): string => {
      if (bitcoinUnit === "fiat") {
        return formatFiat(sats, btcPrice, currentCurrency) || formatBitcoin(sats, "sats");
      }
      return formatBitcoin(sats, bitcoinUnit);
    },
    [bitcoinUnit, btcPrice, currentCurrency],
  );

  /** Format sats as fiat value (always fiat, independent of unit preference). */
  const formatFiatValue = useCallback(
    (sats: BitcoinAmount): string => formatFiat(sats, btcPrice, currentCurrency),
    [btcPrice, currentCurrency],
  );

  /** Rotate to next unit in cycle: sats → BTC → ₿-only → USD → sats */
  const cycle = useCallback(() => {
    const next = cycleUnit(bitcoinUnit);
    setBitcoinUnit(!fiatAllowed && next === "fiat" ? cycleUnit(next) : next);
  }, [bitcoinUnit, fiatAllowed, setBitcoinUnit]);

  /**
   * The amount and its unit as separate strings, for layouts that render them
   * as distinct elements (a large balance beside a tap-to-cycle unit chip).
   *
   * Use this instead of stripping the unit off `format()` output: in fiat mode
   * the label is a currency code ("USD") while the string carries a symbol
   * ("$57.43"), so a naive strip leaves both visible. It also reports the
   * EFFECTIVE unit — fiat silently falls back to sats when no BTC price has
   * loaded yet, and the chip must say "sats" then, not "USD".
   */
  const formatParts = useCallback(
    (sats: BitcoinAmount): { amount: string; unit: BitcoinUnit; label: string } => {
      const fiatText = bitcoinUnit === "fiat" ? formatFiat(sats, btcPrice, currentCurrency) : "";
      const effectiveUnit: BitcoinUnit = bitcoinUnit === "fiat" && !fiatText ? "sats" : bitcoinUnit;
      const formatted = fiatText || formatBitcoin(sats, effectiveUnit);

      return {
        amount: stripUnitLabel(formatted, effectiveUnit, currentCurrency),
        unit: effectiveUnit,
        label: unitLabel(effectiveUnit, currentCurrency),
      };
    },
    [bitcoinUnit, btcPrice, currentCurrency],
  );

  return {
    format,
    formatParts,
    formatFiatValue,
    unit: bitcoinUnit,
    label: unitLabel(bitcoinUnit === "fiat" && !btcPrice ? "sats" : bitcoinUnit, currentCurrency),
    cycle,
  };
}

/**
 * `useBitcoinFormat` for a given network: fiat only for mainnet amounts, plain
 * BTC units for test-network ones (see `isFiatValuedNetwork`).
 */
export function useNetworkBitcoinFormat() {
  const mainnet = useBitcoinFormat();
  const test = useBitcoinFormat({ fiat: false });
  return (network: WalletAccountNetwork | null | undefined) =>
    isFiatValuedNetwork(network) ? mainnet : test;
}
