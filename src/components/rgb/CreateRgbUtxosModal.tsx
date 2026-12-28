import { isFreeRgbReceiveSlot } from "@/lib/transfers/rgb-receive-preparation";
import { Spinner } from "@/components/shared/spinner";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, cn, Icon, StepperNumberInput } from "kaleido-ui";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { countVanillaInputs, estimateCreateUtxosFeeSats } from "./create-utxos-fee";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";

export const DEFAULT_NUM_UTXOS = 3;
export const DEFAULT_UTXO_SIZE = 3000;
const MIN_UTXO_SIZE = 1000;
const MIN_NUM_UTXOS = 1;
const MAX_NUM_UTXOS = 10;

const SLOT_PRESETS = [
  { num: 1, size: 1000, label: "1 × 1k" },
  { num: 1, size: 3000, label: "1 × 3k" },
  { num: 3, size: 3000, label: "3 × 3k" },
] as const;

interface CreateRgbUtxosModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => Promise<void> | void;
  /** Optional explanatory error from the calling flow. */
  errorMessage?: string;
  /** Flow that needs the UTXOs; picks the explanatory copy. */
  purpose?: "receive" | "send" | "manage";
  /** Optional prefilled UTXO count (e.g. 1 when funding a send fee shortfall). */
  initialNumUtxos?: number;
  /** Optional prefilled UTXO size in sats (e.g. sized to cover a send fee shortfall). */
  initialUtxoSize?: number;
}

export function CreateRgbUtxosModal({
  open,
  onClose,
  onCreated,
  errorMessage,
  purpose = "receive",
  initialNumUtxos,
  initialUtxoSize,
}: CreateRgbUtxosModalProps) {
  const translateError = useTranslateCaughtError();
  const { t } = useTranslation();
  const [numUtxos, setNumUtxos] = useState(DEFAULT_NUM_UTXOS);
  const [utxoSize, setUtxoSize] = useState(DEFAULT_UTXO_SIZE);
  const [feeRate, setFeeRate] = useState(1);
  const [autoAdjusted, setAutoAdjusted] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [vanillaSpendable, setVanillaSpendable] = useState<number | null>(null);
  const [vanillaInputCount, setVanillaInputCount] = useState<number | null>(null);
  const [exactFeeSats, setExactFeeSats] = useState<number | null>(null);
  const [previewShort, setPreviewShort] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const inFlight = useRef(false);
  const [outputsCreated, setOutputsCreated] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSubmitError(null);
    setVanillaSpendable(null);
    setVanillaInputCount(null);

    (async () => {
      try {
        const [feeRes, balance, { unspents }] = await Promise.all([
          backgroundApi.estimateRgbFee(6).catch(() => null),
          backgroundApi.getRgbDetailedBalance(),
          backgroundApi.listRgbUnspents(),
        ]);
        if (cancelled) return;
        const resolvedFeeRate = feeRes?.fee_rate ? Math.max(1, Math.round(feeRes.fee_rate)) : 1;
        setFeeRate(resolvedFeeRate);
        const spendable = balance.vanilla.spendable;
        const inputs = countVanillaInputs(unspents);
        setVanillaSpendable(spendable);
        setVanillaInputCount(inputs);

        const targetNum = initialNumUtxos ?? DEFAULT_NUM_UTXOS;
        const targetSize = initialUtxoSize ?? DEFAULT_UTXO_SIZE;

        // Auto-fit to the largest preset that fits the available balance so
        // smaller balances aren't dead-ended on the 3 × 3000 default.
        const defaultCost =
          targetNum * targetSize + estimateCreateUtxosFeeSats(targetNum, resolvedFeeRate, inputs);
        if (!initialUtxoSize && spendable > 0 && defaultCost > spendable) {
          const fit = [...SLOT_PRESETS]
            .reverse()
            .find(
              (p) =>
                p.num * p.size + estimateCreateUtxosFeeSats(p.num, resolvedFeeRate, inputs) <=
                spendable,
            );
          if (fit) {
            setNumUtxos(fit.num);
            setUtxoSize(fit.size);
            setAutoAdjusted(true);
          } else {
            setAutoAdjusted(false);
          }
        } else {
          setNumUtxos(targetNum);
          setUtxoSize(targetSize);
          setAutoAdjusted(false);
        }
      } catch {
        // Keep creation disabled until a trustworthy balance and input count are available.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, initialNumUtxos, initialUtxoSize]);

  // Exact fee from a dry run of the transaction; the estimate stays as the fallback.
  useEffect(() => {
    if (!open || isCreating) return;
    const controller = new AbortController();
    setExactFeeSats(null);
    setPreviewShort(false);
    const timer = setTimeout(() => {
      backgroundApi
        .previewRgbOperation(
          {
            kind: "create_utxos",
            params: { num: numUtxos, size: utxoSize, feeRate, upTo: false },
          },
          { signal: controller.signal },
        )
        .then((summary) => {
          if (!controller.signal.aborted) setExactFeeSats(summary.feeSat);
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted && /insufficient bitcoin funds/i.test(String(err))) {
            setPreviewShort(true);
          }
        });
    }, 400);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [open, isCreating, numUtxos, utxoSize, feeRate]);

  if (!open) return null;

  const totalSats = numUtxos * utxoSize;
  const estimatedFeeSats =
    exactFeeSats ??
    (vanillaInputCount === null
      ? null
      : estimateCreateUtxosFeeSats(numUtxos, feeRate, vanillaInputCount));
  const totalCostSats = totalSats + (estimatedFeeSats ?? 0);
  const exceedsBalance =
    previewShort || (vanillaSpendable !== null && totalCostSats > vanillaSpendable);
  const utilizationPct =
    vanillaSpendable && vanillaSpendable > 0
      ? Math.min(100, (totalCostSats / vanillaSpendable) * 100)
      : 0;

  const handleCreate = async () => {
    if (inFlight.current) return;
    if (
      !outputsCreated &&
      (vanillaInputCount === null || vanillaSpendable === null || exceedsBalance)
    )
      return;
    inFlight.current = true;
    setIsCreating(true);
    setSubmitError(null);
    try {
      // Recheck before spending: another receive flow may have prepared a slot.
      const alreadyReady =
        purpose === "receive" &&
        (await backgroundApi.listRgbUnspents()).unspents.some(isFreeRgbReceiveSlot);
      if (!outputsCreated && !alreadyReady) {
        await backgroundApi.createRgbUtxos({
          num: numUtxos,
          size: utxoSize,
          feeRate,
          upTo: false,
        });
        setOutputsCreated(true);
      }
      await onCreated();
      setOutputsCreated(false);
      onClose();
    } catch (err) {
      setSubmitError(
        translateError(err, purpose === "send" ? t("rgbPrepare.failed") : "Failed to create UTXOs"),
      );
    } finally {
      inFlight.current = false;
      setIsCreating(false);
    }
  };

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget && !isCreating) onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm"
      onClick={handleBackdropClick}
    >
      <div className="w-full max-h-[90vh] overflow-y-auto bg-background rounded-t-2xl px-4 pt-5 pb-6 space-y-3 animate-in slide-in-from-bottom-4 duration-200">
        {/* Handle */}
        <div className="flex justify-center -mt-1">
          <div className="w-10 h-1 rounded-full bg-white/15" />
        </div>

        {/* Title */}
        <p className="text-sm font-bold text-white">
          {purpose === "receive"
            ? "Prepare and generate invoice"
            : purpose === "manage"
              ? t("rgbUx.manageModalTitle")
              : t("rgbPrepare.title")}
        </p>

        {/* Caller-supplied error */}
        {errorMessage && (
          <div className="rounded-xl bg-danger/10 px-3 py-2">
            <p className="text-xxs text-danger">{errorMessage}</p>
          </div>
        )}

        {/* Info banner */}
        {purpose === "send" ? (
          <p className="px-1 text-xxs leading-snug text-white/85">{t("rgbPrepare.modalHint")}</p>
        ) : purpose === "manage" ? (
          <p className="px-1 text-xxs leading-snug text-white/85">{t("rgbUx.manageModalHint")}</p>
        ) : (
          <p className="px-1 text-xxs leading-snug text-white/85">
            Receiving RGB assets on-chain requires colorable UTXOs. This sends an on-chain
            transaction to your own wallet.
          </p>
        )}

        {/* Quick presets */}
        {(purpose !== "send" || showAdvanced) && (
          <div className="grid grid-cols-3 gap-1.5" data-testid="rgb-utxo-presets">
            {SLOT_PRESETS.map((preset) => {
              const active = numUtxos === preset.num && utxoSize === preset.size;
              const presetFee =
                vanillaInputCount === null
                  ? 0
                  : estimateCreateUtxosFeeSats(preset.num, feeRate, vanillaInputCount);
              const tooExpensive =
                vanillaSpendable !== null &&
                preset.num * preset.size + presetFee > vanillaSpendable;
              return (
                <button
                  key={preset.label}
                  type="button"
                  disabled={isCreating}
                  onClick={() => {
                    setNumUtxos(preset.num);
                    setUtxoSize(preset.size);
                    setAutoAdjusted(false);
                  }}
                  className={cn(
                    "rounded-xl border px-2 py-2 text-center font-mono text-xs font-bold transition-colors",
                    active
                      ? "border-primary/60 bg-primary/15 text-primary"
                      : "border-white/10 bg-white/5 text-white/80 hover:bg-white/10",
                    tooExpensive && !active && "opacity-45",
                  )}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        )}

        {autoAdjusted && !exceedsBalance && purpose !== "send" && (
          <p
            data-testid="rgb-utxo-auto-adjusted"
            className="rounded-xl bg-primary/10 px-3 py-2 text-xxs font-medium text-primary"
          >
            Adjusted to {numUtxos} × {utxoSize.toLocaleString()} sats to fit your available balance.
          </p>
        )}

        {/* Advanced toggle */}
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-white/5 hover:bg-white/8 transition-colors"
        >
          <div className="flex items-center gap-1.5">
            <Icon name="tune" className="text-icon-sm text-primary" />
            <span className="text-xs font-bold text-white">Advanced settings</span>
          </div>
          <Icon
            name={showAdvanced ? "expand_less" : "expand_more"}
            className="text-icon-md text-white/45"
          />
        </button>

        {showAdvanced && (
          <div className="space-y-3 rounded-xl bg-white/5 px-3 py-3">
            {/* Num UTXOs */}
            <div className="space-y-1.5">
              <label className="text-xxs font-bold uppercase tracking-widest text-white/40">
                Number of UTXOs
              </label>
              <StepperNumberInput
                value={numUtxos}
                onChange={setNumUtxos}
                min={MIN_NUM_UTXOS}
                max={MAX_NUM_UTXOS}
                disabled={isCreating}
                ariaLabel="Number of UTXOs"
              />
            </div>

            {/* UTXO size */}
            <div className="space-y-1.5">
              <label className="text-xxs font-bold uppercase tracking-widest text-white/40">
                Size per UTXO (sats)
              </label>
              <StepperNumberInput
                value={utxoSize}
                onChange={setUtxoSize}
                min={MIN_UTXO_SIZE}
                step={1000}
                disabled={isCreating}
                inputClassName="font-mono"
                ariaLabel="Size per UTXO"
              />
              <p className="text-xxs text-white/40">
                Minimum {MIN_UTXO_SIZE.toLocaleString()} sats per UTXO.
              </p>
            </div>

            {/* Fee rate */}
            <div className="space-y-1.5">
              <label className="text-xxs font-bold uppercase tracking-widest text-white/40">
                Fee rate (sat/vB)
              </label>
              <StepperNumberInput
                value={feeRate}
                onChange={setFeeRate}
                min={1}
                disabled={isCreating}
                inputClassName="font-mono"
                ariaLabel="Fee rate"
              />
            </div>
          </div>
        )}

        {/* Summary */}
        <div className="rounded-xl bg-white/6 px-3 py-2.5 space-y-1.5">
          <div className="flex justify-between items-center text-xs">
            <span className="text-white/45">
              {purpose === "send" ? t("rgbPrepare.setAside") : "Sats in slots (stay yours)"}
            </span>
            <span className="font-bold text-white font-mono">
              {totalSats.toLocaleString()} sats
            </span>
          </div>
          <div className="flex justify-between items-center text-xs">
            <span className="text-white/45">
              {exactFeeSats === null ? "Estimated fee" : "Network fee"}
            </span>
            <span className="font-mono text-white/80">
              {estimatedFeeSats === null
                ? "—"
                : `${exactFeeSats === null ? "~" : ""}${estimatedFeeSats.toLocaleString()}`}{" "}
              sats · {feeRate.toFixed(0)} sat/vB
            </span>
          </div>
          <div className="flex justify-between items-center text-xs">
            <span className="text-white/45">
              {purpose === "send" ? t("rgbPrepare.available") : "Available (vanilla)"}
            </span>
            <span className="font-mono text-white/80">
              {vanillaSpendable !== null ? `${vanillaSpendable.toLocaleString()} sats` : "—"}
            </span>
          </div>
          {vanillaSpendable !== null && (
            <div className="h-1 rounded-full bg-white/8 overflow-hidden">
              <div
                className={cn(
                  "h-full transition-all duration-300",
                  exceedsBalance ? "bg-danger" : "bg-primary",
                )}
                style={{ width: `${utilizationPct}%` }}
              />
            </div>
          )}
          {exceedsBalance && (
            <p className="text-xxs text-danger font-medium">Exceeds available balance.</p>
          )}
        </div>

        {/* Submit error */}
        {submitError && (
          <div className="rounded-xl bg-danger/10 px-3 py-2">
            <p className="text-xxs text-danger">{submitError}</p>
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-col gap-2 pt-1">
          <Button
            variant="cta"
            size="cta"
            className="w-full"
            onClick={handleCreate}
            disabled={
              isCreating ||
              (!outputsCreated &&
                (exceedsBalance || vanillaInputCount === null || vanillaSpendable === null))
            }
          >
            {isCreating ? (
              <span className="flex items-center justify-center gap-2">
                <Spinner size="sm" tone="current" />
                {outputsCreated && purpose === "receive"
                  ? "Preparing your blinded invoice…"
                  : "Creating…"}
              </span>
            ) : (
              <span className="flex items-center justify-center gap-2">
                <Icon name="add_circle" className="text-icon-md" />
                {outputsCreated
                  ? "Retry"
                  : purpose === "receive"
                    ? "Confirm and generate invoice"
                    : purpose === "send"
                      ? t("rgbPrepare.action")
                      : "Create"}
              </span>
            )}
          </Button>
          <Button
            variant="h2"
            size="cta"
            onClick={onClose}
            disabled={isCreating}
            className="w-full"
          >
            <Icon name="close" className="text-icon-md" />
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
