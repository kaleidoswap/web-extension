import { addRgbBackupCopy, updateRgbBackupHistory } from "@/background/rgb-backup-state";
import { rgbTransfersFrom } from "@/background/rgb-dapp-events";
import {
  deriveRgbCopyKey,
  openRgbCopy,
  readCurrentState,
  saveRgbCopy,
  snapshotOperation,
} from "@/background/rgb-local-copies";
import { log } from "@/lib/log";
import { isUnusedBundledAsset } from "@/protocols/rgb-l1/bundled-contracts";
import { deriveVssSigningKey } from "@/lib/wallet/vss-key";
import {
  readRgbBackupHistory,
  type RgbBackupEntry,
  type RgbStateSummary,
} from "@/lib/wallet/rgb-backup-history";

interface RgbStateReader {
  listAssets?: () => Promise<Array<{ id: string }>>;
  listTransfers?: () => Promise<unknown>;
}

/** Key and network of the connected wallet's copies. */
let context: { key: CryptoKey; network: string } | null = null;

export async function setRgbCopyContext(signingKeyHex: string, network: string): Promise<void> {
  try {
    context = { key: await deriveRgbCopyKey(signingKeyHex), network };
  } catch (error) {
    context = null;
    log.warn("[RGB backup] Local copies are unavailable:", error);
  }
}

export function rgbCopyNetwork(): string | null {
  return context?.network ?? null;
}

export function clearRgbCopyContext(): void {
  context = null;
}

const COPY_FAILED_MESSAGE =
  "The current RGB data could not be copied first, so nothing was changed. Free some disk space and try again.";

/**
 * RGB assets in an adapter asset list; the RGB-L1 adapter lists BTC first. An
 * imported contract with nothing held does not count: a wallet with only that
 * must not replace a cloud backup that may hold assets.
 */
export function countRgbAssets(assets: ReadonlyArray<{ id: string; balance?: unknown }>): number {
  return assets.filter((asset) => asset.id !== "BTC" && !isUnusedBundledAsset(asset)).length;
}

export async function summarizeRgbState(adapter: RgbStateReader): Promise<RgbStateSummary> {
  const assets = await adapter.listAssets?.().catch(() => undefined);
  const transfers = await adapter.listTransfers?.().catch(() => undefined);
  return {
    assets: assets ? countRgbAssets(assets) : null,
    transfers: transfers === undefined ? null : rgbTransfersFrom(transfers).length,
  };
}

/**
 * Keeps an encrypted copy of the current state in this browser. Skipped when
 * nothing changed since the last copy or there is nothing to keep. Returns the
 * id of the matching history entry, or null. Best-effort, except before a
 * restore: that replaces the state, so without a copy it must not go on.
 */
export async function keepRgbCopy(
  summary: RgbStateSummary,
  kind: "local" | "beforeRestore" = "local",
): Promise<string | null> {
  if (!context || (summary.assets === 0 && !summary.transfers)) return null;
  const { key, network } = context;
  try {
    const state = await readCurrentState(network);
    if (!state) return null;
    const operation = snapshotOperation(state);
    const latest = (await readRgbBackupHistory()).find((e) => e.network === network && e.hasCopy);
    if (kind === "local" && operation && latest?.operation === operation) return latest.id;
    const id = crypto.randomUUID();
    const entry = { id, at: Date.now(), kind, network, hasCopy: true, operation, ...summary };
    await addRgbBackupCopy(entry, () => saveRgbCopy(key, id, network, state));
    return id;
  } catch (error) {
    log.warn("[RGB backup] Could not keep a local copy:", error);
    if (kind === "beforeRestore") throw new Error(COPY_FAILED_MESSAGE, { cause: error });
    return null;
  }
}

/** Lists a backup; the copy made of the same state becomes part of the same entry. */
export async function recordRgbBackup(
  backup: Pick<RgbBackupEntry, "kind" | "version"> & RgbStateSummary,
  copyId: string | null = null,
): Promise<void> {
  if (!context) return;
  const { network } = context;
  await updateRgbBackupHistory((entries) => {
    const copy = entries.find((e) => e.id === copyId && e.kind !== "beforeRestore");
    const entry = { ...copy, ...backup, network, at: Date.now() };
    return [
      { ...entry, id: copy?.id ?? crypto.randomUUID() },
      ...entries.filter((e) => e !== copy),
    ];
  });
}

export async function loadRgbCopy(
  mnemonic: string,
  id: string,
): Promise<{ network: string; snapshots: Record<string, string> }> {
  const entry = (await readRgbBackupHistory()).find((e) => e.id === id && e.hasCopy);
  if (!entry) throw new Error("This copy is no longer available");
  const key = await deriveRgbCopyKey(deriveVssSigningKey(mnemonic).privateKey);
  return { network: entry.network, snapshots: await openRgbCopy(key, id, entry.network) };
}
