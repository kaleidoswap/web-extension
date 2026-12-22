import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

describe("scheduleProtocolRetry", () => {
  beforeEach(() => {
    clearStorage();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function runRetry(protocol: "SPARK" | "ARKADE") {
    const { scheduleProtocolRetry } = await import("@/background/accounts");
    const connect = vi.fn().mockResolvedValue(undefined);
    let job: Promise<void> | undefined;
    scheduleProtocolRetry({
      protocolManager: {
        connect,
        getAdapter: () => ({ isConnected: () => false }),
      } as never,
      protocol,
      config: {} as never,
      walletMnemonic: "unlocked",
      buildWalletStatePayload: () => ({}) as never,
      broadcastWalletStateChanged: vi.fn(),
      trackInFlight: (p) => {
        job = p;
      },
    });
    await vi.runOnlyPendingTimersAsync();
    await job;
    return connect;
  }

  it("does not reconnect an account the user turned off", async () => {
    seedStorage({ [STORAGE_KEYS.PROTOCOLS]: { spark: { enabled: false } } });
    expect(await runRetry("SPARK")).not.toHaveBeenCalled();
  });

  it("reconnects an account that is still on", async () => {
    seedStorage({ [STORAGE_KEYS.PROTOCOLS]: { arkade: { connected: false } } });
    expect(await runRetry("ARKADE")).toHaveBeenCalledWith("ARKADE", {});
  });
});
