import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const verifyPasswordArgon2Mock = vi.fn();

vi.mock("@/lib/wallet/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/wallet/crypto")>();
  return {
    ...actual,
    verifyPasswordArgon2: (...args: unknown[]) => verifyPasswordArgon2Mock(...args),
  };
});

import {
  PasswordBackoffError,
  readPasswordBackoffState,
  resetPasswordBackoff,
  verifyPasswordWithBackoff,
} from "@/lib/wallet/password-throttle";

describe("password attempt backoff (#328)", () => {
  const store: Record<string, unknown> = {};

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
    for (const key of Object.keys(store)) delete store[key];
    verifyPasswordArgon2Mock.mockReset();

    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const k of list) {
              if (k in store) out[k] = store[k];
            }
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(store, items);
          }),
        },
      },
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows 5 free failures, triggers exponential backoff on the 6th, and blocks before Argon2id", async () => {
    verifyPasswordArgon2Mock.mockResolvedValue(false);

    for (let i = 1; i <= 5; i++) {
      await expect(verifyPasswordWithBackoff("wrong", "hash", "salt")).resolves.toBe(false);
      const state = await readPasswordBackoffState();
      expect(state.failures).toBe(i);
      expect(state.lockedUntil).toBe(0);
    }

    // 6th consecutive wrong password arms a 1s backoff
    await expect(verifyPasswordWithBackoff("wrong", "hash", "salt")).resolves.toBe(false);
    const sixth = await readPasswordBackoffState();
    expect(sixth.failures).toBe(6);
    expect(sixth.lockedUntil).toBe(Date.now() + 1000);
    expect(verifyPasswordArgon2Mock).toHaveBeenCalledTimes(6);

    // Calling again during backoff throws BEFORE calling Argon2id
    await expect(verifyPasswordWithBackoff("correct", "hash", "salt")).rejects.toBeInstanceOf(
      PasswordBackoffError,
    );
    expect(verifyPasswordArgon2Mock).toHaveBeenCalledTimes(6);

    // After 1s, the 7th wrong password arms a 2s backoff
    vi.advanceTimersByTime(1001);
    await expect(verifyPasswordWithBackoff("wrong", "hash", "salt")).resolves.toBe(false);
    const seventh = await readPasswordBackoffState();
    expect(seventh.failures).toBe(7);
    expect(seventh.lockedUntil).toBe(Date.now() + 2000);
  });

  it("resets the persisted counter on a correct password", async () => {
    verifyPasswordArgon2Mock.mockResolvedValue(false);
    for (let i = 0; i < 6; i++) {
      await verifyPasswordWithBackoff("wrong", "hash", "salt");
    }
    vi.advanceTimersByTime(1001);

    verifyPasswordArgon2Mock.mockResolvedValue(true);
    await expect(verifyPasswordWithBackoff("right", "hash", "salt")).resolves.toBe(true);

    const state = await readPasswordBackoffState();
    expect(state).toEqual({ failures: 0, lockedUntil: 0 });
    expect(store[STORAGE_KEYS.UNLOCK_THROTTLE]).toEqual({ failures: 0, lockedUntil: 0 });
  });

  it("caps the backoff delay at 30 seconds", async () => {
    verifyPasswordArgon2Mock.mockResolvedValue(false);
    await resetPasswordBackoff();
    for (let i = 0; i < 12; i++) {
      await verifyPasswordWithBackoff("wrong", "hash", "salt");
      vi.advanceTimersByTime(31_000);
    }
    await verifyPasswordWithBackoff("wrong", "hash", "salt");
    const state = await readPasswordBackoffState();
    expect(state.lockedUntil - Date.now()).toBe(30_000);
  });
});
