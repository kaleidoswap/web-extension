import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  mnemonic: null as string | null,
  cacheEpoch: 0,
}));

vi.mock("@/background/session", () => ({
  clearWalletSession: vi.fn(async () => {
    session.mnemonic = null;
  }),
  ensureSessionHydrated: vi.fn().mockResolvedValue(undefined),
  getSessionCacheEpoch: vi.fn(() => session.cacheEpoch),
  invalidateWalletSessionAuthorization: vi.fn(),
  getWalletMnemonic: vi.fn(() => session.mnemonic),
  resetUnlockFailures: vi.fn(),
  setUnlockingInProgress: vi.fn(),
}));
vi.mock("@/background/wallet-state", () => ({ broadcastWalletStateChanged: vi.fn() }));
vi.mock("@/background/liquid-sync-warning", () => ({
  invalidateLiquidSyncWarningSession: vi.fn(),
}));
vi.mock("@/background/arkade-vtxo-lifecycle", () => ({ stopVtxoLifecycleAlarm: vi.fn() }));
vi.mock("@/background/bark-lifecycle", () => ({ stopBarkLifecycleAlarm: vi.fn() }));
vi.mock("@/background/spark-deposit-sweep", () => ({ stopSparkDepositSweepAlarm: vi.fn() }));
vi.mock("@/protocols/nostr/nip46", () => ({ nip46Suspend: vi.fn(), nip46Disconnect: vi.fn() }));
vi.mock("@/protocols/nostr/nwc", () => ({
  nwcCloseAll: vi.fn(),
  nwcDisconnect: vi.fn(),
  nwcGetConnections: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/background/lightning-nwc", () => ({
  lightningNwcService: { disconnect: vi.fn() },
}));
vi.mock("@/background/lightning-lnd", () => ({
  lightningLndService: { disconnect: vi.fn() },
}));
vi.mock("@/lib/log", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), clear: vi.fn() },
}));

import { createWalletLifecycle } from "@/background/wallet-lifecycle";
import { lightningLndService } from "@/background/lightning-lnd";
import { clearWalletSession } from "@/background/session";
import { nip46Suspend, nip46Disconnect } from "@/protocols/nostr/nip46";
import { nwcCloseAll, nwcDisconnect, nwcGetConnections } from "@/protocols/nostr/nwc";

function setup() {
  const disconnectAll = vi.fn().mockResolvedValue(undefined);
  const lifecycle = createWalletLifecycle({
    protocolManager: { disconnectAll },
    ensureInitialized: vi.fn().mockResolvedValue(undefined),
    buildWalletStatePayload: vi.fn(() => ({ walletStatus: "connected" }) as never),
    clearConfiguredState: vi.fn(),
  });
  return { lifecycle, disconnectAll };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("wallet lock vs in-flight unlock", () => {
  beforeEach(() => {
    session.mnemonic = null;
    session.cacheEpoch = 0;
    vi.mocked(clearWalletSession).mockClear();
    Object.assign(chrome, { alarms: { clear: vi.fn().mockResolvedValue(true) } });
  });

  it("re-tears down after a stale unlock settles even if it left a mnemonic behind", async () => {
    const { lifecycle } = setup();
    const unlock = deferred();
    lifecycle.trackWalletLifecycle(lifecycle.generation, unlock.promise);

    await lifecycle.lockWalletRuntime();
    expect(clearWalletSession).toHaveBeenCalledTimes(1);

    session.mnemonic = "restored by stale unlock";
    unlock.resolve();
    await vi.waitFor(() => expect(clearWalletSession).toHaveBeenCalledTimes(2));
    expect(session.mnemonic).toBeNull();
  });

  it("keeps a fresh unlock that cached a session after the lock", async () => {
    const { lifecycle } = setup();
    const unlock = deferred();
    lifecycle.trackWalletLifecycle(lifecycle.generation, unlock.promise);

    await lifecycle.lockWalletRuntime();
    session.cacheEpoch += 1;
    session.mnemonic = "fresh unlock";
    unlock.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(clearWalletSession).toHaveBeenCalledTimes(1);
    expect(session.mnemonic).toBe("fresh unlock");
  });
});

describe("remote wallet connections across lock and reset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(nwcGetConnections).mockResolvedValue([{ pubkey: "svc" }] as never);
    Object.assign(chrome, { alarms: { clear: vi.fn().mockResolvedValue(true) } });
  });

  it("lock closes NWC and suspends NIP-46 without forgetting them", async () => {
    const { lifecycle } = setup();

    await lifecycle.lockWalletRuntime();

    expect(nwcCloseAll).toHaveBeenCalled();
    expect(nip46Suspend).toHaveBeenCalled();
    expect(nwcDisconnect).not.toHaveBeenCalled();
    expect(nip46Disconnect).not.toHaveBeenCalled();
  });

  it("lock and reset drop the live LND credentials", async () => {
    const { lifecycle } = setup();

    await lifecycle.lockWalletRuntime();
    expect(lightningLndService.disconnect).toHaveBeenCalledExactlyOnceWith({ forget: false });

    vi.mocked(lightningLndService.disconnect).mockClear();
    await lifecycle.resetWalletLifecycle();
    await vi.waitFor(() => expect(lightningLndService.disconnect).toHaveBeenCalled());
  });

  it("reset forgets saved NWC connections and the NIP-46 session", async () => {
    const { lifecycle } = setup();

    await lifecycle.resetWalletLifecycle();

    await vi.waitFor(() => expect(nwcDisconnect).toHaveBeenCalledWith("svc"));
    expect(nip46Disconnect).toHaveBeenCalled();
  });
});

describe("wallet reset", () => {
  beforeEach(() => {
    Object.assign(chrome, { alarms: { clear: vi.fn().mockResolvedValue(true) } });
  });

  it("wipes the wallet stores after teardown and stays in progress until they are gone", async () => {
    const order: string[] = [];
    const disconnectAll = vi.fn(async () => {
      order.push("teardown");
    });
    const wipe = deferred();
    const wipeWalletStores = vi.fn(async () => {
      order.push("wipe");
      await wipe.promise;
    });
    const lifecycle = createWalletLifecycle({
      protocolManager: { disconnectAll },
      ensureInitialized: vi.fn().mockResolvedValue(undefined),
      buildWalletStatePayload: vi.fn(() => ({ walletStatus: "connected" }) as never),
      clearConfiguredState: vi.fn(),
      wipeWalletStores,
    });

    await lifecycle.resetWalletLifecycle();
    await vi.waitFor(() => expect(wipeWalletStores).toHaveBeenCalledOnce());
    expect(order.at(-1)).toBe("wipe");
    expect(order.slice(0, -1).every((step) => step === "teardown")).toBe(true);
    expect(lifecycle.resetInProgress).toBe(true);

    wipe.resolve();
    await vi.waitFor(() => expect(lifecycle.resetInProgress).toBe(false));
  });

  function withWipe(wipeWalletStores: () => Promise<unknown>) {
    return createWalletLifecycle({
      protocolManager: { disconnectAll: vi.fn().mockResolvedValue(undefined) },
      ensureInitialized: vi.fn().mockResolvedValue(undefined),
      buildWalletStatePayload: vi.fn(() => ({ walletStatus: "connected" }) as never),
      clearConfiguredState: vi.fn(),
      wipeWalletStores,
    });
  }

  it("still wipes the stores when persisting session revocation fails", async () => {
    vi.mocked(clearWalletSession).mockRejectedValueOnce(new Error("storage unavailable"));
    const wipe = vi.fn().mockResolvedValue(undefined);
    const lifecycle = withWipe(wipe);
    await lifecycle.resetWalletLifecycle();
    await vi.waitFor(() => expect(wipe).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(lifecycle.resetInProgress).toBe(false));
    expect(lifecycle.resetFailed).toBe(false);
  });

  it("returns locked state when persisting session revocation fails", async () => {
    vi.mocked(clearWalletSession).mockImplementationOnce(async () => {
      session.mnemonic = null;
      throw new Error("storage unavailable");
    });
    const { lifecycle } = setup();
    await expect(lifecycle.lockWalletRuntime()).resolves.toMatchObject({ walletStatus: "locked" });
    expect(session.mnemonic).toBeNull();
  });

  it("stays in progress and reports failure when the stores cannot be deleted", async () => {
    vi.useFakeTimers();
    try {
      let fail = true;
      const wipeWalletStores = vi.fn(async () => {
        if (fail) throw new Error("blocked");
      });
      const lifecycle = withWipe(wipeWalletStores);

      await lifecycle.resetWalletLifecycle();
      await vi.runAllTimersAsync();
      expect(wipeWalletStores).toHaveBeenCalledTimes(3);
      expect(lifecycle.resetFailed).toBe(true);
      expect(lifecycle.resetInProgress).toBe(true);

      expect(await lifecycle.retryFailedStoreWipe()).toBe(false);
      expect(lifecycle.resetInProgress).toBe(true);

      fail = false;
      expect(await lifecycle.retryFailedStoreWipe()).toBe(true);
      expect(lifecycle.resetFailed).toBe(false);
      expect(lifecycle.resetInProgress).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finishes a recorded store wipe at startup and leaves stores alone otherwise", async () => {
    const wipeWalletStores = vi.fn().mockResolvedValue(undefined);

    await withWipe(wipeWalletStores).wipeOrphanedWalletStores(async () => false);
    await withWipe(wipeWalletStores).wipeOrphanedWalletStores(async () => {
      throw new Error("unreadable");
    });
    expect(wipeWalletStores).not.toHaveBeenCalled();

    const lifecycle = withWipe(wipeWalletStores);
    const check = lifecycle.wipeOrphanedWalletStores(async () => true);
    expect(lifecycle.resetInProgress).toBe(true);
    await check;
    expect(wipeWalletStores).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(lifecycle.resetInProgress).toBe(false));
  });
});
