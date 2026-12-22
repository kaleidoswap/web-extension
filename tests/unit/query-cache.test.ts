import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetForTests,
  fetchAndCache,
  hydrateCache,
  invalidate,
  readCache,
  subscribeCache,
} from "@/lib/runtime/query-cache";
import {
  clearStorage,
  mockSessionStorageGet,
  mockSessionStorageSet,
  mockSessionStorageRemove,
} from "./setup";

const SESSION_PREFIX = "qcache:";

beforeEach(() => {
  __resetForTests();
  clearStorage();
  vi.clearAllMocks();
});

afterEach(() => {
  __resetForTests();
  clearStorage();
});

describe("readCache", () => {
  it("returns null when the key isn't cached", () => {
    expect(readCache("balance:btc", 30_000)).toBeNull();
  });

  it("returns isStale=false when the entry is fresher than staleTimeMs", async () => {
    await fetchAndCache("balance:btc", async () => 1000);
    const out = readCache<number>("balance:btc", 30_000);
    expect(out).not.toBeNull();
    expect(out!.data).toBe(1000);
    expect(out!.isStale).toBe(false);
  });

  it("returns isStale=true once the entry is older than staleTimeMs", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      await fetchAndCache("balance:btc", async () => 500);
      vi.setSystemTime(60_000);
      const out = readCache<number>("balance:btc", 30_000);
      expect(out!.data).toBe(500);
      expect(out!.isStale).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("fetchAndCache", () => {
  it("invokes queryFn on the first call and caches the result", async () => {
    const queryFn = vi.fn(async () => "fresh-data");
    const out = await fetchAndCache("node-info:RGB", queryFn);
    expect(out).toBe("fresh-data");
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(readCache<string>("node-info:RGB", 30_000)!.data).toBe("fresh-data");
  });

  it("dedupes concurrent same-key callers into one underlying RPC", async () => {
    let resolveInner!: (v: number) => void;
    const queryFn = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          resolveInner = resolve;
        }),
    );

    const a = fetchAndCache("balance:onchain:SPARK", queryFn);
    const b = fetchAndCache("balance:onchain:SPARK", queryFn);
    const c = fetchAndCache("balance:onchain:SPARK", queryFn);

    await Promise.resolve();
    expect(queryFn).toHaveBeenCalledTimes(1);

    resolveInner(42);
    const results = await Promise.all([a, b, c]);
    expect(results).toEqual([42, 42, 42]);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("populates the negative cache on rejection and short-circuits within the TTL", async () => {
    // Within the negative-cache TTL (1500ms), subsequent calls must re-throw
    // the same error WITHOUT invoking queryFn — this is the "popup just
    // opened, gateway is hanging" guardrail.
    const err = new Error("upstream 520");
    const queryFn = vi.fn().mockRejectedValueOnce(err).mockResolvedValue("ok");

    await expect(fetchAndCache("balance:btc", queryFn)).rejects.toThrow("upstream 520");
    // Re-throws same error
    await expect(fetchAndCache("balance:btc", queryFn)).rejects.toThrow("upstream 520");
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("clears the negative cache once the TTL elapses", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const queryFn = vi
        .fn()
        .mockRejectedValueOnce(new Error("upstream 520"))
        .mockResolvedValue("recovered");

      await expect(fetchAndCache("balance:btc", queryFn)).rejects.toThrow();
      // Just past the negative-cache TTL — the recent-failure check expires
      // and queryFn fires again. Sized for "popup re-render ~1.5s after a
      // failure should retry".
      vi.setSystemTime(1600);
      const recovered = await fetchAndCache("balance:btc", queryFn);
      expect(recovered).toBe("recovered");
      expect(queryFn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the negative cache when a fresh call succeeds (separate key recovers cleanly)", async () => {
    const failingFn = vi.fn().mockRejectedValue(new Error("failed"));
    await expect(fetchAndCache("balance:a", failingFn)).rejects.toThrow();

    // Different key — should not be affected
    const okFn = vi.fn().mockResolvedValue("ok");
    await expect(fetchAndCache("balance:b", okFn)).resolves.toBe("ok");
  });

  it("persists each successful fetch to chrome.storage.session", async () => {
    await fetchAndCache("node-info:RGB", async () => ({ alias: "node-1" }));
    expect(mockSessionStorageSet).toHaveBeenCalled();
    const lastCall = mockSessionStorageSet.mock.calls.at(-1)![0] as Record<
      string,
      { data: unknown; fetchedAt: number }
    >;
    expect(lastCall[`${SESSION_PREFIX}node-info:RGB`].data).toEqual({
      alias: "node-1",
    });
    expect(typeof lastCall[`${SESSION_PREFIX}node-info:RGB`].fetchedAt).toBe("number");
  });
});

describe("invalidate", () => {
  it("with no argument clears every memory + negative cache entry and the session", async () => {
    await fetchAndCache("balance:btc", async () => 100);
    await fetchAndCache("node-info:RGB", async () => ({ alias: "n" }));

    invalidate();

    expect(readCache("balance:btc", 1)).toBeNull();
    expect(readCache("node-info:RGB", 1)).toBeNull();
    expect(mockSessionStorageRemove).toHaveBeenCalled();
  });

  it("with a prefix drops matching entries, leaves others", async () => {
    await fetchAndCache("balance:btc", async () => 100);
    await fetchAndCache("balance:rgb", async () => 200);
    await fetchAndCache("node-info:RGB", async () => 300);

    invalidate("balance:");

    expect(readCache("balance:btc", 1)).toBeNull();
    expect(readCache("balance:rgb", 1)).toBeNull();
    // Non-matching entry survives
    expect(readCache<number>("node-info:RGB", 1)!.data).toBe(300);
  });

  it("with an exact key drops only that entry", async () => {
    await fetchAndCache("balance:btc", async () => 100);
    await fetchAndCache("balance:rgb", async () => 200);

    invalidate("balance:btc");

    expect(readCache("balance:btc", 1)).toBeNull();
    expect(readCache<number>("balance:rgb", 1)!.data).toBe(200);
  });

  it("drops the negative cache entry for matching keys too", async () => {
    const failing = vi.fn().mockRejectedValue(new Error("upstream 520"));
    await expect(fetchAndCache("balance:btc", failing)).rejects.toThrow();

    // Invalidating the failing key should clear the negative cache,
    // allowing the next call to retry immediately instead of waiting
    // for the TTL to expire.
    invalidate("balance:");

    failing.mockResolvedValueOnce("recovered");
    await expect(fetchAndCache("balance:btc", failing)).resolves.toBe("recovered");
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("issues a session-storage remove for the cleared keys (best-effort)", async () => {
    await fetchAndCache("balance:btc", async () => 100);
    await fetchAndCache("balance:rgb", async () => 200);
    mockSessionStorageRemove.mockClear();

    invalidate("balance:");

    expect(mockSessionStorageRemove).toHaveBeenCalledTimes(1);
    const arg = mockSessionStorageRemove.mock.calls[0][0] as string[];
    expect(arg).toContain(`${SESSION_PREFIX}balance:btc`);
    expect(arg).toContain(`${SESSION_PREFIX}balance:rgb`);
  });
});

describe("hydrateCache", () => {
  it("repopulates the in-memory map from chrome.storage.session", async () => {
    mockSessionStorageGet.mockResolvedValueOnce({
      [`${SESSION_PREFIX}balance:btc`]: { data: 12345, fetchedAt: 1000 },
      [`${SESSION_PREFIX}node-info:RGB`]: { data: { alias: "n" }, fetchedAt: 2000 },
      // Non-qcache key — must be ignored.
      "unrelated:key": { ignore: true },
    });

    await hydrateCache();

    expect(readCache<number>("balance:btc", 1_000_000)!.data).toBe(12345);
    expect(readCache<{ alias: string }>("node-info:RGB", 1_000_000)!.data).toEqual({
      alias: "n",
    });
  });

  it("skips entries with the wrong shape (defensive)", async () => {
    mockSessionStorageGet.mockResolvedValueOnce({
      [`${SESSION_PREFIX}good`]: { data: 1, fetchedAt: 1000 },
      [`${SESSION_PREFIX}wrong-shape`]: { malformed: true },
      [`${SESSION_PREFIX}missing-ts`]: { data: 1 },
    });
    await hydrateCache();
    expect(readCache<number>("good", 1_000_000)!.data).toBe(1);
    expect(readCache("wrong-shape", 1_000_000)).toBeNull();
    expect(readCache("missing-ts", 1_000_000)).toBeNull();
  });

  it("is idempotent across multiple concurrent calls (in-flight promise reused)", async () => {
    mockSessionStorageGet.mockResolvedValue({
      [`${SESSION_PREFIX}balance:btc`]: { data: 1, fetchedAt: 1000 },
    });

    await Promise.all([hydrateCache(), hydrateCache(), hydrateCache()]);
    // Single hydration → single storage read.
    expect(mockSessionStorageGet).toHaveBeenCalledTimes(1);
  });

  it("returns immediately after the first successful hydration", async () => {
    mockSessionStorageGet.mockResolvedValueOnce({});
    await hydrateCache();
    mockSessionStorageGet.mockClear();

    await hydrateCache();
    expect(mockSessionStorageGet).not.toHaveBeenCalled();
  });

  it("does not overwrite an entry that's already in memory (e.g. mid-fetch)", async () => {
    // Seed via fetchAndCache first
    await fetchAndCache("balance:btc", async () => 99);
    // Then session has a stale value for the same key
    mockSessionStorageGet.mockResolvedValueOnce({
      [`${SESSION_PREFIX}balance:btc`]: { data: 11, fetchedAt: 1 },
    });

    await hydrateCache();
    expect(readCache<number>("balance:btc", 1_000_000)!.data).toBe(99);
  });

  it("silently tolerates session-storage failure", async () => {
    mockSessionStorageGet.mockRejectedValueOnce(new Error("storage offline"));
    await expect(hydrateCache()).resolves.toBeUndefined();
  });
});

it("does not let an invalidated response overwrite a newer result", async () => {
  let resolveOld!: (value: number) => void;
  const old = fetchAndCache(
    "race",
    () =>
      new Promise<number>((resolve) => {
        resolveOld = resolve;
      }),
  );
  await Promise.resolve();
  invalidate("race");
  await fetchAndCache("race", async () => 2);
  resolveOld(1);
  await old;
  expect(readCache<number>("race", 30_000)?.data).toBe(2);
  expect(mockSessionStorageSet).not.toHaveBeenCalledWith(
    expect.objectContaining({
      "qcache:race": expect.objectContaining({ data: 1 }),
    }),
  );
});

it("does not cache a failure from an invalidated request", async () => {
  let rejectOld!: (error: Error) => void;
  const old = fetchAndCache(
    "race",
    () =>
      new Promise<number>((_, reject) => {
        rejectOld = reject;
      }),
  );
  await Promise.resolve();
  invalidate("race");
  rejectOld(new Error("old failure"));
  await expect(old).rejects.toThrow("old failure");
  await expect(fetchAndCache("race", async () => 2)).resolves.toBe(2);
});

it("preserves a replacement request's deduplication when an old request finishes", async () => {
  let finishOld!: (value: number) => void;
  let finishNew!: (value: number) => void;
  const old = fetchAndCache(
    "race",
    () =>
      new Promise<number>((resolve) => {
        finishOld = resolve;
      }),
  );
  await Promise.resolve();
  invalidate("race");
  const replacement = fetchAndCache(
    "race",
    () =>
      new Promise<number>((resolve) => {
        finishNew = resolve;
      }),
  );
  await Promise.resolve();
  finishOld(1);
  await old;
  const unexpectedQuery = vi.fn(async () => 3);
  const sibling = fetchAndCache("race", unexpectedQuery);
  finishNew(2);
  expect(await replacement).toBe(2);
  expect(await sibling).toBe(2);
  expect(unexpectedQuery).not.toHaveBeenCalled();
});

describe("subscribeCache & cross-view session sync", () => {
  type StorageChangeListener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => void;

  let storageListeners: Set<StorageChangeListener>;

  beforeEach(() => {
    storageListeners = new Set();
    const storage = chrome.storage as unknown as {
      onChanged?: {
        addListener: (fn: StorageChangeListener) => void;
        removeListener: (fn: StorageChangeListener) => void;
      };
    };
    storage.onChanged = {
      addListener: (fn) => storageListeners.add(fn),
      removeListener: (fn) => storageListeners.delete(fn),
    };
  });

  afterEach(() => {
    __resetForTests();
    const storage = chrome.storage as unknown as { onChanged?: unknown };
    delete storage.onChanged;
  });

  function emitStorageChange(
    changes: Record<string, chrome.storage.StorageChange>,
    areaName = "session",
  ) {
    for (const listener of Array.from(storageListeners)) {
      listener(changes, areaName);
    }
  }

  it("notifies subscribers on fetchAndCache writes and local invalidation", async () => {
    const received: Array<{ data: number; fetchedAt: number } | null> = [];
    const unsubscribe = subscribeCache<number>("balance:onchain:ARKADE", (entry) => {
      received.push(entry);
    });

    await fetchAndCache("balance:onchain:ARKADE", async () => 50_000);
    expect(received).toHaveLength(1);
    expect(received[0]?.data).toBe(50_000);

    invalidate("balance:");
    expect(received).toHaveLength(2);
    expect(received[1]).toBeNull();

    unsubscribe();
    await fetchAndCache("balance:onchain:ARKADE", async () => 60_000);
    expect(received).toHaveLength(2);
  });

  it("propagates fresher chrome.storage.session updates from another extension view", async () => {
    const received: Array<{ data: number; fetchedAt: number } | null> = [];
    subscribeCache<number>("balance:onchain:SPARK", (entry) => {
      received.push(entry);
    });

    // Simulate another view (e.g. full tab) writing a newer balance into session storage
    const newerTs = Date.now() + 5_000;
    emitStorageChange({
      [`${SESSION_PREFIX}balance:onchain:SPARK`]: {
        oldValue: undefined,
        newValue: { data: 99_000, fetchedAt: newerTs },
      },
    });

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({ data: 99_000, fetchedAt: newerTs });
    expect(readCache<number>("balance:onchain:SPARK", 30_000)?.data).toBe(99_000);

    // Older/stale write from another view must be ignored
    emitStorageChange({
      [`${SESSION_PREFIX}balance:onchain:SPARK`]: {
        oldValue: { data: 99_000, fetchedAt: newerTs },
        newValue: { data: 10_000, fetchedAt: newerTs - 1_000 },
      },
    });
    expect(received).toHaveLength(1);
    expect(readCache<number>("balance:onchain:SPARK", 30_000)?.data).toBe(99_000);

    // Non-session area changes and non-qcache keys must be ignored
    emitStorageChange(
      {
        [`${SESSION_PREFIX}balance:onchain:SPARK`]: {
          oldValue: undefined,
          newValue: { data: 1, fetchedAt: newerTs + 10_000 },
        },
      },
      "local",
    );
    expect(received).toHaveLength(1);
  });

  it("drops cached entry and notifies null when another view removes a session key", async () => {
    await fetchAndCache("balance:onchain:RGB_L1", async () => 12_345);
    const received: Array<{ data: number; fetchedAt: number } | null> = [];
    subscribeCache<number>("balance:onchain:RGB_L1", (entry) => {
      received.push(entry);
    });

    emitStorageChange({
      [`${SESSION_PREFIX}balance:onchain:RGB_L1`]: {
        oldValue: { data: 12_345, fetchedAt: Date.now() },
        newValue: undefined,
      },
    });

    expect(readCache("balance:onchain:RGB_L1", 30_000)).toBeNull();
    expect(received).toEqual([null]);
  });
});
