import type { TFunction } from "i18next";
import { confirmAction } from "@/lib/confirm-action";
import { isOutdatedBackupError } from "@/lib/wallet/rgb-l1-inconsistency";

/**
 * Runs an RGB restore. When the backup is older than the chain the wallet keeps
 * its previous state, and the user decides whether to restore it anyway.
 * Returns null when they do not.
 */
export async function restoreOrAsk<T>(
  t: TFunction,
  restore: (options: { acceptOutdated: boolean }) => Promise<T>,
): Promise<{ result: T } | null> {
  try {
    return { result: await restore({ acceptOutdated: false }) };
  } catch (error) {
    if (!isOutdatedBackupError(error)) throw error;
  }
  const accepted = await confirmAction(t("rgbUx.outdatedWarn"), {
    title: t("rgbUx.outdatedTitle"),
    confirmLabel: t("rgbUx.outdatedContinue"),
    keepLabel: t("common.cancel"),
  });
  return accepted ? { result: await restore({ acceptOutdated: true }) } : null;
}
