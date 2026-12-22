import { describe, expect, it } from "vitest";
import { updateStoredProtocols } from "@/background/stored-protocols";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

describe("updateStoredProtocols", () => {
  it("keeps both of two concurrent updates", async () => {
    await chrome.storage.local.set({ [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "signet" } } });

    await Promise.all([
      updateStoredProtocols((p) => {
        p.spark = { ...(p.spark ?? {}), enabled: true };
      }),
      updateStoredProtocols((p) => {
        p.rgbL1 = { ...(p.rgbL1 ?? {}), vssStoreId: "store" };
      }),
    ]);

    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    expect(stored[STORAGE_KEYS.PROTOCOLS]).toEqual({
      rgbL1: { network: "signet", vssStoreId: "store" },
      spark: { enabled: true },
    });
  });

  it("keeps serving updates after one throws", async () => {
    await expect(
      updateStoredProtocols(() => {
        throw new Error("bad");
      }),
    ).rejects.toThrow("bad");
    const next = await updateStoredProtocols((p) => {
      p.arkade = { enabled: true };
    });
    expect(next.arkade).toEqual({ enabled: true });
  });
});
