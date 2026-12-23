import { useEffect, useState } from "react";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { isNoColorableUtxosError } from "@/lib/transfers/rgb-errors";
import { log } from "@/lib/log";
import {
  resolveRgbSendShortfall,
  type RgbSendShortfallRemedy,
} from "@/lib/transfers/rgb-send-shortfall";
import { rgbInvoiceRefusalCopy } from "@/lib/transfers/transfer-error-copy";
import { classifyTransferError } from "@/lib/transfers/transfer-errors";

type RgbSendRequest = Parameters<typeof backgroundApi.sendRgbAsset>[0];

export interface RgbSendPreview {
  /** The network fee from a dry run of the transaction; null while it runs or when unavailable. */
  feeSat: number | null;
  /**
   * Why the invoice refuses this transfer, when the dry run says so (rgb-lib
   * asks the recipient proxy before building it): already paid, expired, or
   * not held by any proxy. Null otherwise.
   */
  refusal: string | null;
  /**
   * Actionable fee/slot shortfall discovered during the dry run (e.g. a lower
   * fee rate that passes dry run, a larger UTXO size, deposit BTC, or a real
   * lack of colorable slots).
   */
  shortfall: RgbSendShortfallRemedy | null;
}

const EMPTY_PREVIEW: RgbSendPreview = { feeSat: null, refusal: null, shortfall: null };

function requestWitnessAmountSat(request: RgbSendRequest): number {
  const wd = (request as { witnessData?: { amountSat?: number; amount_sat?: number } }).witnessData;
  return Number(wd?.amountSat ?? wd?.amount_sat ?? 0) || 0;
}

/**
 * Dry run of a send: the fee it will pay, whether the invoice still takes it,
 * and — when rgb-lib reports an allocation/BTC shortfall — a dry-run-verified
 * remedy (lower fee rate, larger UTXO, deposit BTC, or create slot).
 */
export function useRgbSendFeePreview(
  request: RgbSendRequest | null,
  refreshKey = 0,
): RgbSendPreview {
  const [preview, setPreview] = useState<RgbSendPreview>(EMPTY_PREVIEW);
  const key = request ? JSON.stringify(request) : null;

  useEffect(() => {
    setPreview(EMPTY_PREVIEW);
    if (!request) return;
    const controller = new AbortController();
    backgroundApi
      .previewRgbOperation({ kind: "send_asset", params: request }, { signal: controller.signal })
      .then((summary) => {
        if (!controller.signal.aborted) {
          setPreview({ feeSat: summary.feeSat, refusal: null, shortfall: null });
        }
      })
      .catch(async (err: unknown) => {
        if (controller.signal.aborted) return;
        const refusal = rgbInvoiceRefusalCopy(err);
        if (refusal) {
          setPreview({ feeSat: null, refusal, shortfall: null });
          return;
        }
        const classification = classifyTransferError(err);
        const isShortfallError =
          isNoColorableUtxosError(err) || classification.category === "insufficient-balance";
        if (!isShortfallError) {
          setPreview(EMPTY_PREVIEW);
          return;
        }
        try {
          const [{ unspents }, balance] = await Promise.all([
            backgroundApi.listRgbUnspents(),
            backgroundApi.getRgbDetailedBalance(),
          ]);
          if (controller.signal.aborted) return;
          const feeRate = Math.max(1, Number(request.feeRate ?? 1));
          const witnessAmountSat = requestWitnessAmountSat(request);
          const remedy = await resolveRgbSendShortfall({
            unspents: unspents ?? [],
            vanillaSpendableSats: Number(balance?.vanilla?.spendable ?? 0),
            assetId: request.assetId,
            requestedAmount: Number(request.amount ?? 0),
            feeRate,
            witnessAmountSat,
            isAborted: () => controller.signal.aborted,
            dryRunAtFeeRate: (candidateRate) =>
              backgroundApi.previewRgbOperation(
                { kind: "send_asset", params: { ...request, feeRate: candidateRate } },
                { signal: controller.signal },
              ),
          });
          if (controller.signal.aborted) return;
          log.warn("[RgbSendPreview] RGB_L1 send dry run shortfall resolved", {
            assetId: request.assetId,
            feeRate,
            colorableSats: remedy.colorableSats,
            estimatedRequiredSats: remedy.estimatedRequiredSats,
            shortfallSats: "shortfallSats" in remedy ? remedy.shortfallSats : 0,
            remedy: remedy.kind,
            suggestedFeeRate:
              remedy.kind === "lower-fee-rate" ? remedy.suggestedFeeRate : undefined,
            recommendedUtxoSize:
              remedy.kind === "create-larger-utxo" ? remedy.recommendedUtxoSize : undefined,
          });
          setPreview({ feeSat: null, refusal: null, shortfall: remedy });
        } catch {
          if (!controller.signal.aborted) setPreview(EMPTY_PREVIEW);
        }
      });
    return () => controller.abort();
    // `key` stands for the request's contents; `refreshKey` forces a re-check after UTXO creation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshKey]);

  return preview;
}
