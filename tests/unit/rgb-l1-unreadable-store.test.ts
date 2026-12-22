import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { isRgbPersistenceError, keepUnreadableRgbL1Store } from "@/background/rgb-l1-reset";
import {
  checkPreviousData,
  findPreviousSnapshotKeys,
  isPreviousDataHeld,
} from "@/protocols/rgb-l1/previous-data-hold";

const FP = "5e8af392";

async function openDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("rgb_lib_wallet", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("snapshots");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putSnapshots(entries: Record<string, string>) {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("snapshots", "readwrite");
    for (const [key, value] of Object.entries(entries)) tx.objectStore("snapshots").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function snapshots(): Promise<Record<string, string>> {
  const db = await openDb();
  const store = db.transaction("snapshots").objectStore("snapshots");
  const read = <T>(req: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const [keys, values] = await Promise.all([read(store.getAllKeys()), read(store.getAll())]);
  db.close();
  return Object.fromEntries(keys.map((k, i) => [String(k), values[i]]));
}

describe("an RGB-L1 store this build cannot read", () => {
  beforeEach(async () => {
    await chrome.storage.local.clear();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase("rgb_lib_wallet");
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  });

  it("is kept unchanged, out of the new wallet's way, and pauses that wallet", async () => {
    await putSnapshots({ [`rgb-l1-b5-signet/${FP}`]: "the assets" });
    await keepUnreadableRgbL1Store("signet");

    const left = await snapshots();
    expect(Object.values(left)).toEqual(["the assets"]);
    expect(left[`rgb-l1-b5-signet/${FP}`]).toBeUndefined();
    expect(await findPreviousSnapshotKeys("signet", FP)).toEqual(Object.keys(left));

    await checkPreviousData("signet", () => FP);
    expect(await isPreviousDataHeld()).toBe(true);
  });

  it("leaves the other networks where they are", async () => {
    await putSnapshots({
      [`rgb-l1-b5-signet/${FP}`]: "signet",
      [`rgb-l1-b5-signetcustom/${FP}`]: "mutinynet",
      [`rgb-l1-b5-mainnet/${FP}`]: "mainnet",
    });
    await keepUnreadableRgbL1Store("signet");
    expect(await snapshots()).toMatchObject({
      [`rgb-l1-b5-signetcustom/${FP}`]: "mutinynet",
      [`rgb-l1-b5-mainnet/${FP}`]: "mainnet",
    });
    expect(await findPreviousSnapshotKeys("mainnet", FP)).toEqual([]);
  });

  it("keeps every copy when it happens again", async () => {
    const now = vi.spyOn(Date, "now");
    for (const [at, value] of [
      [1, "first"],
      [2, "second"],
    ] as const) {
      now.mockReturnValue(at);
      await putSnapshots({ [`rgb-l1-b5-signet/${FP}`]: value });
      await keepUnreadableRgbL1Store("signet");
    }
    now.mockRestore();
    expect(Object.values(await snapshots()).sort()).toEqual(["first", "second"]);
  });

  it("moves nothing when a copy cannot be written", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1);
    await putSnapshots({
      [`rgb-l1-b5-signet/${FP}`]: "new",
      [`rgb-l1-unreadable-signet/${FP}/1`]: "old",
    });
    await expect(keepUnreadableRgbL1Store("signet")).rejects.toBeTruthy();
    now.mockRestore();
    expect(await snapshots()).toEqual({
      [`rgb-l1-b5-signet/${FP}`]: "new",
      [`rgb-l1-unreadable-signet/${FP}/1`]: "old",
    });
  });

  it("is told apart from a store that only failed to open", () => {
    expect(
      isRgbPersistenceError(
        new Error("Database error: Deserialize error: missing field `created_at` at line 1"),
      ),
    ).toBe(true);
    expect(
      isRgbPersistenceError(new Error("Persistence error: IndexedDB open error: AbortError")),
    ).toBe(false);
  });
});
