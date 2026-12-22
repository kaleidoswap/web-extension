/**
 * useNodeQuery — Generic data fetching hook for protocol operations.
 *
 * Wraps any backgroundApi call with loading/error/refresh states,
 * auto-fetch on mount, optional polling, and cache-backed
 * stale-while-revalidate.
 *
 * When `cacheKey` is provided, the hook delegates reads/writes to the
 * shared query cache (see lib/runtime/query-cache.ts). On mount:
 *   - cache hit + fresh: returns cached data immediately, no fetch
 *   - cache hit + stale: returns cached data immediately, refetches in background
 *   - cache miss:        fetches normally
 * `refetch()` always bypasses the cache (force refresh).
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { usePolling } from "./use-polling";
import { fetchAndCache, readCache, subscribeCache } from "@/lib/runtime/query-cache";

export interface UseNodeQueryOptions {
  /** Whether the query should execute (default: true) */
  enabled?: boolean;
  /** Auto-poll interval in ms (0 = disabled) */
  refreshInterval?: number;
  /** Whether to show loading state on refetch (default: false, stale-while-revalidate) */
  showLoadingOnRefetch?: boolean;
  /** Cache key — when set, reads/writes the shared query cache. */
  cacheKey?: string;
  /** How long a cached entry counts as fresh. Defaults to refreshInterval or 15s. */
  staleTimeMs?: number;
}

export interface UseNodeQueryResult<T> {
  data: T | null;
  isLoading: boolean;
  isRefreshing: boolean;
  error: Error | null;
  refetch: () => Promise<void>;
}

export function useNodeQuery<T>(
  queryFn: () => Promise<T>,
  options: UseNodeQueryOptions = {},
): UseNodeQueryResult<T> {
  const {
    enabled = true,
    refreshInterval = 0,
    showLoadingOnRefetch = false,
    cacheKey,
    staleTimeMs,
  } = options;

  // Resolve effective stale window. Default to the poll interval when set,
  // otherwise 15s for dashboard balances per the cache spec.
  const effectiveStaleMs = staleTimeMs ?? (refreshInterval > 0 ? refreshInterval : 15_000);

  // Seed initial state from cache so consumers paint immediately on remount.
  const initialCached = cacheKey ? readCache<T>(cacheKey, effectiveStaleMs) : null;

  const [data, setData] = useState<T | null>(initialCached ? initialCached.data : null);
  const [isLoading, setIsLoading] = useState(enabled && !initialCached);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const mountedRef = useRef(true);
  const fetchCountRef = useRef(0);

  // Store the latest queryFn in a ref so `execute` never re-creates itself
  // due to inline arrow function identity changes between renders.
  const queryFnRef = useRef(queryFn);
  useEffect(() => {
    queryFnRef.current = queryFn;
  }, [queryFn]);

  const execute = useCallback(
    async (mode: "initial" | "refetch" | "background") => {
      if (!enabled) {
        if (mode === "initial") setIsLoading(false);
        setIsRefreshing(false);
        return;
      }

      const fetchId = ++fetchCountRef.current;

      if (mode === "initial") {
        setIsLoading(true);
      } else {
        setIsRefreshing(true);
        if (showLoadingOnRefetch && mode === "refetch") setIsLoading(true);
      }

      try {
        const fn = queryFnRef.current;
        const result = cacheKey ? await fetchAndCache<T>(cacheKey, fn) : await fn();
        if (mountedRef.current && fetchId === fetchCountRef.current) {
          setData(result);
          setError(null);
        }
      } catch (err) {
        if (mountedRef.current && fetchId === fetchCountRef.current) {
          setError(err instanceof Error ? err : new Error(String(err)));
          // Keep stale data on error (stale-while-revalidate)
        }
      } finally {
        if (mountedRef.current && fetchId === fetchCountRef.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [enabled, showLoadingOnRefetch, cacheKey],
  ); // queryFn intentionally excluded — accessed via ref

  const refetch = useCallback(() => execute("refetch"), [execute]);

  // Initial fetch — if we already painted from cache and it's still fresh,
  // skip the network round-trip; if it's stale, refetch silently.
  useEffect(() => {
    mountedRef.current = true;
    fetchCountRef.current += 1;
    setError(null);
    setIsRefreshing(false);
    if (!enabled) {
      setIsLoading(false);
      setIsRefreshing(false);
      return () => {
        mountedRef.current = false;
      };
    }

    if (cacheKey) {
      const cached = readCache<T>(cacheKey, effectiveStaleMs);
      setData(cached?.data ?? null);
      if (cached && !cached.isStale) {
        setIsLoading(false);
        return () => {
          mountedRef.current = false;
        };
      }
      execute(cached ? "background" : "initial");
    } else {
      execute("initial");
    }
    return () => {
      mountedRef.current = false;
    };
  }, [enabled, execute, cacheKey, effectiveStaleMs]);

  // Keep mounted hooks in sync when another view (side panel / tab) or a
  // sibling hook updates or invalidates the same cache key.
  useEffect(() => {
    if (!enabled || !cacheKey) return;
    return subscribeCache<T>(cacheKey, (entry) => {
      if (!mountedRef.current) return;
      if (entry) {
        setData(entry.data);
        setError(null);
        setIsLoading(false);
      } else {
        void execute("background");
      }
    });
  }, [enabled, cacheKey, execute]);

  usePolling(() => execute("background"), refreshInterval, enabled && refreshInterval > 0);

  return { data, isLoading, isRefreshing, error, refetch };
}
