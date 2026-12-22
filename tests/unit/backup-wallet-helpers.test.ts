import { describe, expect, it, vi } from "vitest";
import {
  buildDefaultRgbBackupPath,
  clearCopiedRecoveryPhrase,
  formatBackupTimestamp,
} from "@/components/settings/backup-wallet-helpers";

it("clears the clipboard only while it still contains the copied phrase", async () => {
  const clipboard = { readText: vi.fn().mockResolvedValue("copied phrase"), writeText: vi.fn() };
  await clearCopiedRecoveryPhrase(clipboard, "copied phrase");
  expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith("");
  clipboard.readText.mockResolvedValue("another copy");
  await clearCopiedRecoveryPhrase(clipboard, "copied phrase");
  expect(clipboard.writeText).toHaveBeenCalledTimes(1);
});

describe("buildDefaultRgbBackupPath", () => {
  it("uses the documented prefix + .zip suffix", () => {
    const out = buildDefaultRgbBackupPath(new Date("2024-06-15T12:34:56.789Z"));
    expect(out.startsWith("/tmp/kaleidoswap-rln-backup-")).toBe(true);
    expect(out.endsWith(".zip")).toBe(true);
  });

  it("replaces every `:` and `.` in the ISO timestamp with `-`", () => {
    // Windows treats `:` as a drive separator and macOS UI strips dots
    // from paths — the sanitization is load-bearing on those platforms.
    const out = buildDefaultRgbBackupPath(new Date("2024-06-15T12:34:56.789Z"));
    expect(out).not.toMatch(/:/);
    // The `.zip` suffix is the only `.` allowed.
    const beforeSuffix = out.slice(0, -".zip".length);
    expect(beforeSuffix).not.toMatch(/\./);
  });

  it("encodes the full ISO timestamp (sanitized)", () => {
    const out = buildDefaultRgbBackupPath(new Date("2024-06-15T12:34:56.789Z"));
    expect(out).toBe("/tmp/kaleidoswap-rln-backup-2024-06-15T12-34-56-789Z.zip");
  });

  it("defaults to `new Date()` when called with no arg", () => {
    const before = Date.now();
    const out = buildDefaultRgbBackupPath();
    const after = Date.now();
    // The ISO timestamp embedded in the path should fall within the window.
    const match = out.match(
      /\/tmp\/kaleidoswap-rln-backup-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.zip/,
    );
    expect(match).not.toBeNull();
    const ts = match![1]
      // Restore the punctuation that the sanitizer stripped — only the last
      // `-` before `Z` is the ms separator (`.`), the three earlier `-`s
      // after `T` are time-component separators (`:`).
      .replace(/-(\d{3}Z)$/, ".$1")
      .replace(/T(\d{2})-(\d{2})-(\d{2})/, "T$1:$2:$3");
    const parsed = new Date(ts).getTime();
    expect(parsed).toBeGreaterThanOrEqual(before);
    expect(parsed).toBeLessThanOrEqual(after);
  });
});

describe("formatBackupTimestamp", () => {
  it("returns 'Not created yet' for null / empty initial state", () => {
    expect(formatBackupTimestamp(null)).toBe("Not created yet");
    expect(formatBackupTimestamp("")).toBe("Not created yet");
  });

  it("renders a valid ISO timestamp via toLocaleString", () => {
    const iso = "2024-06-15T12:34:56.789Z";
    const expected = new Date(iso).toLocaleString();
    expect(formatBackupTimestamp(iso)).toBe(expected);
  });

  it("renders a Date-parseable but non-ISO timestamp", () => {
    // RFC 2822 — still valid for new Date()
    const ts = "Sat, 15 Jun 2024 12:34:56 GMT";
    const expected = new Date(ts).toLocaleString();
    expect(formatBackupTimestamp(ts)).toBe(expected);
  });

  it("echoes the raw value when it can't be parsed (defensive)", () => {
    // Better than rendering "Invalid Date" — at least the user sees what
    // got stored and can report the actual bad string.
    expect(formatBackupTimestamp("not-a-date")).toBe("not-a-date");
    // Note: JavaScript's Date parser is famously loose — strings like
    // "garbage 12345" actually parse as year 12345. Use strings that
    // are guaranteed unparseable for this guard.
    expect(formatBackupTimestamp("totally invalid timestamp")).toBe("totally invalid timestamp");
  });
});
