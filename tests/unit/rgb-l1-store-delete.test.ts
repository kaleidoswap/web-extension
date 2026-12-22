import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import {
  completeStoreWipe,
  isStoreWipePending,
  markStoreWipePending,
} from "@/background/rgb-l1-reset";
import { deleteWalletStores } from "@/background/wallet-store-wipe";

function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).flatMap(({ name }) => (name ? [name] : [])).sort();
}

const WALLET_DATABASES = [
  "rgb_lib_wallet",
  "rgb-l1-signetcustom",
  "bark-signet",
  "arkade-wallet-signet-0123456789abcdef-hd",
  "arkade-batches",
  "arkade-service-worker",
  "arkade-intents",
  "kaleidoswap-session",
];

afterEach(async () => {
  for (const name of await databaseNames()) {
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = req.onerror = resolve;
    });
  }
  vi.unstubAllGlobals();
});

describe("deleteWalletStores", () => {
  it("deletes every wallet database of the origin", async () => {
    for (const name of WALLET_DATABASES) (await openDb(name)).close();

    const result = await deleteWalletStores();
    expect(result.deleted.sort()).toEqual([...WALLET_DATABASES].sort());
    expect(result.verified).toBe(true);
    expect(await databaseNames()).toEqual([]);
  });

  it("keeps the legacy swap store, which can hold the refund data of locked funds", async () => {
    (await openDb("kaleidoswap-arkade-swaps")).close();
    (await openDb("rgb_lib_wallet")).close();

    expect((await deleteWalletStores()).deleted).toEqual(["rgb_lib_wallet"]);
    expect(await databaseNames()).toEqual(["kaleidoswap-arkade-swaps"]);
  });

  it("leaves the databases it is told to keep", async () => {
    (await openDb("rgb_lib_wallet")).close();
    (await openDb("marker")).close();

    expect((await deleteWalletStores({ keep: ["marker"] })).deleted).toEqual(["rgb_lib_wallet"]);
    expect(await databaseNames()).toEqual(["marker"]);
  });

  it("deletes a database once its connection closes on versionchange", async () => {
    const db = await openDb("arkade-batches");
    db.onversionchange = () => db.close();

    await deleteWalletStores({ blockedTimeoutMs: 50 });
    expect(await databaseNames()).toEqual([]);
  });

  it("rejects while a connection stays open", async () => {
    const db = await openDb("bark-signet");
    (await openDb("rgb_lib_wallet")).close();

    await expect(deleteWalletStores({ blockedTimeoutMs: 50 })).rejects.toThrow(/bark-signet/);
    // The other stores are still deleted.
    expect(await databaseNames()).toEqual(["bark-signet"]);
    db.close();
  });

  it("falls back to the known database names without databases(), unverified", async () => {
    (await openDb("rgb-l1-mainnet")).close();
    (await openDb("kaleidoswap-session")).close();
    const databases = indexedDB.databases;
    Object.defineProperty(indexedDB, "databases", { value: undefined, configurable: true });
    let verified: boolean | undefined;
    try {
      ({ verified } = await deleteWalletStores());
    } finally {
      Object.defineProperty(indexedDB, "databases", { value: databases, configurable: true });
    }
    expect(verified).toBe(false);
    expect(await databaseNames()).toEqual([]);
  });

  it("clears Cache Storage and the origin private file system", async () => {
    const cacheDelete = vi.fn(async () => true);
    vi.stubGlobal("caches", { keys: async () => ["wasm"], delete: cacheDelete });
    const removeEntry = vi.fn(async () => undefined);
    const root = {
      async *keys() {
        yield "wallet.sqlite";
      },
      removeEntry,
    };
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => root } });

    await deleteWalletStores();
    expect(cacheDelete).toHaveBeenCalledWith("wasm");
    expect(removeEntry).toHaveBeenCalledWith("wallet.sqlite", { recursive: true });
  });
});

describe("pending store wipe", () => {
  it("checks for the pending marker without creating it", async () => {
    expect(await isStoreWipePending()).toBe(false);
    expect((await databaseNames()).some((name) => name.includes("wipe-pending"))).toBe(false);
  });

  it("keeps the pending marker until every store is deleted", async () => {
    await markStoreWipePending();
    expect(await isStoreWipePending()).toBe(true);

    const db = await openDb("arkade-intents");
    (await openDb("rgb_lib_wallet")).close();
    await expect(
      deleteWalletStores({ keep: ["kaleido-wallet-wipe-pending"], blockedTimeoutMs: 50 }),
    ).rejects.toThrow(/arkade-intents/);
    expect(await isStoreWipePending()).toBe(true);
    db.close();

    await completeStoreWipe();
    expect(await isStoreWipePending()).toBe(false);
    expect(await databaseNames()).toEqual([]);
  });

  it("clears the pending marker even when the wipe cannot be verified", async () => {
    await markStoreWipePending();
    const databases = indexedDB.databases;
    Object.defineProperty(indexedDB, "databases", { value: undefined, configurable: true });
    try {
      await completeStoreWipe();
    } finally {
      Object.defineProperty(indexedDB, "databases", { value: databases, configurable: true });
    }
    expect(await isStoreWipePending()).toBe(false);
  });
});
