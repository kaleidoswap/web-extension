import { describe, expect, it } from "vitest";
import { parseRgbL1BackupHealth } from "@/hooks/use-rgb-l1-backup-health";

describe("parseRgbL1BackupHealth", () => {
  it("reads the outcome and time of the last upload", () => {
    expect(parseRgbL1BackupHealth({ at: 1_700_000_000_000, ok: true })).toEqual({
      at: 1_700_000_000_000,
      ok: true,
      pending: false,
    });
    expect(parseRgbL1BackupHealth({ at: 5, ok: false, pending: true })).toEqual({
      at: 5,
      ok: false,
      pending: true,
    });
  });

  it("ignores anything else", () => {
    for (const value of [
      null,
      undefined,
      "x",
      {},
      { at: "5", ok: true },
      { at: 5 },
      { at: NaN, ok: true },
    ]) {
      expect(parseRgbL1BackupHealth(value)).toBeNull();
    }
  });
});
