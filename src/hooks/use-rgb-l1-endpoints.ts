import { useNodeQuery } from "@/hooks/use-node-query";
import { getDefaultRgbL1Indexer, resolveRgbL1TransportEndpoints } from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { WalletAccountNetwork } from "@/lib/wallet/networks";

/** The indexer and proxies the node-less RGB wallet uses on `network`. */
export function useRgbL1Endpoints(network: WalletAccountNetwork) {
  return useNodeQuery(async () => {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const config = stored[STORAGE_KEYS.PROTOCOLS]?.rgbL1;
    return {
      indexer:
        typeof config?.indexerUrl === "string" && config.indexerUrl
          ? config.indexerUrl
          : getDefaultRgbL1Indexer(network),
      proxies: resolveRgbL1TransportEndpoints(config?.transportEndpoints, network),
    };
  });
}

/** An endpoint's host alone: credentials, path and query never reach the screen. */
export function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host || "Custom";
  } catch {
    return "Custom";
  }
}
