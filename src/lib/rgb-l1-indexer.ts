import { getDefaultRgbL1Indexer, RGB_L1_MAINNET_FALLBACK_INDEXER } from "@/lib/config";
import { log } from "@/lib/log";

const PROBE_TIMEOUT_MS = 5_000;

async function answers(indexerUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${indexerUrl}/block-height/0`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      cache: "no-store",
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * The indexer to connect the RGB wallet through: the configured one, or the
 * mainnet fallback while the mainnet default refuses or doesn't answer. An
 * indexer the user chose is never replaced, so their addresses go nowhere else.
 */
export async function reachableRgbL1Indexer(network: string, indexerUrl: string): Promise<string> {
  const configured = indexerUrl.trim().replace(/\/+$/, "");
  if (network !== "mainnet" || configured !== getDefaultRgbL1Indexer("mainnet").replace(/\/+$/, ""))
    return indexerUrl;
  if (await answers(configured)) return indexerUrl;
  if (!(await answers(RGB_L1_MAINNET_FALLBACK_INDEXER))) return indexerUrl;
  log.warn("[RGB-L1] default mainnet indexer unavailable, using the fallback");
  return RGB_L1_MAINNET_FALLBACK_INDEXER;
}
