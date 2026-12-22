import { beforeEach, describe, expect, it, vi } from "vitest";

import { disconnectProtocolWithStorage } from "@/background/protocol-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

const protocolManager = {
  disconnect: vi.fn().mockResolvedValue(undefined),
} as never as Parameters<typeof disconnectProtocolWithStorage>[0]["protocolManager"];

async function stored(key: "spark" | "arkade") {
  return (await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS))[STORAGE_KEYS.PROTOCOLS][key];
}

describe("disconnecting an optional account", () => {
  beforeEach(() => {
    clearStorage();
    seedStorage({
      [STORAGE_KEYS.PROTOCOLS]: {
        spark: { connected: true, network: "regtest" },
        arkade: { connected: true, network: "signet" },
      },
    });
  });

  it("turns Spark off until the user turns it back on", async () => {
    await disconnectProtocolWithStorage({ protocolManager, protocol: "SPARK" });
    expect(await stored("spark")).toMatchObject({ connected: false, enabled: false });
  });

  it("only pauses Arkade, so its VTXOs and lockups are maintained at the next unlock", async () => {
    await disconnectProtocolWithStorage({ protocolManager, protocol: "ARKADE" });
    const arkade = await stored("arkade");
    expect(arkade.connected).toBe(false);
    expect(arkade.enabled).not.toBe(false);
  });
});
