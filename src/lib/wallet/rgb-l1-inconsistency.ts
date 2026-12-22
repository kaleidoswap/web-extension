/**
 * rgb-lib's go-online consistency check refused the RGB-L1 store: it lists
 * outputs as unspent that a full scan no longer finds. wallet-engine raises it
 * with the code `INCONSISTENT`; across the message boundary only the text
 * survives, so both are checked.
 */
export function isRgbL1InconsistentError(error: unknown): boolean {
  if ((error as { code?: unknown } | null)?.code === "INCONSISTENT") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes("Data is inconsistent");
}

/** The outputs ("txid" or "txid:vout") the check named, in the order given. */
export function rgbL1InconsistentOutputs(message: string): string[] {
  const found = message.match(/[0-9a-f]{64}(?::\d+)?/gi) ?? [];
  return [...new Set(found)];
}

export const OUTDATED_BACKUP_MESSAGE = "This backup is older than the wallet's last RGB activity.";

/** A restore refused because its state is older than the chain. Survives as text only. */
export function isOutdatedBackupError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes(OUTDATED_BACKUP_MESSAGE);
}
