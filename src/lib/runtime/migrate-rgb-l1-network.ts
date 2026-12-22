/**
 * Storage migration: RGB-L1 `signet` used to mean Mutinynet and an unset network
 * meant mainnet. Existing wallets keep their chain.
 */

import { getDefaultRgbL1Indexer, MUTINYNET_ESPLORA } from "@/lib/config";
import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

type StoredProtocols = Record<string, Record<string, unknown> | undefined>;

const NAMED_NETWORKS = new Set(["mainnet", "mutinynet", "testnet", "regtest"]);

export async function migrateRgbL1Network(): Promise<void> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
  const protocols = (stored[STORAGE_KEYS.PROTOCOLS] ?? {}) as StoredProtocols;
  const rgbL1 = protocols.rgbL1 ?? {};
  const raw = typeof rgbL1.network === "string" ? rgbL1.network.trim().toLowerCase() : "";
  if (NAMED_NETWORKS.has(raw)) return;

  const network = raw === "signet" ? "mutinynet" : "mainnet";
  await chrome.storage.local.set({
    [STORAGE_KEYS.PROTOCOLS]: { ...protocols, rgbL1: { ...rgbL1, network } },
  });
  log.info(`[StorageMigration] RGB-L1 network ${raw || "(unset)"} → ${network}`);
}

/**
 * Storage migration: the default RGB-L1 network moved from Mutinynet to the
 * public Signet. A wallet that relied on the default keeps Mutinynet, so its
 * assets and BTC stay where they are; only new installs start on Signet.
 */
export async function pinRgbL1PreviousDefault(): Promise<void> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
  const protocols = (stored[STORAGE_KEYS.PROTOCOLS] ?? {}) as StoredProtocols;
  const rgbL1 = protocols.rgbL1 ?? {};
  if (typeof rgbL1.network === "string" && rgbL1.network.trim()) return;
  await chrome.storage.local.set({
    [STORAGE_KEYS.PROTOCOLS]: { ...protocols, rgbL1: { ...rgbL1, network: "mutinynet" } },
  });
  log.info("[StorageMigration] RGB-L1 network (unset) → mutinynet, the earlier default");
}

/** Move only the former Mutinynet default. Public Signet has its own chain. */
export async function migrateMutinynetIndexer(): Promise<void> {
  const key = STORAGE_KEYS.PROTOCOLS;
  const protocols = (await chrome.storage.local.get(key))[key] as StoredProtocols | undefined;
  const rgbL1 = protocols?.rgbL1;
  if (rgbL1?.network !== "mutinynet" || typeof rgbL1.indexerUrl !== "string") return;
  if (!/^https:\/\/esplora\.signet\.kaleidoswap\.com\/*$/i.test(rgbL1.indexerUrl.trim())) return;
  await chrome.storage.local.set({
    [key]: { ...protocols, rgbL1: { ...rgbL1, indexerUrl: MUTINYNET_ESPLORA } },
  });
}

/**
 * mempool.space was briefly the mainnet default, and it throttles a wallet
 * sync past the indexer timeout. A wallet still on it moves to the default.
 */
export async function migrateMempoolMainnetIndexer(): Promise<void> {
  const key = STORAGE_KEYS.PROTOCOLS;
  const protocols = (await chrome.storage.local.get(key))[key] as StoredProtocols | undefined;
  const rgbL1 = protocols?.rgbL1;
  if (rgbL1?.network !== "mainnet" || typeof rgbL1.indexerUrl !== "string") return;
  if (!/^https:\/\/mempool\.space\/api\/*$/i.test(rgbL1.indexerUrl.trim())) return;
  await chrome.storage.local.set({
    [key]: { ...protocols, rgbL1: { ...rgbL1, indexerUrl: getDefaultRgbL1Indexer("mainnet") } },
  });
}
