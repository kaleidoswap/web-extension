import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { clearStorage } from "./setup";
import {
  deriveRgbCopyKey,
  openRgbCopy,
  putStateInPlace,
  readCurrentState,
  readExpectedServerVersion,
  saveRgbCopy,
  vssStoreLabel,
  withExpectedServerVersion,
} from "@/background/rgb-local-copies";
import { addRgbBackupCopy, updateRgbBackupHistory } from "@/background/rgb-backup-state";
import {
  FILE_BACKUP_MAX_AGE_MS,
  isFileBackupDue,
  readRgbBackupHistory,
  type RgbBackupEntry,
} from "@/lib/wallet/rgb-backup-history";

const network = "mutinynet";
const KEY = "rgb-l1-b5-signetcustom/5e8af392";
const snapshot = (sequence: number, amount = "18446744073709551615") =>
  `{"writer":18446744073709551615,"sequence":${sequence},"db":{"amount":${amount},"last_operation_timestamp":"t${sequence}"},"backup_versions":{}}`;

function seed(value: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("rgb_lib_wallet", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("snapshots");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("snapshots", "readwrite");
      tx.objectStore("snapshots").put(value, KEY);
      tx.oncomplete = () => {
        open.result.close();
        resolve();
      };
    };
  });
}

const entry = (id: string, at: number, extra: Partial<RgbBackupEntry> = {}): RgbBackupEntry => ({
  id,
  at,
  kind: "local",
  network,
  assets: 1,
  transfers: 1,
  ...extra,
});

describe("local RGB copies", () => {
  beforeEach(() => clearStorage());

  it("restores the exact state as the newest one, without rounding 64-bit amounts", async () => {
    const key = await deriveRgbCopyKey("11".repeat(32));
    await seed(snapshot(7));
    await saveRgbCopy(key, "a", network, (await readCurrentState(network))!);
    await seed(snapshot(40, "1"));
    await putStateInPlace(network, await openRgbCopy(key, "a", network));
    expect(await readCurrentState(network)).toEqual({
      [KEY]: snapshot(7).replace('"sequence":7', '"sequence":1040'),
    });
  });

  it("opens only with this wallet's key and network", async () => {
    const key = await deriveRgbCopyKey("11".repeat(32));
    await saveRgbCopy(key, "b", network, { [KEY]: snapshot(1) });
    const other = await deriveRgbCopyKey("22".repeat(32));
    await expect(openRgbCopy(other, "b", network)).rejects.toThrow();
    await expect(openRgbCopy(key, "b", "mainnet")).rejects.toThrow(/no longer available/);
  });

  it("changes only the expected version of one server", async () => {
    const label = vssStoreLabel("https://vss.example/vss", "store", "02ab");
    await seed(snapshot(5));
    expect(await readExpectedServerVersion(network, label)).toBe(0);
    const next = withExpectedServerVersion((await readCurrentState(network))!, label, 9);
    await putStateInPlace(network, next);
    expect(await readExpectedServerVersion(network, label)).toBe(9);
    expect(await readExpectedServerVersion(network, "other")).toBe(0);
    expect((await readCurrentState(network))![KEY]).toContain('"amount":18446744073709551615');
  });

  it("refuses a state of another network", async () => {
    await seed(snapshot(1));
    await expect(
      putStateInPlace(network, { "rgb-l1-b5-mainnet/5e8af392": snapshot(1) }),
    ).rejects.toThrow(/does not belong/);
  });

  it("keeps the newest copies and deletes the data of the others", async () => {
    const key = await deriveRgbCopyKey("11".repeat(32));
    for (let i = 1; i <= 7; i++) {
      await saveRgbCopy(key, `c${i}`, network, { [KEY]: snapshot(i) });
      await updateRgbBackupHistory((all) => [entry(`c${i}`, i, { hasCopy: true }), ...all]);
    }
    const history = await readRgbBackupHistory();
    expect(history.filter((e) => e.hasCopy).map((e) => e.id)).toEqual([
      "c7",
      "c6",
      "c5",
      "c4",
      "c3",
    ]);
    await expect(openRgbCopy(key, "c2", network)).rejects.toThrow(/no longer available/);
    await expect(openRgbCopy(key, "c3", network)).resolves.toEqual({ [KEY]: snapshot(3) });
  });
});

describe("concurrent history updates", () => {
  beforeEach(() => clearStorage());

  it("does not delete a copy that is still being saved", async () => {
    const key = await deriveRgbCopyKey("11".repeat(32));
    const save = () => saveRgbCopy(key, "new", network, { [KEY]: snapshot(1) });
    await Promise.all([
      addRgbBackupCopy(entry("new", 2, { hasCopy: true }), save),
      updateRgbBackupHistory((all) => [entry("file", 3, { kind: "file" }), ...all]),
    ]);
    expect((await readRgbBackupHistory()).map((e) => e.id)).toEqual(["file", "new"]);
    await expect(openRgbCopy(key, "new", network)).resolves.toEqual({ [KEY]: snapshot(1) });
  });
});

describe("isFileBackupDue", () => {
  const now = FILE_BACKUP_MAX_AGE_MS * 3;
  it("asks for a first file, then only when an old one misses changes", () => {
    expect(isFileBackupDue([], network, now)).toBe(true);
    const old = entry("f", 1, { kind: "file" });
    expect(isFileBackupDue([old], network, now)).toBe(false);
    expect(isFileBackupDue([entry("x", 2), old], network, now)).toBe(true);
    expect(isFileBackupDue([entry("x", now), { ...old, at: now - 1 }], network, now)).toBe(false);
  });
});
