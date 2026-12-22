/**
 * Storage migration: wallets created before the move to Mutinynet still carry
 * `signet.arkade.sh` (and often a defaulted `mainnet` label next to it). Read
 * literally, that pair connected them to the *mainnet* Arkade server and the
 * mainnet Intents solver. This rewrites the stored server to the current
 * signet default and pins the network label to `signet`, so every reader —
 * auto-connect, settings, the Intents solver resolution — agrees.
 *
 * Idempotent, and a no-op for wallets on mainnet or a custom server.
 */

import {
  ARKADE_SERVER_URLS,
  isLegacyTestArkadeServerUrl,
  isTestNetworkArkadeServerUrl,
} from "@/lib/config";
import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

type StoredProtocols = Record<string, Record<string, unknown> | undefined>;

export async function migrateLegacyArkadeServer(): Promise<void> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.ARKADE_SERVER_URL,
    STORAGE_KEYS.PROTOCOLS,
  ]);
  const topLevelUrl = stored[STORAGE_KEYS.ARKADE_SERVER_URL];
  const protocols = (stored[STORAGE_KEYS.PROTOCOLS] ?? {}) as StoredProtocols;
  const arkade = protocols.arkade;
  const nestedUrl = arkade?.arkServerUrl;

  const legacy = isLegacyTestArkadeServerUrl(topLevelUrl) || isLegacyTestArkadeServerUrl(nestedUrl);
  const onTestServer =
    legacy || isTestNetworkArkadeServerUrl(topLevelUrl) || isTestNetworkArkadeServerUrl(nestedUrl);
  if (!onTestServer) return;

  const patch: Record<string, unknown> = {};
  const signetUrl = ARKADE_SERVER_URLS.signet;
  if (isLegacyTestArkadeServerUrl(topLevelUrl)) patch[STORAGE_KEYS.ARKADE_SERVER_URL] = signetUrl;

  if (arkade) {
    const next = { ...arkade };
    let changed = false;
    if (isLegacyTestArkadeServerUrl(nestedUrl)) {
      next.arkServerUrl = signetUrl;
      changed = true;
    }
    if (next.network !== "signet") {
      next.network = "signet";
      changed = true;
    }
    if (changed) patch[STORAGE_KEYS.PROTOCOLS] = { ...protocols, arkade: next };
  }

  if (Object.keys(patch).length === 0) return;
  await chrome.storage.local.set(patch);
  log.info(
    `[StorageMigration] Arkade wallet pinned to signet${legacy ? ` (server → ${signetUrl})` : ""}`,
  );
}
