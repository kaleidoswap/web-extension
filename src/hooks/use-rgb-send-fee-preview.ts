import { useEffect, useState } from "react";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { rgbInvoiceRefusalCopy } from "@/lib/transfers/transfer-error-copy";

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
}

/**
 * Dry run of a send: the fee it will pay, and whether the invoice still takes
 * it. Other preview failures are ignored, so the caller keeps its estimate.
 */
export function useRgbSendFeePreview(request: RgbSendRequest | null): RgbSendPreview {
  const [preview, setPreview] = useState<RgbSendPreview>({ feeSat: null, refusal: null });
  const key = request ? JSON.stringify(request) : null;

  useEffect(() => {
    setPreview({ feeSat: null, refusal: null });
    if (!request) return;
    const controller = new AbortController();
    backgroundApi
      .previewRgbOperation({ kind: "send_asset", params: request }, { signal: controller.signal })
      .then((summary) => {
        if (!controller.signal.aborted) setPreview({ feeSat: summary.feeSat, refusal: null });
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setPreview({ feeSat: null, refusal: rgbInvoiceRefusalCopy(err) });
        }
      });
    return () => controller.abort();
    // `key` stands for the request's contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return preview;
}
