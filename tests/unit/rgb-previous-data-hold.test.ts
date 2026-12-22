import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PREVIOUS_DATA_HELD_METHODS,
  RgbPreviousDataHoldError,
  acknowledgePreviousData,
  checkPreviousData,
  findPreviousSnapshotKeys,
  guardRgbMethodsForPreviousData,
  holdRgbForPreviousData,
  isPreviousDataHeld,
  rgbL1DataDir,
} from "@/protocols/rgb-l1/previous-data-hold";

const FLAG = "rgbL1PreviousData";
const FP = "5e8af392";

async function putSnapshots(keys: string[]) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("rgb_lib_wallet", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("snapshots");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("snapshots", "readwrite");
    for (const key of keys) tx.objectStore("snapshots").put({ any: "data" }, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function dropDb() {
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase("rgb_lib_wallet");
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

function fakeAdapter() {
  const calls: string[] = [];
  const adapter: Record<string, unknown> = {
    connect: vi.fn(async (_config: unknown) => undefined),
  };
  for (const name of PREVIOUS_DATA_HELD_METHODS) {
    adapter[name] = vi.fn(async () => {
      calls.push(name);
      return name;
    });
  }
  return { adapter, calls };
}

describe("earlier RGB-L1 data", () => {
  beforeEach(async () => {
    await chrome.storage.local.clear();
    await dropDb();
  });

  it("keeps this build's snapshots under their own data directory", () => {
    expect(rgbL1DataDir("mutinynet")).toBe("rgb-l1-b5-signetcustom");
    expect(rgbL1DataDir("mainnet")).toBe("rgb-l1-b5-mainnet");
    expect(rgbL1DataDir("nonsense")).toBeUndefined();
  });

  describe("finding earlier snapshots", () => {
    it("matches the keys earlier builds wrote for this wallet and network only", async () => {
      await putSnapshots([
        `rgb-l1-signetcustom/${FP}`,
        `rgb-l1-signetcustom/${FP}/SignetCustom`,
        `rgb-l1-signetcustom/ffffffff/SignetCustom`,
        `rgb-l1-mainnet/${FP}/Mainnet`,
        `rgb-l1-b5-signetcustom/${FP}/SignetCustom`,
      ]);
      expect((await findPreviousSnapshotKeys("mutinynet", FP)).sort()).toEqual([
        `rgb-l1-signetcustom/${FP}`,
        `rgb-l1-signetcustom/${FP}/SignetCustom`,
      ]);
    });

    it("finds nothing without creating the database", async () => {
      expect(await findPreviousSnapshotKeys("mutinynet", FP)).toEqual([]);
      expect((await indexedDB.databases()).map((d) => d.name)).not.toContain("rgb_lib_wallet");
    });
  });

  describe("the hold", () => {
    it("is set for unacknowledged earlier snapshots and records them", async () => {
      await putSnapshots([`rgb-l1-signetcustom/${FP}/SignetCustom`]);
      await checkPreviousData("mutinynet", () => FP);
      expect((await chrome.storage.local.get(FLAG))[FLAG]).toMatchObject({
        keys: [`rgb-l1-signetcustom/${FP}/SignetCustom`],
      });
      expect(await isPreviousDataHeld()).toBe(true);
    });

    it("is not set when there are no earlier snapshots", async () => {
      await checkPreviousData("mutinynet", () => FP);
      expect(await isPreviousDataHeld()).toBe(false);
    });

    it("lifts on acknowledgement and does not return on the next check", async () => {
      await putSnapshots([`rgb-l1-signetcustom/${FP}/SignetCustom`]);
      await checkPreviousData("mutinynet", () => FP);
      await acknowledgePreviousData();
      expect(await isPreviousDataHeld()).toBe(false);
      await checkPreviousData("mutinynet", () => FP);
      expect(await isPreviousDataHeld()).toBe(false);
    });

    it("returns for a snapshot that appears after an earlier acknowledgement", async () => {
      await putSnapshots([`rgb-l1-signetcustom/${FP}/SignetCustom`]);
      await checkPreviousData("mutinynet", () => FP);
      await acknowledgePreviousData();
      await putSnapshots([`rgb-l1-signetcustom/${FP}`]);
      await checkPreviousData("mutinynet", () => FP);
      expect(await isPreviousDataHeld()).toBe(true);
    });

    it("holds when the check cannot run", async () => {
      await checkPreviousData("mutinynet", () => {
        throw new Error("no key derivation");
      });
      expect((await chrome.storage.local.get(FLAG))[FLAG]).toMatchObject({ checkFailed: true });
      expect(await isPreviousDataHeld()).toBe(true);
    });

    it("holds when the wallet identity is missing instead of clearing the hold", async () => {
      await checkPreviousData("mutinynet", () => "");
      expect((await chrome.storage.local.get(FLAG))[FLAG]).toMatchObject({ checkFailed: true });
      await checkPreviousData("unknown-network", () => FP);
      expect(await isPreviousDataHeld()).toBe(true);
    });

    it("keeps holding in memory when the hold cannot be written", async () => {
      await putSnapshots([`rgb-l1-signetcustom/${FP}`]);
      const original = chrome.storage.local.set;
      chrome.storage.local.set = vi.fn(async () => {
        throw new Error("quota");
      }) as never;
      await checkPreviousData("mutinynet", () => FP);
      chrome.storage.local.set = original;
      expect(await isPreviousDataHeld()).toBe(true);
      await acknowledgePreviousData();
      expect(await isPreviousDataHeld()).toBe(false);
    });

    it("holds when the flag cannot be read", async () => {
      const original = chrome.storage.local.get;
      chrome.storage.local.get = vi.fn(async () => {
        throw new Error("down");
      }) as never;
      expect(await isPreviousDataHeld()).toBe(true);
      chrome.storage.local.get = original;
    });
  });

  describe("the guarded calls", () => {
    it("refuses RGB changes, bitcoin sends and PSBT signing while held", async () => {
      await chrome.storage.local.set({ [FLAG]: { at: 1, keys: ["k"] } });
      const { adapter, calls } = fakeAdapter();
      guardRgbMethodsForPreviousData(adapter);
      for (const name of PREVIOUS_DATA_HELD_METHODS) {
        await expect((adapter[name] as () => Promise<unknown>)()).rejects.toBeInstanceOf(
          RgbPreviousDataHoldError,
        );
      }
      expect(PREVIOUS_DATA_HELD_METHODS).toEqual(
        expect.arrayContaining([
          "sendBtcOnchain",
          "signPsbt",
          "signRgbPsbt",
          "sendAsset",
          "vssBackup",
          "ensureInitialBackup",
          "issueAssetUda",
          "issueAssetCfa",
          "burnRgbAsset",
          "createInstantOffer",
          "cancelInstantOffer",
          "beginInstantOfferPurchase",
        ]),
      );
      expect(calls).toEqual([]);
    });

    it("lets them through after the user continues or a backup is restored", async () => {
      await chrome.storage.local.set({ [FLAG]: { at: 1, keys: ["k"] } });
      const { adapter, calls } = fakeAdapter();
      guardRgbMethodsForPreviousData(adapter);
      await acknowledgePreviousData();
      await expect((adapter.sendBtcOnchain as () => Promise<unknown>)()).resolves.toBe(
        "sendBtcOnchain",
      );
      expect(calls).toEqual(["sendBtcOnchain"]);
    });
  });

  describe("connecting", () => {
    it("connects under this build's data directory and holds before connect returns", async () => {
      await putSnapshots([`rgb-l1-signetcustom/${FP}/SignetCustom`]);
      const { adapter } = fakeAdapter();
      const connect = adapter.connect as ReturnType<typeof vi.fn>;
      holdRgbForPreviousData(adapter, () => FP);
      await (adapter.connect as (c: unknown) => Promise<unknown>)({ network: "mutinynet" });
      expect(connect.mock.calls[0][0]).toMatchObject({ dataDir: "rgb-l1-b5-signetcustom" });
      await expect((adapter.createRgbInvoice as () => Promise<unknown>)()).rejects.toBeInstanceOf(
        RgbPreviousDataHoldError,
      );
    });

    it("holds the guarded calls while a reconnect is still checking", async () => {
      const { adapter, calls } = fakeAdapter();
      let finishConnect: () => void = () => undefined;
      (adapter.connect as ReturnType<typeof vi.fn>).mockImplementation(
        () => new Promise<void>((resolve) => (finishConnect = resolve)),
      );
      holdRgbForPreviousData(adapter, () => FP);
      guardRgbMethodsForPreviousData(adapter);
      const connecting = (adapter.connect as (c: unknown) => Promise<unknown>)({
        network: "mutinynet",
      });
      await expect((adapter.sendBtcOnchain as () => Promise<unknown>)()).rejects.toBeInstanceOf(
        RgbPreviousDataHoldError,
      );
      finishConnect();
      await connecting;
      await expect((adapter.sendBtcOnchain as () => Promise<unknown>)()).resolves.toBe(
        "sendBtcOnchain",
      );
      expect(calls).toEqual(["sendBtcOnchain"]);
    });

    it("keeps an explicit data directory", async () => {
      const { adapter } = fakeAdapter();
      const connect = adapter.connect as ReturnType<typeof vi.fn>;
      holdRgbForPreviousData(adapter, () => FP);
      await (adapter.connect as (c: unknown) => Promise<unknown>)({
        network: "mutinynet",
        dataDir: "custom-dir",
      });
      expect(connect.mock.calls[0][0]).toMatchObject({ dataDir: "custom-dir" });
    });

    it("guards again after each connect without wrapping twice", async () => {
      await putSnapshots([`rgb-l1-signetcustom/${FP}`]);
      const { adapter, calls } = fakeAdapter();
      holdRgbForPreviousData(adapter, () => FP);
      const connectAgain = adapter.connect as (c: unknown) => Promise<unknown>;
      await connectAgain({ network: "mutinynet" });
      await connectAgain({ network: "mutinynet" });
      await expect((adapter.receiveRgb as () => Promise<unknown>)()).rejects.toBeInstanceOf(
        RgbPreviousDataHoldError,
      );
      expect(calls).toEqual([]);
    });
  });
});
