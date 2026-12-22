import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { getDefaultRgbL1Indexer } from "@/lib/config";
import { sanitizeStoredProtocolConfigs } from "@/lib/wallet/networks";
import { rgbConfirmationCount } from "@/lib/transfers/rgb-receive-progress";

/** The state of an RGB-L1 transaction on the account's current network. */
export async function readRgbTxConfirmations(txid: string): Promise<RgbTxState> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
  const network = sanitizeStoredProtocolConfigs(stored[STORAGE_KEYS.PROTOCOLS]).rgbL1.network;
  return readRgbTxState(network, txid);
}

/** One selected receive only. Unknown/unreachable is null, never a fabricated count.
 * Called inside the RGB lifecycle queue, using this account's own indexer. */
export async function readRgbReceiveConfirmations(
  network: string,
  txid: string,
): Promise<number | null> {
  return (await readRgbTxState(network, txid)).confirmations;
}

/** What the indexer says of a transaction: a count, "unknown" (null), or `notFound` (HTTP 404). */
export interface RgbTxState {
  confirmations: number | null;
  /** The indexer answered and has never seen the transaction: it isn't broadcast, or was dropped. */
  notFound: boolean;
}

export async function readRgbTxState(network: string, txid: string): Promise<RgbTxState> {
  const unknown: RgbTxState = { confirmations: null, notFound: false };
  if (!/^[a-f\d]{64}$/i.test(txid)) return unknown;
  const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
  const config = sanitizeStoredProtocolConfigs(stored[STORAGE_KEYS.PROTOCOLS]).rgbL1;
  if (config.network !== network) return unknown;
  const custom = typeof config.indexerUrl === "string" ? config.indexerUrl.trim() : "";
  const base = (custom || getDefaultRgbL1Indexer(config.network)).replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(base)) return unknown;
  try {
    const signal = AbortSignal.timeout(2500);
    const [status, tip] = await Promise.all([
      fetch(`${base}/tx/${txid}/status`, { signal, cache: "no-store" }),
      fetch(`${base}/blocks/tip/height`, { signal, cache: "no-store" }),
    ]);
    if (status.status === 404) return { confirmations: null, notFound: true };
    if (!status.ok) return unknown;
    const height = tip.ok ? (await tip.text()).trim() : "";
    return {
      confirmations: rgbConfirmationCount(
        await status.json(),
        /^\d+$/.test(height) ? Number(height) : null,
      ),
      notFound: false,
    };
  } catch {
    return unknown;
  }
}
