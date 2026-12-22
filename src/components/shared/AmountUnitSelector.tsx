/**
 * Unit picker for a BTC amount field: sats, BTC, or any fiat currency the
 * wallet holds a BTC rate for.
 *
 * Shows only the active unit as a compact pill; tapping it opens a sheet with
 * every unit. `AmountConversionHint` shows the live counterpart and, when
 * `onToggle` is provided, flips between sats and the counterpart in one tap.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn, Icon } from "kaleido-ui";
import { BTC_UNIT, SATS_UNIT, type AmountUnitOption } from "@/hooks/use-amount-entry-unit";
import { BottomSheet } from "./BottomSheet";

interface AmountUnitSelectorProps {
  options: AmountUnitOption[];
  selectedUnit: string;
  onSelect: (unit: string) => void;
  className?: string;
}

export function AmountUnitSelector({
  options,
  selectedUnit,
  onSelect,
  className,
}: AmountUnitSelectorProps) {
  const { t } = useTranslation();
  const [chooserOpen, setChooserOpen] = useState(false);
  const btcUnits = options.filter((option) => option.id === SATS_UNIT || option.id === BTC_UNIT);
  const currencies = options.filter((option) => option.id !== SATS_UNIT && option.id !== BTC_UNIT);

  return (
    <>
      <button
        type="button"
        // The runtime localizer swaps this against STATIC_KEYS — keep it a
        // translated key.
        aria-label="Amount entry unit"
        aria-haspopup="dialog"
        aria-expanded={chooserOpen}
        data-testid="amount-unit-selector"
        data-unit={selectedUnit}
        onClick={() => setChooserOpen(true)}
        className={cn(
          "inline-flex h-7 shrink-0 items-center gap-0.5 rounded-lg bg-white/[0.06] pl-2.5 pr-1.5 text-xs font-bold tracking-wide text-white/80 ring-1 ring-white/[0.08] transition-all hover:bg-white/[0.1] hover:text-white active:scale-[0.97]",
          className,
        )}
      >
        <span data-testid="amount-unit-active">{selectedUnit}</span>
        <Icon name="expand_more" className="text-icon-xs text-white/50" />
      </button>

      <BottomSheet
        open={chooserOpen}
        onClose={() => setChooserOpen(false)}
        title="Choose currency"
        testId="amount-unit-sheet"
      >
        <div className="space-y-3">
          {btcUnits.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-1 text-xxs font-bold uppercase tracking-widest text-white/40">
                {t("rgbUx.unitBitcoinGroup")}
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {btcUnits.map(({ id, symbol }) => {
                  const active = selectedUnit === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`amount-unit-option-${id}`}
                      data-active={active}
                      onClick={() => {
                        onSelect(id);
                        setChooserOpen(false);
                      }}
                      className={cn(
                        "flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-bold transition-all active:scale-[0.98]",
                        active
                          ? "bg-primary/15 text-primary ring-1 ring-primary/30"
                          : "bg-white/5 text-white/85 hover:bg-white/10",
                      )}
                    >
                      <span>{id}</span>
                      <span className="flex items-center gap-1.5 text-xs font-semibold text-white/45">
                        {symbol !== id && <span>{symbol}</span>}
                        {active && <Icon name="check" className="text-icon-sm text-primary" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {currencies.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-1 text-xxs font-bold uppercase tracking-widest text-white/40">
                {t("rgbUx.unitFiatGroup")}
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {currencies.map(({ id, symbol }) => {
                  const active = selectedUnit === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`amount-unit-option-${id}`}
                      data-active={active}
                      onClick={() => {
                        onSelect(id);
                        setChooserOpen(false);
                      }}
                      className={cn(
                        "flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-bold transition-all active:scale-[0.98]",
                        active
                          ? "bg-primary/15 text-primary ring-1 ring-primary/30"
                          : "bg-white/5 text-white/85 hover:bg-white/10",
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className={cn(
                            "inline-flex size-6 items-center justify-center rounded-md text-xs font-bold",
                            active ? "bg-primary/20 text-primary" : "bg-white/8 text-white/60",
                          )}
                        >
                          {symbol}
                        </span>
                        <span>{id}</span>
                      </span>
                      {active && <Icon name="check" className="text-icon-sm text-primary" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </BottomSheet>
    </>
  );
}

/**
 * The amount restated in the unit the field is not taking input in.
 * When `onToggle` is provided and `hint` is non-empty, tapping it flips units.
 */
export function AmountConversionHint({
  hint,
  onToggle,
  className,
}: {
  hint: string;
  onToggle?: () => void;
  className?: string;
}) {
  const { t } = useTranslation();

  if (onToggle && hint) {
    return (
      <button
        type="button"
        onClick={onToggle}
        aria-label={t("rgbUx.flipUnitLabel")}
        title={t("rgbUx.flipUnitLabel")}
        className={cn(
          "inline-flex min-w-0 items-center gap-1 rounded-lg px-1.5 py-0.5 text-xxs tabular-nums text-white/65 transition-colors hover:bg-white/8 hover:text-white active:scale-[0.98]",
          className,
        )}
      >
        <Icon name="sync_alt" className="shrink-0 text-icon-xxs text-primary/80" />
        <span className="truncate" data-testid="amount-conversion-hint">
          {hint}
        </span>
      </button>
    );
  }

  return (
    <span
      className={cn("truncate text-xxs tabular-nums text-muted-foreground", className)}
      data-testid="amount-conversion-hint"
    >
      {hint}
    </span>
  );
}
