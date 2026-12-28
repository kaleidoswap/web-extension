import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

/** An acknowledgement saved before the risk notice was split out included it. */
export function storedMainnetRiskAck(betaAckAt: number | null, stored: unknown): number | null {
  if (typeof stored === "number") return stored;
  return stored === undefined ? betaAckAt : null;
}

/** When the user accepted the wallet's mainnet notice, or null if never. */
export async function readMainnetRiskAck(): Promise<number | null> {
  try {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.BETA_ACK_AT,
      STORAGE_KEYS.MAINNET_RISK_ACK_AT,
    ]);
    const betaAckAt = stored[STORAGE_KEYS.BETA_ACK_AT];
    return storedMainnetRiskAck(
      typeof betaAckAt === "number" ? betaAckAt : null,
      stored[STORAGE_KEYS.MAINNET_RISK_ACK_AT],
    );
  } catch {
    return null;
  }
}
