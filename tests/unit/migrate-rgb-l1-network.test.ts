import { beforeEach, describe, expect, it } from "vitest";

import { getDefaultRgbL1Indexer } from "@/lib/config";
import {
  migrateMempoolMainnetIndexer,
  migrateRgbL1Network,
  pinRgbL1PreviousDefault,
} from "@/lib/runtime/migrate-rgb-l1-network";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

async function storedRgbL1(): Promise<Record<string, unknown> | undefined> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
  return (stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>)?.rgbL1;
}

describe("storage migration v4: RGB-L1 network", () => {
  beforeEach(() => clearStorage());

  it("renames the old signet, which was Mutinynet", async () => {
    seedStorage({ [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "signet", indexerUrl: "x" } } });
    await migrateRgbL1Network();
    expect(await storedRgbL1()).toEqual({ network: "mutinynet", indexerUrl: "x" });
  });

  it("pins an unset network to mainnet, the old default", async () => {
    seedStorage({ [STORAGE_KEYS.PROTOCOLS]: { spark: { network: "mainnet" } } });
    await migrateRgbL1Network();
    expect(await storedRgbL1()).toEqual({ network: "mainnet" });
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect((stored[STORAGE_KEYS.PROTOCOLS] as Record<string, unknown>).spark).toEqual({
      network: "mainnet",
    });
  });

  it.each(["mainnet", "mutinynet", "testnet", "regtest"])(
    "leaves %s alone, and is idempotent",
    async (network) => {
      seedStorage({ [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network } } });
      await migrateRgbL1Network();
      await migrateRgbL1Network();
      expect(await storedRgbL1()).toEqual({ network });
    },
  );
});

describe("storage migration v5: keep Mutinynet when the default moves to signet", () => {
  beforeEach(() => clearStorage());

  it("pins an unset network to mutinynet and keeps the rest of the config", async () => {
    seedStorage({ [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { connected: true, indexerUrl: "x" } } });
    await pinRgbL1PreviousDefault();
    expect(await storedRgbL1()).toEqual({ connected: true, indexerUrl: "x", network: "mutinynet" });
  });

  it.each(["mainnet", "mutinynet", "signet", "regtest"])(
    "leaves %s alone, and is idempotent",
    async (network) => {
      seedStorage({ [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network } } });
      await pinRgbL1PreviousDefault();
      await pinRgbL1PreviousDefault();
      expect(await storedRgbL1()).toEqual({ network });
    },
  );
});

describe("storage migration v9: mainnet indexer off mempool.space", () => {
  beforeEach(() => clearStorage());

  it("moves a mainnet wallet on mempool.space to the default", async () => {
    seedStorage({
      [STORAGE_KEYS.PROTOCOLS]: {
        rgbL1: { network: "mainnet", indexerUrl: "https://mempool.space/api/", connected: true },
      },
    });
    await migrateMempoolMainnetIndexer();
    await migrateMempoolMainnetIndexer();
    expect(await storedRgbL1()).toEqual({
      network: "mainnet",
      indexerUrl: getDefaultRgbL1Indexer("mainnet"),
      connected: true,
    });
  });

  it.each([
    { network: "mainnet", indexerUrl: "https://my.esplora/api" },
    { network: "mutinynet", indexerUrl: "https://mempool.space/api" },
    { network: "mainnet" },
  ])("leaves %o alone", async (rgbL1) => {
    seedStorage({ [STORAGE_KEYS.PROTOCOLS]: { rgbL1 } });
    await migrateMempoolMainnetIndexer();
    expect(await storedRgbL1()).toEqual(rgbL1);
  });
});
