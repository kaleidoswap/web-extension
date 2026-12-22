/**
 * Session wrap-key store (IndexedDB).
 *
 * Holds a single non-extractable AES-GCM `CryptoKey` used to wrap the live
 * wallet secrets that `chrome.storage.session` persists across MV3 service
 * worker restarts.
 *
 * Why IndexedDB and not the SW closure: an in-memory key dies with the SW, so
 * an earlier attempt to encrypt the session blob with a closure key silently
 * failed after every restart (see the note this replaced in `session.ts`).
 * IndexedDB structured-clone persists a `CryptoKey` *object* across restarts,
 * and because the key is generated with `extractable: false`, it can be *used*
 * to decrypt but never exported to raw bytes — not even by code running inside
 * the extension. So a dump of `chrome.storage.session` yields only ciphertext.
 */

const DB_NAME = "kaleidoswap-session";
const DB_VERSION = 1;
const STORE = "keys";

export const SESSION_WRAP_KEY_ID = "session-wrap-key";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open session key DB"));
  });
}

function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("Session key DB request failed"));
        tx.oncomplete = () => db.close();
        tx.onabort = () => {
          db.close();
          reject(tx.error ?? new Error("Session key DB transaction aborted"));
        };
      }),
  );
}

/** Persist a CryptoKey object under `id`. Non-extractable keys survive intact. */
export async function putKey(id: string, key: CryptoKey): Promise<void> {
  await withStore("readwrite", (store) => store.put(key, id));
}

/** Load a previously stored CryptoKey, or null if absent. */
export async function getKey(id: string): Promise<CryptoKey | null> {
  const value = await withStore<unknown>("readonly", (store) => store.get(id));
  return value instanceof CryptoKey ? value : null;
}

/** Remove a stored key. No-op if it does not exist. */
export async function deleteKey(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id));
}

/**
 * Generate a fresh non-extractable AES-GCM-256 wrap key. It can encrypt and
 * decrypt but `crypto.subtle.exportKey` will reject — the raw bytes never
 * leave the WebCrypto boundary.
 */
export function generateSessionWrapKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
