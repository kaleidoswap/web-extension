/**
 * rgb-lib-wasm 1.0.0-beta.4 aborts every Esplora request after a fixed 10 s,
 * which fails the wallet's first full scan on slow links. On wasm the only
 * timeout that applies is the fetch wrapper rgb-lib installs, which reads the
 * per-URL value from this global map on every request, so raising the map's
 * values raises the timeout. If rgb-lib stops using the map, this does nothing.
 */
export const RGB_INDEXER_TIMEOUT_MS = 30_000;

const MAP_KEY = "__rgbLibNoStoreUrls";

function withFloor(map: Map<unknown, unknown>, floorMs: number): Map<unknown, unknown> {
  const set = Map.prototype.set;
  for (const [key, value] of map) {
    if (typeof value === "number" && value < floorMs) set.call(map, key, floorMs);
  }
  map.set = function (key: unknown, value: unknown) {
    const raised = typeof value === "number" ? Math.max(value, floorMs) : value;
    return set.call(this, key, raised);
  };
  return map;
}

export function raiseRgbIndexerTimeout(
  floorMs: number = RGB_INDEXER_TIMEOUT_MS,
  scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): void {
  const existing = Object.getOwnPropertyDescriptor(scope, MAP_KEY);
  if (existing?.get) return;
  let current: unknown = existing?.value;
  if (current instanceof Map) withFloor(current, floorMs);
  Object.defineProperty(scope, MAP_KEY, {
    configurable: true,
    enumerable: false,
    get: () => current,
    set: (value: unknown) => {
      current = value instanceof Map ? withFloor(value, floorMs) : value;
    },
  });
}
