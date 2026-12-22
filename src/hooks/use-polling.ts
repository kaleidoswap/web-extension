import { useEffect, useRef } from "react";

/**
 * Run `fn` sequentially while `enabled` is true.
 *
 * - Waits `intervalMs` before the first call and after each completed call.
 * - Cleans up the scheduled timer automatically on unmount or when `enabled` changes to false.
 * - `fn` is kept up-to-date via a ref — it never needs to be in the dependency array.
 */
export function usePolling(
  fn: () => void | Promise<void>,
  intervalMs: number,
  enabled: boolean,
): void {
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      try {
        await fnRef.current();
      } catch {
        // A transient failure must not stop subsequent polling.
      } finally {
        if (!cancelled) timer = setTimeout(run, intervalMs);
      }
    };
    timer = setTimeout(run, intervalMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, intervalMs]);
}
