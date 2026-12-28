import { enqueueRgbLifecycleOperation } from "@/background/rgb-lifecycle-queue";
import { getDefaultRgbL1Indexer } from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";

/** True when the user just accepted the mainnet notice. */
export function isNewMainnetAck(change?: { oldValue?: unknown; newValue?: unknown }): boolean {
  return typeof change?.newValue === "number" && typeof change.oldValue !== "number";
}

/**
 * The engine decides whether USDT may be used on mainnet when it connects, and
 * at first start that is before the user can accept the notice. Reopen an RGB
 * wallet already on mainnet; one that connects later reads the acceptance.
 * Resolves to whether it reopened.
 */
export async function reopenRgbL1AfterMainnetAck(
  protocolManager: ProtocolManager,
  connect: (config: { network: "mainnet"; indexerUrl: string }) => Promise<unknown>,
): Promise<boolean> {
  // One queued step: a network change made meanwhile runs after it and wins.
  // `connect` must not queue again.
  return enqueueRgbLifecycleOperation(async () => {
    const adapter = protocolManager.getAdapter("RGB_L1");
    if (!adapter.isConnected() || (await adapter.getConnectionInfo()).network !== "mainnet")
      return false;
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    const indexerUrl = stored[STORAGE_KEYS.PROTOCOLS]?.rgbL1?.indexerUrl;
    await connect({
      network: "mainnet",
      indexerUrl:
        typeof indexerUrl === "string" && indexerUrl
          ? indexerUrl
          : getDefaultRgbL1Indexer("mainnet"),
    });
    return true;
  });
}
