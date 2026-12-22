import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  beginLiquidSyncWarningSession,
  invalidateLiquidSyncWarningSession,
} from "@/background/liquid-sync-warning";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const warning = {
  code: "LIQUID_WATERFALLS_FALLBACK",
  message: "untrusted message is replaced",
  details: { cause: "must never persist" },
};

describe("Liquid sync warning sessions", () => {
  beforeEach(async () => {
    await invalidateLiquidSyncWarningSession();
  });

  it("ignores delayed callbacks from an obsolete connection", async () => {
    const oldCallback = await beginLiquidSyncWarningSession();
    const currentCallback = await beginLiquidSyncWarningSession();

    oldCallback(warning);
    await Promise.resolve();
    expect((await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING))[STORAGE_KEYS.LIQUID_SYNC_WARNING]).toBeUndefined();

    currentCallback(warning);
    await vi.waitFor(async () => {
      const stored = (await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING))[STORAGE_KEYS.LIQUID_SYNC_WARNING];
      expect(stored).toMatchObject({
        code: "LIQUID_WATERFALLS_FALLBACK",
        message: "Liquid Waterfalls failed; using standard Esplora fallback.",
      });
      expect(stored.details).toBeUndefined();
    });
  });

  it("invalidates retained callbacks and clears warning state on disconnect", async () => {
    const callback = await beginLiquidSyncWarningSession();
    callback(warning);
    await vi.waitFor(async () => {
      expect((await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING))[STORAGE_KEYS.LIQUID_SYNC_WARNING]).toBeDefined();
    });

    await invalidateLiquidSyncWarningSession();
    callback(warning);
    await Promise.resolve();

    expect((await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING))[STORAGE_KEYS.LIQUID_SYNC_WARNING]).toBeUndefined();
  });

  it("serializes an obsolete in-flight write before clearing and starting the next session", async () => {
    const realSet = chrome.storage.local.set.bind(chrome.storage.local);
    let releaseFirstWrite!: () => void;
    const firstWriteBlocked = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    const setSpy = vi.spyOn(chrome.storage.local, "set").mockImplementationOnce(async (items) => {
      await firstWriteBlocked;
      await realSet(items);
    });
    const callsBeforeTest = setSpy.mock.calls.length;

    const oldCallback = await beginLiquidSyncWarningSession();
    oldCallback(warning);

    // With a serialized storage queue, the next session cannot clear state or
    // publish its callback until the obsolete write has settled.
    const currentReady = beginLiquidSyncWarningSession().then((currentCallback) => {
      currentCallback(warning);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseFirstWrite();
    await currentReady;

    await vi.waitFor(async () => {
      expect(setSpy).toHaveBeenCalledTimes(callsBeforeTest + 2);
      const stored = (await chrome.storage.local.get(STORAGE_KEYS.LIQUID_SYNC_WARNING))[
        STORAGE_KEYS.LIQUID_SYNC_WARNING
      ];
      expect(stored?.code).toBe("LIQUID_WATERFALLS_FALLBACK");
    });
  });
});
