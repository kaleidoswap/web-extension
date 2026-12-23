import { connectRgbFamilyAfterUnlock } from "@/background/accounts";
import {
  countRgbAssets,
  keepRgbCopy,
  loadRgbCopy,
  rgbCopyNetwork,
  setRgbCopyContext,
  summarizeRgbState,
} from "@/background/rgb-backup-copies";
import {
  readRgbBackupSync,
  setRgbUploadsHeld,
  updateRgbBackupSync,
} from "@/background/rgb-backup-state";
import { uncheckedRgbL1Config } from "@/background/rgb-l1-repair";
import { enqueueRgbLifecycleOperation } from "@/background/rgb-lifecycle-queue";
import {
  putStateInPlace,
  readCurrentState,
  withExpectedServerVersion,
  withSpentOutputs,
} from "@/background/rgb-local-copies";
import {
  backUpRgbL1Now,
  RgbBackupConflictError,
  beginRgbL1VssBackupStatus,
  inspectRgbServerBackup,
  rgbVssTarget,
  suspendRgbL1VssBackup,
  type VssCapableAdapter,
} from "@/background/vss";
import { DEFAULT_RGB_L1_NETWORK, getDefaultRgbL1Indexer } from "@/lib/config";
import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  OUTDATED_BACKUP_MESSAGE,
  isRgbL1InconsistentError,
  rgbL1InconsistentOutputs,
} from "@/lib/wallet/rgb-l1-inconsistency";
import { deriveVssSigningKey } from "@/lib/wallet/vss-key";
import {
  RgbPreviousDataHoldError,
  acknowledgePreviousData,
  acknowledgeSnapshotKeys,
  setAsideUnreadableSnapshots,
  holdRgbWhile,
  isPreviousDataHeld,
} from "@/protocols/rgb-l1/previous-data-hold";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";

type State = Record<string, string>;

interface Wallet {
  protocolManager: ProtocolManager;
  mnemonic: string;
}

/** The restored state lists outputs as unspent that the chain shows spent. */
export class RgbOutdatedBackupError extends Error {
  readonly code = "RGB_OUTDATED_BACKUP";
  constructor() {
    super(OUTDATED_BACKUP_MESSAGE);
    this.name = "RgbOutdatedBackupError";
  }
}

// One pass names every spent output; a block can arrive in between.
const MAX_SPENT_PASSES = 3;

const PREVIOUS_DATA_KEYS = [
  STORAGE_KEYS.RGB_L1_PREVIOUS_DATA,
  STORAGE_KEYS.RGB_L1_PREVIOUS_DATA_ACKED,
];

async function storedRgbL1(): Promise<{ network: string; indexerUrl: string; endpoints: unknown }> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
  const l1 = (stored[STORAGE_KEYS.PROTOCOLS]?.rgbL1 ?? {}) as Record<string, unknown>;
  const network = String(l1.network ?? DEFAULT_RGB_L1_NETWORK);
  return {
    network,
    indexerUrl: String(l1.indexerUrl ?? getDefaultRgbL1Indexer(network as "mainnet")),
    endpoints: l1.transportEndpoints,
  };
}

async function closeRgbL1(protocolManager: ProtocolManager): Promise<void> {
  await Promise.resolve(protocolManager.disconnect?.("RGB_L1")).catch(() => {});
}

function isOpen(protocolManager: ProtocolManager): boolean {
  try {
    return protocolManager.getAdapter("RGB_L1").isConnected();
  } catch {
    return false;
  }
}

/**
 * Reconnects with rgb-lib's consistency check. A state older than the chain is
 * refused, or with `acceptOutdated` the outputs the check names are marked
 * spent: rgb-lib has no call for it, and its scans only add outputs.
 */
async function reconnectChecked(
  { protocolManager, mnemonic }: Wallet,
  network: string,
  acceptOutdated: boolean,
): Promise<void> {
  for (let pass = 0; ; pass++) {
    await enqueueRgbLifecycleOperation(() => closeRgbL1(protocolManager));
    try {
      await connectRgbFamilyAfterUnlock({ protocolManager, mnemonic });
      return;
    } catch (error) {
      if (!isRgbL1InconsistentError(error)) throw error;
      const outputs = rgbL1InconsistentOutputs(error instanceof Error ? error.message : "");
      if (outputs.length === 0 || pass === MAX_SPENT_PASSES) throw error;
      if (!acceptOutdated) throw new RgbOutdatedBackupError();
      await enqueueRgbLifecycleOperation(async () => {
        await closeRgbL1(protocolManager);
        const current = await readCurrentState(network);
        if (!current) throw error;
        await putStateInPlace(network, withSpentOutputs(current, outputs));
      });
      log.warn(`[RGB backup] Marked ${outputs.length} outputs spent in an outdated state`);
    }
  }
}

/**
 * Changes the saved RGB-L1 state, then reopens the wallet with the consistency
 * check. The replaced state is copied first, and put back when the wallet
 * cannot open the new one. A wallet the check already keeps offline is opened
 * without it, only for the change.
 */
async function changeState<T>(
  wallet: Wallet,
  options: { acceptOutdated: boolean; refuseHeld?: boolean; keepCopy?: boolean },
  change: (network: string) => Promise<T>,
): Promise<T> {
  const { protocolManager, mnemonic } = wallet;
  const { network, indexerUrl, endpoints } = await storedRgbL1();
  const previousData = await chrome.storage.local.get(PREVIOUS_DATA_KEYS);
  const wasHeld = await isPreviousDataHeld();
  if (wasHeld && options.refuseHeld) throw new RgbPreviousDataHoldError();
  const backupSyncBefore = await readRgbBackupSync();
  const uploadsHeld = backupSyncBefore.held?.includes(network) === true;
  const uploadOwed = backupSyncBefore.owed === true;

  let previous: State | null = null;
  let checkedOpen = false;
  try {
    // Nothing else may spend, receive or upload while the state is replaced, or
    // while the wallet is open without the check.
    const replace = async () => {
      checkedOpen = isOpen(protocolManager);
      if (!checkedOpen) {
        await closeRgbL1(protocolManager);
        await protocolManager.connect(
          "RGB_L1",
          await uncheckedRgbL1Config({ mnemonic, network, indexerUrl, endpoints }),
        );
      }
      await setRgbCopyContext(deriveVssSigningKey(mnemonic).privateKey, network);
      if (rgbCopyNetwork() !== network) throw new Error("Local RGB copies are unavailable");
      const adapter = protocolManager.getAdapter("RGB_L1");
      await (adapter as unknown as { flushState?: () => Promise<void> }).flushState?.();
      previous = await readCurrentState(network);
      if (options.keepCopy) await keepRgbCopy(await summarizeRgbState(adapter), "beforeRestore");
      const value = await change(network);
      suspendRgbL1VssBackup();
      if (!checkedOpen) await closeRgbL1(protocolManager);
      return value;
    };
    const result = await holdRgbWhile(async () => {
      const value = await enqueueRgbLifecycleOperation(replace);
      await reconnectChecked(wallet, network, options.acceptOutdated);
      return value;
    });
    // An unreadable state opens as a new wallet, with the state set aside.
    if (!isOpen(protocolManager) || (!wasHeld && (await isPreviousDataHeld()))) {
      throw new Error("The wallet could not open this copy");
    }
    return result;
  } catch (error) {
    const restore = previous as State | null;
    // A refused password or an unreachable server left the open wallet as it was.
    if (checkedOpen && isOpen(protocolManager) && (await isSavedState(network, restore))) {
      throw error;
    }
    if (restore) {
      log.warn("[RGB backup] Putting the previous state back:", error);
      await enqueueRgbLifecycleOperation(async () => {
        await closeRgbL1(protocolManager);
        await putStateInPlace(network, restore);
      }).catch((rollback) =>
        log.error("[RGB backup] The previous state could not be put back:", rollback),
      );
      // Nothing new stays held: what the failed open set aside is the new state.
      if (!wasHeld && (await isPreviousDataHeld())) await acknowledgePreviousData();
      else if (wasHeld) {
        await chrome.storage.local.remove(PREVIOUS_DATA_KEYS);
        await chrome.storage.local.set(previousData);
      }
      await setRgbUploadsHeld(network, uploadsHeld);
      if (uploadOwed) await updateRgbBackupSync({ owed: true });
    }
    await enqueueRgbLifecycleOperation(() => closeRgbL1(protocolManager));
    await connectRgbFamilyAfterUnlock({ protocolManager, mnemonic }).catch((reconnect) =>
      log.warn("[RGB backup] The previous state stays offline:", reconnect),
    );
    throw error;
  }
}

async function isSavedState(network: string, state: State | null): Promise<boolean> {
  const saved = await readCurrentState(network).catch(() => null);
  return JSON.stringify(saved) === JSON.stringify(state);
}

/** Runs a cloud or file restore (`restore`) and checks the result against the chain. */
export function restoreRgbL1Backup<T>(
  params: Wallet & { acceptOutdated: boolean; restore: () => Promise<T> },
): Promise<T> {
  return changeState(params, params, params.restore);
}

/**
 * Restores a copy kept in this browser. Cloud uploads then wait for the user's
 * choice, since the copy may be older than the cloud backup. Returns how many
 * RGB assets the wallet now holds.
 */
export async function restoreRgbL1Copy(
  params: Wallet & { id: string; acceptOutdated: boolean },
): Promise<number> {
  const { protocolManager, mnemonic, id, acceptOutdated } = params;
  const copy = await loadRgbCopy(mnemonic, id);
  await changeState(
    params,
    { acceptOutdated, refuseHeld: true, keepCopy: true },
    async (network) => {
      if (copy.network !== network) throw new Error("This copy belongs to another network");
      await closeRgbL1(protocolManager);
      await putStateInPlace(network, copy.snapshots);
      // Before the reconnect, which may resume an upload.
      await setRgbUploadsHeld(network, true);
    },
  );
  return countRgbAssets(await protocolManager.getAdapter("RGB_L1").listAssets());
}

/**
 * Goes on with a saved state that is older than the chain: the outputs spent
 * since are marked spent, what they held is gone from this wallet, the rest is
 * usable again. Cloud uploads wait, since the cloud may hold a newer state.
 */
export async function continueWithOutdatedRgbL1(params: Wallet): Promise<void> {
  await changeState(params, { acceptOutdated: true, keepCopy: true }, (network) =>
    setRgbUploadsHeld(network, true),
  );
}

/**
 * Starts a new RGB wallet on the same seed, for a wallet that holds only assets
 * this version can no longer move (those issued before RGB 0.11.2-rc.4). The
 * saved state is set aside, unchanged, and acknowledged so it does not hold the
 * new wallet; the wallet then reopens empty. Outputs that carried the old
 * assets become plain bitcoin to the new wallet.
 */
export async function startNewRgbL1Wallet(params: Wallet): Promise<void> {
  const { protocolManager } = params;
  const { network } = await storedRgbL1();
  if (await isPreviousDataHeld()) throw new RgbPreviousDataHoldError();
  await enqueueRgbLifecycleOperation(() =>
    holdRgbWhile(async () => {
      if (isOpen(protocolManager)) {
        const adapter = protocolManager.getAdapter("RGB_L1");
        await (adapter as unknown as { flushState?: () => Promise<void> }).flushState?.();
      }
      await closeRgbL1(protocolManager);
      suspendRgbL1VssBackup();
      await acknowledgeSnapshotKeys(await setAsideUnreadableSnapshots(network));
    }),
  );
  log.warn("[RGB-L1] Started a new wallet; the previous state is set aside");
  await reconnectChecked(params, network, false);
}

/**
 * Uploads this wallet's state over a server copy it did not save. rgb-lib only
 * replaces the version it expects and has no call to change it, so the version
 * the user chose to replace is written in the saved state. A copy uploaded since
 * the user saw the conflict is refused: `confirmedVersion` is the one they saw.
 */
export async function replaceRgbL1CloudBackup(
  params: Wallet & { confirmedVersion: number },
): Promise<{ serverVersion: number | null }> {
  const { protocolManager } = params;
  const rgb = () => protocolManager.getAdapter("RGB_L1") as unknown as VssCapableAdapter;
  const target = rgbVssTarget();
  if (!target) throw new Error("RGB cloud backup is disabled");
  const info = await inspectRgbServerBackup(await rgb().vssBackupInfo!());
  const { serverVersion } = info;
  if (info.backupExists && serverVersion !== params.confirmedVersion) {
    throw new RgbBackupConflictError();
  }
  if (info.conflict && serverVersion !== null) {
    await changeState(params, { acceptOutdated: false, refuseHeld: true }, async (network) => {
      const current = await readCurrentState(network);
      if (!current) throw new Error("The RGB wallet store was not found");
      await closeRgbL1(protocolManager);
      await putStateInPlace(
        network,
        withExpectedServerVersion(current, target.label, serverVersion),
      );
      await setRgbUploadsHeld(network, false);
    });
  }
  return enqueueRgbLifecycleOperation(async () => {
    const recordOutcome = beginRgbL1VssBackupStatus();
    try {
      const result = await backUpRgbL1Now(rgb());
      recordOutcome(true);
      return result;
    } catch (error) {
      if (!(error instanceof RgbBackupConflictError)) recordOutcome(false);
      throw error;
    }
  });
}
