import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

export interface ConnectionHistory {
  nodeUrl: string;
  timestamp: number;
  alias?: string;
}

/** Upgrade the raw record in place so older plaintext fields leave storage. */
export async function migrateConnectionHistory(): Promise<ConnectionHistory[]> {
  const key = STORAGE_KEYS.RLN_CONNECTION_HISTORY;
  const stored = await chromeStorage.get<{ [key]?: unknown }>(key);
  const entries = stored[key];
  const history: ConnectionHistory[] = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== "object") continue;
    const { nodeUrl, timestamp, alias } = entry;
    if (typeof nodeUrl !== "string" || !Number.isFinite(timestamp)) continue;
    history.push({ nodeUrl, timestamp, ...(typeof alias === "string" ? { alias } : {}) });
  }
  if (entries !== undefined && JSON.stringify(entries) !== JSON.stringify(history)) {
    await chromeStorage.set({ [key]: history });
  }
  return history;
}
