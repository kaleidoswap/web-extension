/**
 * Pure helpers for the BackupWallet screen.
 *
 * Extracted from BackupWallet.tsx so the formatting / path-building contracts
 * can be unit-tested without standing up the whole React component (and so
 * the QA backup-recovery checklist has a stable reference for what these
 * functions are supposed to do).
 *
 * Covered by tests/unit/backup-wallet-helpers.test.ts.
 */

/**
 * Build the default suggested filesystem path for an RGB Lightning Node
 * backup zip. The timestamp uses ISO-8601 but with `:` and `.` swapped for
 * `-` so the path is safe on every filesystem we ship to (Windows treats
 * `:` as a drive separator, macOS UI strips dots from paths).
 *
 * Format: `/tmp/kaleidoswap-rln-backup-<sanitized-iso>.zip`
 */
export function buildDefaultRgbBackupPath(now: Date = new Date()): string {
  const timestamp = now.toISOString().replace(/[:.]/g, "-");
  return `/tmp/kaleidoswap-rln-backup-${timestamp}.zip`;
}

/**
 * Render a backup timestamp for the "Last backup" row.
 *  - null / "" → "Not created yet" (initial state)
 *  - valid ISO / Date-parseable → local-time string via toLocaleString
 *  - unparseable string → echo the raw value (defensive: better than
 *    "Invalid Date" — at least the user can see what got stored)
 */
export function formatBackupTimestamp(value: string | null): string {
  if (!value) return "Not created yet";

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
}

export async function clearCopiedRecoveryPhrase(
  clipboard: Pick<Clipboard, "readText" | "writeText"> | undefined,
  phrase: string,
): Promise<void> {
  try {
    if (clipboard && (await clipboard.readText()) === phrase) await clipboard.writeText("");
  } catch {
    // The browser may deny clipboard access after navigation or blur.
  }
}
