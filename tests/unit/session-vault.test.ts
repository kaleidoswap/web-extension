import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  clearStorage,
  mockSessionStorageRemove,
  mockSessionStorageSet,
  mockStorageSet,
} from "./setup";
import * as sessionModule from "@/background/session";

// Re-import the module with cleared module-level state to simulate a service
// worker cold start (in-memory secret gone; IndexedDB + session storage persist
// because they live in globals installed by the test setup / fake-indexeddb).
async function freshSession(): Promise<typeof import("@/background/session")> {
  vi.resetModules();
  return import("@/background/session");
}

describe("session vault", () => {
  beforeEach(async () => {
    clearStorage();
    await sessionModule.clearWalletSession();
    mockSessionStorageSet.mockClear();
  });

  it("persists only ciphertext — never the plaintext mnemonic", async () => {
    await sessionModule.cacheSession({
      mnemonic: "alpha bravo charlie",
      nostrIdentitySecret: null,
    });

    const written = Object.assign({}, ...mockSessionStorageSet.mock.calls.map((c) => c[0]));
    expect(written).toHaveProperty("session_mnemonic_ct");
    expect(written).not.toHaveProperty("session_mnemonic"); // legacy plaintext key
    expect(JSON.stringify(written)).not.toContain("alpha bravo charlie");
  });

  it("hydrates both secrets after a simulated SW restart", async () => {
    await sessionModule.cacheSession({
      mnemonic: "alpha bravo",
      nostrIdentitySecret: "nsec1imported",
    });

    const fresh = await freshSession();
    expect(fresh.getWalletMnemonic()).toBeNull(); // cold start, not yet hydrated
    await fresh.ensureSessionHydrated();
    expect(fresh.getWalletMnemonic()).toBe("alpha bravo");
    expect(fresh.getNostrIdentitySecret()).toBe("nsec1imported");
  });

  it("keeps a removed Nostr account removed across a simulated SW restart", async () => {
    await sessionModule.cacheSession({ mnemonic: "alpha bravo", nostrIdentityRemoved: true });
    expect(sessionModule.isNostrIdentityRemovedInSession()).toBe(true);

    const fresh = await freshSession();
    await fresh.ensureSessionHydrated();
    expect(fresh.isNostrIdentityRemovedInSession()).toBe(true);

    await fresh.clearWalletSession();
    expect(fresh.isNostrIdentityRemovedInSession()).toBe(false);
  });

  it("clear wipes memory, ciphertext, and the IDB wrap key", async () => {
    await sessionModule.cacheSession({ mnemonic: "to be cleared" });
    await sessionModule.clearWalletSession();
    expect(sessionModule.getWalletMnemonic()).toBeNull();

    const fresh = await freshSession();
    await fresh.ensureSessionHydrated();
    expect(fresh.getWalletMnemonic()).toBeNull();
  });

  it("honors a durable lock even when both cache deletions fail", async () => {
    await sessionModule.cacheSession({ mnemonic: "session fixture" });
    const deletion = vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementationOnce(() => {
      throw new Error("key store unavailable");
    });
    mockSessionStorageRemove.mockRejectedValueOnce(new Error("session storage unavailable"));

    try {
      await expect(sessionModule.clearWalletSession()).resolves.toBeUndefined();
      await expect(chrome.storage.local.get(STORAGE_KEYS.WALLET_SESSION_LOCKED)).resolves.toEqual({
        [STORAGE_KEYS.WALLET_SESSION_LOCKED]: true,
      });
      const fresh = await freshSession();
      await fresh.ensureSessionHydrated();
      expect(fresh.getWalletMnemonic()).toBeNull();
      expect(fresh.getNostrIdentitySecret()).toBeNull();
      expect(fresh.getWalletSessionAuthorizationId()).toBeNull();
    } finally {
      deletion.mockRestore();
    }
  });

  it("reports an unpersisted lock while keeping the current worker locked", async () => {
    await sessionModule.cacheSession({ mnemonic: "session fixture" });
    const deletion = vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementationOnce(() => {
      throw new Error("key store unavailable");
    });
    mockSessionStorageRemove.mockRejectedValueOnce(new Error("session storage unavailable"));
    mockStorageSet.mockRejectedValueOnce(new Error("local storage unavailable"));

    try {
      await expect(sessionModule.clearWalletSession()).rejects.toThrow("durably revoke");
      await sessionModule.ensureSessionHydrated();
      expect(sessionModule.getWalletMnemonic()).toBeNull();
      await expect(sessionModule.clearWalletSession()).resolves.toBeUndefined();
      const fresh = await freshSession();
      await fresh.ensureSessionHydrated();
      expect(fresh.getWalletMnemonic()).toBeNull();
    } finally {
      deletion.mockRestore();
    }
  });

  it("ensureSessionHydrated is idempotent under concurrent callers", async () => {
    await sessionModule.cacheSession({ mnemonic: "concurrent" });
    const fresh = await freshSession();
    await Promise.all([
      fresh.ensureSessionHydrated(),
      fresh.ensureSessionHydrated(),
      fresh.ensureSessionHydrated(),
    ]);
    expect(fresh.getWalletMnemonic()).toBe("concurrent");
  });

  it("fails closed on a corrupt ciphertext blob", async () => {
    await sessionModule.cacheSession({ mnemonic: "valid" });
    await chrome.storage.session.set({ session_mnemonic_ct: { iv: "00", ciphertext: "zzzz" } });

    const fresh = await freshSession();
    await fresh.ensureSessionHydrated();
    expect(fresh.getWalletMnemonic()).toBeNull();
  });

  it("does not restore secrets when the session is cleared mid-cache", async () => {
    const pending = sessionModule.cacheSession({ mnemonic: "racing unlock" });
    await sessionModule.clearWalletSession();

    expect(await pending).toBe(false);
    expect(sessionModule.getWalletMnemonic()).toBeNull();
    expect(sessionModule.getNostrIdentitySecret()).toBeNull();
    const fresh = await freshSession();
    await fresh.ensureSessionHydrated();
    expect(fresh.getWalletMnemonic()).toBeNull();
  });

  it("aborts and clears when the caller's lifecycle goes stale mid-cache", async () => {
    let current = true;
    const pending = sessionModule.cacheSession({ mnemonic: "stale unlock" }, () => current);
    current = false;

    expect(await pending).toBe(false);
    expect(sessionModule.getWalletMnemonic()).toBeNull();
    const fresh = await freshSession();
    await fresh.ensureSessionHydrated();
    expect(fresh.getWalletMnemonic()).toBeNull();
  });

  it("lets a newer cache win over an older in-flight one", async () => {
    const older = sessionModule.cacheSession({ mnemonic: "older" }, () => false);
    const newer = sessionModule.cacheSession({ mnemonic: "newer" });

    expect(await older).toBe(false);
    expect(await newer).toBe(true);
    expect(sessionModule.getWalletMnemonic()).toBe("newer");
  });

  it("counts cache attempts so lock teardown can detect a fresh unlock", async () => {
    const before = sessionModule.getSessionCacheEpoch();
    await sessionModule.cacheSession({ mnemonic: "epoch" });
    await sessionModule.clearWalletSession();
    expect(sessionModule.getSessionCacheEpoch()).toBe(before + 1);
  });
});
