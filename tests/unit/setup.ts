/**
 * Vitest global setup — installs a minimal chrome API mock so unit tests
 * can import modules that reference chrome.runtime / chrome.offscreen without
 * a real browser environment.
 */
import { vi } from "vitest";
import { WebSocket as NodeWebSocket } from "ws";

// ---- globalThis.WebSocket --------------------------------------------------
// Node gained a global WebSocket in 22; CI runs node:20-alpine, where there is
// none. nostr-tools captures the global once, at module-evaluation time
// (`try { _WebSocket = WebSocket } catch {}`) and leaves it undefined on
// failure — after which `pool.publish` still settles *fulfilled* while no bytes
// leave the process. A relay test then fails as "no solver reply", blaming the
// peer for a message never sent.
//
// This has to happen here rather than in a test file: ESM imports are hoisted,
// so anything assigned in the test body runs after nostr-tools has already read
// the global. `useWebSocketImplementation` is no use either — nostr-tools ships
// `index`, `pool` and `relay` as separate self-contained bundles, each with its
// own copy of that variable, and the entry the Arkade SDK imports (`index`)
// does not export the injector at all.
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = NodeWebSocket;
}

// ---- vi.waitFor on CI --------------------------------------------------------
// `vi.waitFor` gives up after 1 s by default and `testTimeout` does not
// change that, so on a slow CI runner it fails while the work is still
// landing. An explicit timeout in a test still wins.
if (process.env.CI) {
  const waitFor = vi.waitFor;
  vi.waitFor = ((callback, options) =>
    waitFor(
      callback,
      typeof options === "number" ? options : { timeout: 10_000, ...options },
    )) as typeof vi.waitFor;
}

// ---- chrome.runtime --------------------------------------------------------
const mockGetContexts = vi.fn().mockResolvedValue([]);
const mockSendMessage = vi.fn();

// ---- chrome.offscreen -------------------------------------------------------
const mockCreateDocument = vi.fn().mockResolvedValue(undefined);
const mockCloseDocument = vi.fn().mockResolvedValue(undefined);

// ---- chrome.storage ---------------------------------------------------------
// Real Chrome keeps `local` and `session` in separate areas — local is
// persistent, session is RAM-only and cleared on browser restart. We mirror
// that split here so tests can't accidentally pass by reading session data
// out of local (or vice-versa).
const storageData: Record<string, unknown> = {};
const sessionStorageData: Record<string, unknown> = {};

function makeStorageGet(store: Record<string, unknown>) {
  return vi
    .fn()
    .mockImplementation((keys: string | string[] | null) =>
      Promise.resolve(
        keys === null
          ? store
          : Array.isArray(keys)
            ? Object.fromEntries(keys.map((k) => [k, store[k]]))
            : typeof keys === "string"
              ? { [keys]: store[keys] }
              : store,
      ),
    );
}
function makeStorageSet(store: Record<string, unknown>) {
  return vi.fn().mockImplementation((items: Record<string, unknown>) => {
    Object.assign(store, items);
    return Promise.resolve();
  });
}
function makeStorageRemove(store: Record<string, unknown>) {
  return vi.fn().mockImplementation((keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      delete store[key];
    }
    return Promise.resolve();
  });
}
function makeStorageClear(store: Record<string, unknown>) {
  return vi.fn().mockImplementation(() => {
    for (const key of Object.keys(store)) delete store[key];
    return Promise.resolve();
  });
}

const mockStorageGet = makeStorageGet(storageData);
const mockStorageSet = makeStorageSet(storageData);
const mockStorageRemove = makeStorageRemove(storageData);
const mockStorageClear = makeStorageClear(storageData);
const mockSessionStorageGet = makeStorageGet(sessionStorageData);
const mockSessionStorageSet = makeStorageSet(sessionStorageData);
const mockSessionStorageRemove = makeStorageRemove(sessionStorageData);
const mockSessionStorageClear = makeStorageClear(sessionStorageData);

// Expose helpers so tests can seed / inspect storage
export function seedStorage(items: Record<string, unknown>) {
  Object.assign(storageData, items);
}
export function seedSessionStorage(items: Record<string, unknown>) {
  Object.assign(sessionStorageData, items);
}
export function clearStorage() {
  for (const k of Object.keys(storageData)) delete storageData[k];
  for (const k of Object.keys(sessionStorageData)) delete sessionStorageData[k];
}

// ---- Wire up globalThis.chrome ----------------------------------------------
(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: {
    id: "test-extension-id",
    ContextType: { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT" },
    getContexts: mockGetContexts,
    sendMessage: mockSendMessage,
  },
  offscreen: {
    Reason: { BLOBS: "BLOBS" },
    createDocument: mockCreateDocument,
    closeDocument: mockCloseDocument,
  },
  storage: {
    local: {
      get: mockStorageGet,
      set: mockStorageSet,
      remove: mockStorageRemove,
      clear: mockStorageClear,
    },
    session: {
      get: mockSessionStorageGet,
      set: mockSessionStorageSet,
      remove: mockSessionStorageRemove,
      clear: mockSessionStorageClear,
    },
  },
};

// Export mocks so individual tests can configure them
export {
  mockGetContexts,
  mockSendMessage,
  mockCreateDocument,
  mockCloseDocument,
  mockStorageGet,
  mockStorageSet,
  mockStorageRemove,
  mockStorageClear,
  mockSessionStorageGet,
  mockSessionStorageSet,
  mockSessionStorageRemove,
  mockSessionStorageClear,
};
