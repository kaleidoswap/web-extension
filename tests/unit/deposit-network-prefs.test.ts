import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getDepositDefaultNetwork,
  setDepositDefaultNetwork,
} from "@/lib/transfers/deposit-network-prefs";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  clearStorage,
  mockStorageGet,
  mockStorageSet,
  seedStorage,
} from "./setup";

describe("deposit-network-prefs", () => {
  beforeEach(() => {
    clearStorage();
    vi.clearAllMocks();
  });

  afterEach(() => {
    clearStorage();
  });

  describe("getDepositDefaultNetwork", () => {
    it("returns null when no preferences have been stored", async () => {
      expect(await getDepositDefaultNetwork("btc")).toBeNull();
    });

    it("returns null when the asset has no recorded preference", async () => {
      seedStorage({
        [STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS]: { "rgb:other": "onchain" },
      });
      expect(await getDepositDefaultNetwork("btc")).toBeNull();
    });

    it("returns the stored preference when present", async () => {
      seedStorage({
        [STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS]: {
          btc: "lightning",
          "rgb:foo": "onchain",
        },
      });
      expect(await getDepositDefaultNetwork("btc")).toBe("lightning");
      expect(await getDepositDefaultNetwork("rgb:foo")).toBe("onchain");
    });

    it("queries chrome.storage.local under the documented key", async () => {
      await getDepositDefaultNetwork("btc");
      expect(mockStorageGet).toHaveBeenCalledWith(
        STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS,
      );
    });
  });

  describe("setDepositDefaultNetwork", () => {
    it("writes a new asset preference without touching others", async () => {
      seedStorage({
        [STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS]: { "rgb:foo": "onchain" },
      });

      await setDepositDefaultNetwork("btc", "spark");

      const arg = mockStorageSet.mock.calls.at(-1)![0] as Record<
        string,
        Record<string, string>
      >;
      const stored = arg[STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS];
      // Both the existing and the new preference should be persisted.
      expect(stored).toEqual({ "rgb:foo": "onchain", btc: "spark" });
    });

    it("overwrites the existing preference for the same asset", async () => {
      seedStorage({
        [STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS]: { btc: "lightning" },
      });

      await setDepositDefaultNetwork("btc", "onchain");

      const arg = mockStorageSet.mock.calls.at(-1)![0] as Record<
        string,
        Record<string, string>
      >;
      expect(arg[STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS]).toEqual({
        btc: "onchain",
      });
    });

    it("creates the prefs map on first write (no existing storage)", async () => {
      await setDepositDefaultNetwork("btc", "arkade");

      const arg = mockStorageSet.mock.calls.at(-1)![0] as Record<
        string,
        Record<string, string>
      >;
      expect(arg[STORAGE_KEYS.DEPOSIT_DEFAULT_NETWORKS]).toEqual({
        btc: "arkade",
      });
    });

    it("round-trips: set then get returns the same value", async () => {
      // The mock storage shares state between get/set so this is a real
      // end-to-end check that the read path sees the write path.
      await setDepositDefaultNetwork("btc", "lightning");
      expect(await getDepositDefaultNetwork("btc")).toBe("lightning");

      await setDepositDefaultNetwork("btc", "onchain");
      expect(await getDepositDefaultNetwork("btc")).toBe("onchain");
    });
  });
});
