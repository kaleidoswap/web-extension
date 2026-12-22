import { useCallback, useEffect, useMemo, useState } from "react";
import { useWalletStore } from "@/store/wallet-store";
import {
  btcToSats,
  fiatToSats,
  formatFiatBalance,
  sanitizeBtcInput,
  sanitizeFiatInput,
  satsToBtcInput,
  satsToFiatInput,
} from "@/lib/assets/fiat-amount";
import { btcRateFor, FIAT_CURRENCIES, fiatSymbol } from "@/lib/assets/fiat-currencies";

/** The unit an amount field is being typed in: sats, BTC, or a fiat currency code. */
export const SATS_UNIT = "sats";
export const BTC_UNIT = "BTC";

export interface AmountUnitOption {
  id: string;
  label: string;
  symbol: string;
}

interface UseAmountEntryUnitOptions {
  /** Canonical amount string, in sats. */
  amount: string;
  setAmount: (value: string) => void;
  /** Whether this is a BTC amount the user is typing: the unit selector shows. */
  enabled: boolean;
  /**
   * Whether fiat units are offered: only when the coins have a real value
   * (mainnet). Test coins still switch between sats and BTC.
   */
  fiat?: boolean;
}

function formatBtc(sats: number): string {
  return (sats / 100_000_000).toLocaleString("en-US", { maximumFractionDigits: 8 });
}

/**
 * Lets a BTC amount field be typed in sats, BTC or fiat while sats stay
 * canonical.
 *
 * Only the text in the box changes unit. Every keystroke is converted straight
 * back into `amount`, so validation, review and execution keep reading the same
 * sat string they read when the user types sats — no second code path, and no
 * way for a stale conversion to reach the wire.
 *
 * The reverse direction matters too: "Max" and a scanned BIP21 amount write
 * `amount` behind the input's back, and the 5-minute price poll moves the rate
 * under a draft typed at the old one. Either way the text is re-derived from
 * the sats, never the other way round.
 */
export function useAmountEntryUnit({
  amount,
  setAmount,
  enabled,
  fiat = true,
}: UseAmountEntryUnitOptions) {
  const btcPrices = useWalletStore((s) => s.btcPrices);
  const currentCurrency = useWalletStore((s) => s.currentCurrency);

  const rateFor = useCallback((code: string) => btcRateFor(btcPrices, code), [btcPrices]);

  /** Currencies we actually hold a rate for — the rest would convert to nothing. */
  const currencyOptions = useMemo<AmountUnitOption[]>(
    () =>
      fiat
        ? FIAT_CURRENCIES.filter(({ code }) => rateFor(code) > 0).map(({ code, symbol }) => ({
            id: code,
            label: code,
            symbol,
          }))
        : [],
    [fiat, rateFor],
  );

  const available = enabled;

  // null = sats. Otherwise BTC or the currency the user last picked, which need
  // not be the wallet-wide preference — picking EUR here doesn't repoint the
  // dashboard.
  const [entryUnit, setEntryUnit] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const isBtcEntry = available && entryUnit === BTC_UNIT;
  const isFiat =
    available && fiat && entryUnit !== null && entryUnit !== BTC_UNIT && rateFor(entryUnit) > 0;
  const converted = isBtcEntry || isFiat;
  const rate = isFiat && entryUnit ? rateFor(entryUnit) : 0;
  const satsValue = useMemo(() => parseFloat(amount.replace(/,/g, "")) || 0, [amount]);

  // Fall back to sats when the unit stops being possible (asset switched, the
  // price feed dropped out, a test network), so the box never shows dollars
  // for sats.
  useEffect(() => {
    if (entryUnit !== null && !converted) setEntryUnit(null);
  }, [entryUnit, converted]);

  // Keep the typed text honest about the sats that will actually move.
  //
  // Re-derive whenever the box no longer converts to `amount`. That covers an
  // `amount` written behind the input's back (Max, a scanned BIP21 amount), a
  // price refresh under a draft typed at the old rate, and a switch of unit.
  // The sats stay put — they are the figure the user is about to review — and
  // the text moves to match them. Typing is untouched: a draft the user just
  // entered already converts to `amount`, so the caret never jumps.
  useEffect(() => {
    if (isBtcEntry) {
      if (btcToSats(draft) === satsValue) return;
      setDraft(satsToBtcInput(satsValue));
    } else if (isFiat) {
      if (fiatToSats(draft, rate) === satsValue) return;
      setDraft(satsToFiatInput(satsValue, rate));
    }
  }, [isBtcEntry, isFiat, draft, satsValue, rate]);

  const handleDraftChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const text = isBtcEntry
        ? sanitizeBtcInput(event.target.value)
        : sanitizeFiatInput(event.target.value);
      setDraft(text);
      const sats = isBtcEntry ? btcToSats(text) : fiatToSats(text, rate);
      setAmount(sats > 0 ? String(sats) : "");
    },
    [isBtcEntry, rate, setAmount],
  );

  /** Every unit the field can be typed in: sats, BTC, then each priced currency. */
  const unitOptions = useMemo<AmountUnitOption[]>(
    () => [
      { id: SATS_UNIT, label: SATS_UNIT, symbol: "sats" },
      { id: BTC_UNIT, label: BTC_UNIT, symbol: "₿" },
      ...currencyOptions,
    ],
    [currencyOptions],
  );

  /** The unit currently selected: `SATS_UNIT`, `BTC_UNIT` or a currency code. */
  const selectedUnit = converted && entryUnit ? entryUnit : SATS_UNIT;

  // The currency the one-tap fiat segment switches to: the last one picked
  // here, else the wallet-wide preference, else whichever currency has a rate.
  const [lastFiatUnit, setLastFiatUnit] = useState<string | null>(null);
  const fiatUnit = fiat
    ? ([isFiat ? entryUnit : null, lastFiatUnit, currentCurrency].find(
        (code): code is string => code !== null && rateFor(code) > 0,
      ) ??
      currencyOptions[0]?.id ??
      null)
    : null;

  /** Switch the unit the user types in, carrying the current amount across. */
  const selectUnit = useCallback(
    (unit: string) => {
      if (unit === SATS_UNIT) {
        // Nothing to carry: `amount` has been the sat value all along.
        setEntryUnit(null);
        return;
      }
      if (unit === BTC_UNIT) {
        setEntryUnit(BTC_UNIT);
        setDraft(satsToBtcInput(satsValue));
        return;
      }
      const nextRate = rateFor(unit);
      if (!fiat || nextRate <= 0) return;
      setEntryUnit(unit);
      setLastFiatUnit(unit);
      setDraft(satsToFiatInput(satsValue, nextRate));
    },
    [fiat, rateFor, satsValue],
  );

  /**
   * The converted counterpart of whatever the user is typing, for the hint line
   * beside the field. Empty until there is something to convert.
   *
   * - Typing in fiat → show BTC equivalent (`≈ 0.000125 BTC`).
   * - Typing in BTC or sats → show fiat equivalent (`≈ $10.00`) when a rate is
   *   available, otherwise fall back to sats/BTC.
   */
  const conversionHint = useMemo(() => {
    if (!available || satsValue <= 0) return "";
    if (isFiat) return `≈ ${formatBtc(satsValue)} BTC`;
    const preferredRate = fiat ? rateFor(currentCurrency) : 0;
    if (preferredRate > 0) {
      return `≈ ${fiatSymbol(currentCurrency)}${formatFiatBalance(satsValue, preferredRate)}`;
    }
    return isBtcEntry
      ? `≈ ${satsValue.toLocaleString("en-US")} sats`
      : `≈ ${formatBtc(satsValue)} BTC`;
  }, [available, isFiat, isBtcEntry, satsValue, fiat, rateFor, currentCurrency]);

  /** Flip in one tap between the active unit and the counterpart shown in `conversionHint`. */
  const toggleCounterpart = useCallback(() => {
    if (isFiat) {
      selectUnit(BTC_UNIT);
      return;
    }
    if (fiatUnit) {
      selectUnit(fiatUnit);
      return;
    }
    selectUnit(isBtcEntry ? SATS_UNIT : BTC_UNIT);
  }, [isFiat, isBtcEntry, fiatUnit, selectUnit]);

  return {
    /** Render the unit selector? */
    available,
    unitOptions,
    selectedUnit,
    /** Currency the fiat segment offers; null when fiat is off or no rate is known. */
    fiatUnit,
    selectUnit,
    toggleCounterpart,
    /** The field shows `draft` (BTC or fiat) instead of the sat amount. */
    converted,
    isFiat,
    draft,
    handleDraftChange,
    conversionHint,
    /** Balance in the entry unit, for the field's "Available" row. */
    formatBalanceForEntryUnit: useCallback(
      (sats: number) => (isBtcEntry ? formatBtc(sats) : formatFiatBalance(sats, rate)),
      [isBtcEntry, rate],
    ),
  };
}
