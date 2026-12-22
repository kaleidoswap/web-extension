import { getErrorMessage } from "@/lib/error";
import { log } from "@/lib/log";

/**
 * Fail the RGB-L1 transfers rgb-lib considers expired, as part of a refresh.
 *
 * rgb-lib's refresh never fails an expired transfer whose refresh keeps
 * erroring (e.g. a receive whose sender cancelled: the proxy answers
 * "Operation expired", then "Operation not found", forever), so it stayed
 * pending until something called `failTransfers`, which only the send retry
 * path did. Without a batch index, `failTransfers` applies rgb-lib's own expiry
 * rules: an incoming transfer once its invoice expired (or its broadcast
 * deadline passed), an outgoing one once expired on the proxy's clock too, and
 * never a mint by its timestamp.
 *
 * Throttled, since each expired transfer is refreshed again before it is
 * failed. Best-effort: a failure is logged and the refresh goes on.
 */
export const RGB_L1_EXPIRY_SWEEP_INTERVAL_MS = 5 * 60_000;
let lastSweepAt = Number.NEGATIVE_INFINITY;
let inFlight: Promise<boolean> | null = null;

export interface RgbExpirySweepAdapter {
  failRgbTransfers?: (params?: {
    batchTransferIdx?: number | null;
    noAssetOnly?: boolean;
  }) => Promise<{ changed?: boolean } | unknown>;
}

/** Returns whether any transfer was failed. */
export function sweepExpiredRgbL1Transfers(
  adapter: RgbExpirySweepAdapter,
  now = Date.now(),
): Promise<boolean> {
  if (typeof adapter.failRgbTransfers !== "function") return Promise.resolve(false);
  if (inFlight) return inFlight;
  if (now - lastSweepAt < RGB_L1_EXPIRY_SWEEP_INTERVAL_MS) return Promise.resolve(false);
  lastSweepAt = now;
  inFlight = (async () => {
    try {
      const result = await adapter.failRgbTransfers!({ noAssetOnly: false });
      const changed = Boolean((result as { changed?: boolean } | undefined)?.changed);
      if (changed) log.info("[RGB-L1] failed expired transfers");
      return changed;
    } catch (e) {
      log.warn("[RGB-L1] expired-transfer cleanup failed:", getErrorMessage(e));
      return false;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** Test hook. */
export function resetRgbExpirySweepForTests(): void {
  lastSweepAt = Number.NEGATIVE_INFINITY;
  inFlight = null;
}
