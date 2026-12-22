/**
 * Query cache for protocol balance/info reads.
 *
 * Two layers:
 *   L1 — in-memory Map<string, CacheEntry> (fastest, dedupes in-flight requests)
 *   L2 — chrome.storage.session (survives popup close/reopen during a browser session)
 *
 * Stored data is just balances and node info — sensitive but not secret. We
 * intentionally avoid chrome.storage.local so values do not survive a browser
 * restart. The mnemonic and password hash live elsewhere with stronger
 * protection.
 *
 * Default behaviour is stale-while-revalidate: callers receive the cached
 * value immediately, the cache returns "stale" so the caller can refetch
 * in the background. fetchAndCache always requests fresh data (with deduplication).
 */
const SESSION_PREFIX = "qcache:";

export interface CacheEntry<T = unknown> {
  data: T;
  fetchedAt: number;
}

interface InternalEntry<T = unknown> extends CacheEntry<T> {
  promise?: Promise<T>;
}

const memory = new Map<string, InternalEntry>();

/**
 * Negative-cache: when a query rejects, hold the error for a short window so
 * a re-render or sibling component doesn't immediately re-fire the same call
 * and stall the popup again. Only cleared by `invalidate()` or expiry.
 *
 * Sized for "popup just opened, Spark gateway is hanging" — we want callers
 * within the same render burst to share the failure, but a manual user
 * refetch ~1 second later should retry.
 */
const NEGATIVE_CACHE_TTL_MS = 1500;
const negativeCache = new Map<string, { error: unknown; failedAt: number }>();
type CacheListener = (entry: CacheEntry | null) => void;
const listeners = new Map<string, Set<CacheListener>>();
let hydrated = false;
let hydrationPromise: Promise<void> | null = null;
let storageSyncRegistered = false;

function notifyListeners(key: string, entry: CacheEntry | null): void {
  const subs = listeners.get(key);
  if (!subs || subs.size === 0) return;
  for (const listener of Array.from(subs)) {
    try {
      listener(entry);
    } catch {
      /* isolate subscriber errors */
    }
  }
}

function onSessionStorageChanged(
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
): void {
  if (areaName !== "session") return;
  for (const [storageKey, change] of Object.entries(changes)) {
    if (!storageKey.startsWith(SESSION_PREFIX)) continue;
    const key = storageKey.slice(SESSION_PREFIX.length);
    if (change.newValue === undefined) {
      memory.delete(key);
      negativeCache.delete(key);
      notifyListeners(key, null);
      continue;
    }
    const next = change.newValue as CacheEntry | undefined;
    if (
      !next ||
      typeof next !== "object" ||
      !("data" in next) ||
      typeof next.fetchedAt !== "number"
    ) {
      continue;
    }
    const current = memory.get(key);
    if (current && current.fetchedAt >= next.fetchedAt) continue;
    const updated: InternalEntry = { data: next.data, fetchedAt: next.fetchedAt };
    memory.set(key, updated);
    negativeCache.delete(key);
    notifyListeners(key, { data: next.data, fetchedAt: next.fetchedAt });
  }
}

function ensureStorageSync(): void {
  if (storageSyncRegistered) return;
  if (typeof chrome === "undefined" || !chrome.storage?.onChanged?.addListener) return;
  storageSyncRegistered = true;
  chrome.storage.onChanged.addListener(onSessionStorageChanged);
}

/**
 * Subscribe to updates and invalidations for a cache key — including updates
 * persisted to chrome.storage.session by other open extension views (side panel,
 * full tab, popup) so every view converges on the same balance.
 */
export function subscribeCache<T>(
  key: string,
  listener: (entry: CacheEntry<T> | null) => void,
): () => void {
  ensureStorageSync();
  let subs = listeners.get(key);
  if (!subs) {
    subs = new Set();
    listeners.set(key, subs);
  }
  const wrapped = listener as CacheListener;
  subs.add(wrapped);
  return () => {
    subs?.delete(wrapped);
    if (subs && subs.size === 0) listeners.delete(key);
  };
}

function isChromeStorageAvailable(): boolean {
  return (
    typeof chrome !== "undefined" &&
    chrome.storage !== undefined &&
    chrome.storage.session !== undefined
  );
}

async function persistToSession(key: string, entry: CacheEntry): Promise<void> {
  if (!isChromeStorageAvailable()) return;
  try {
    await chrome.storage.session.set({
      [SESSION_PREFIX + key]: { data: entry.data, fetchedAt: entry.fetchedAt },
    });
  } catch {
    // Session storage is best-effort — silent failure is fine.
  }
}

async function removeFromSession(keys: string[]): Promise<void> {
  if (!isChromeStorageAvailable() || keys.length === 0) return;
  try {
    await chrome.storage.session.remove(keys.map((k) => SESSION_PREFIX + k));
  } catch {
    /* ignore */
  }
}

/**
 * Hydrate the in-memory cache from chrome.storage.session. Idempotent and
 * safe to call from any number of mount points; subsequent calls reuse the
 * in-flight promise.
 */
export function hydrateCache(): Promise<void> {
  if (hydrated) return Promise.resolve();
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = (async () => {
    if (!isChromeStorageAvailable()) {
      hydrated = true;
      return;
    }
    try {
      const stored = await chrome.storage.session.get(null);
      for (const [storageKey, value] of Object.entries(stored)) {
        if (!storageKey.startsWith(SESSION_PREFIX)) continue;
        const key = storageKey.slice(SESSION_PREFIX.length);
        const entry = value as CacheEntry | undefined;
        if (
          entry &&
          typeof entry === "object" &&
          "data" in entry &&
          typeof entry.fetchedAt === "number"
        ) {
          // Don't overwrite anything already populated by an in-flight fetch.
          if (!memory.has(key)) {
            memory.set(key, { data: entry.data, fetchedAt: entry.fetchedAt });
          }
        }
      }
    } catch {
      /* best-effort */
    } finally {
      hydrated = true;
    }
  })();

  return hydrationPromise;
}

export interface CacheReadResult<T> {
  data: T;
  fetchedAt: number;
  isStale: boolean;
}

/**
 * Returns the cached value if present, along with whether the caller should
 * trigger a background refresh based on staleTimeMs.
 */
export function readCache<T>(key: string, staleTimeMs: number): CacheReadResult<T> | null {
  const entry = memory.get(key) as InternalEntry<T> | undefined;
  if (!entry) return null;
  return {
    data: entry.data,
    fetchedAt: entry.fetchedAt,
    isStale: Date.now() - entry.fetchedAt >= staleTimeMs,
  };
}

/**
 * Run queryFn, deduping concurrent calls for the same key. The returned
 * promise resolves with the fresh value; cache state is updated as a
 * side effect. Concurrent calls share the current request. Invalidation detaches
 * an older request so its eventual result cannot overwrite the new entry.
 */
export async function fetchAndCache<T>(key: string, queryFn: () => Promise<T>): Promise<T> {
  const existing = memory.get(key) as InternalEntry<T> | undefined;
  if (existing?.promise) {
    return existing.promise;
  }

  // Recent failure? Re-throw without re-issuing the underlying call. Prevents
  // the dashboard's burst of mounts from each pinning a slow/failing upstream
  // for the full per-call timeout.
  const recentFailure = negativeCache.get(key);
  if (recentFailure && Date.now() - recentFailure.failedAt < NEGATIVE_CACHE_TTL_MS) {
    throw recentFailure.error;
  }
  if (recentFailure) negativeCache.delete(key);

  const entry: InternalEntry<T> = {
    data: existing?.data as T,
    fetchedAt: existing?.fetchedAt ?? 0,
  };
  memory.set(key, entry);

  const promise = (async () => {
    try {
      const data = await Promise.resolve().then(queryFn);
      if (memory.get(key) === entry) {
        entry.data = data;
        entry.fetchedAt = Date.now();
        negativeCache.delete(key);
        notifyListeners(key, { data: entry.data, fetchedAt: entry.fetchedAt });
        void persistToSession(key, entry);
      }
      return data;
    } catch (err) {
      if (memory.get(key) === entry) {
        negativeCache.set(key, { error: err, failedAt: Date.now() });
      }
      throw err;
    } finally {
      delete entry.promise;
    }
  })();

  entry.promise = promise;
  return promise;
}

/**
 * Drop entries matching a prefix (e.g. "balance:" to invalidate every
 * balance after a successful send). Pass an exact key to drop a single
 * entry; pass undefined to clear everything.
 */
export function invalidate(prefixOrKey?: string): void {
  if (!prefixOrKey) {
    const keys = Array.from(memory.keys());
    memory.clear();
    negativeCache.clear();
    for (const key of keys) notifyListeners(key, null);
    void removeFromSession(keys);
    return;
  }
  const removed: string[] = [];
  for (const key of Array.from(memory.keys())) {
    if (key === prefixOrKey || key.startsWith(prefixOrKey)) {
      memory.delete(key);
      removed.push(key);
    }
  }
  for (const key of Array.from(negativeCache.keys())) {
    if (key === prefixOrKey || key.startsWith(prefixOrKey)) {
      negativeCache.delete(key);
    }
  }
  for (const key of removed) notifyListeners(key, null);
  void removeFromSession(removed);
}

/**
 * Test helper. Resets the cache and clears the hydration latch so subsequent
 * tests can re-hydrate.
 */
export function __resetForTests(): void {
  memory.clear();
  negativeCache.clear();
  listeners.clear();
  hydrated = false;
  hydrationPromise = null;
  if (
    storageSyncRegistered &&
    typeof chrome !== "undefined" &&
    chrome.storage?.onChanged?.removeListener
  ) {
    chrome.storage.onChanged.removeListener(onSessionStorageChanged);
  }
  storageSyncRegistered = false;
}
