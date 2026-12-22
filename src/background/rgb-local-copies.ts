/**
 * Encrypted copies of the RGB-L1 wallet state, kept in this browser. They cover
 * a bad restore or a failed update; uninstalling the extension deletes them.
 *
 * A copy is the snapshot rgb-lib already saves in IndexedDB. rgb-lib's own
 * `backup()` is not used: it marks the wallet as backed up, which would hide
 * changes the cloud does not have yet.
 */
import { hexToBytes } from "@noble/hashes/utils.js";
import { readRgbL1Snapshots, replaceRgbL1Snapshots } from "@/protocols/rgb-l1/previous-data-hold";

const DB_NAME = "kaleido-rgb-copies";
const STORE_NAME = "copies";
const KEY_INFO = "rgb-l1-local-copy-v1";

interface StoredCopy {
  network: string;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

type Snapshots = Record<string, string>;

function settled<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withCopies<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const open = indexedDB.open(DB_NAME, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE_NAME);
  const db = await settled(open);
  try {
    const tx = db.transaction(STORE_NAME, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("RGB copy transaction aborted"));
    });
    const result = await run(tx.objectStore(STORE_NAME)).catch((error) => {
      done.catch(() => undefined);
      throw error;
    });
    await done;
    return result;
  } finally {
    db.close();
  }
}

/** AES key for this wallet's copies, from its VSS key and so from the seed. Not extractable. */
export async function deriveRgbCopyKey(signingKeyHex: string): Promise<CryptoKey> {
  const secret = new Uint8Array(hexToBytes(signingKeyHex));
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: new TextEncoder().encode(KEY_INFO),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function pipe(data: BufferSource, transform: CompressionStream | DecompressionStream) {
  return new Response(new Blob([data]).stream().pipeThrough(transform)).arrayBuffer();
}

const boundTo = (id: string, network: string) => new TextEncoder().encode(`${network}:${id}`);

/** rgb-lib's time of the last operation, which changes only when the state does. */
export function snapshotOperation(snapshots: Snapshots): string {
  return Object.keys(snapshots)
    .sort()
    .map((key) => /"last_operation_timestamp":"([^"]*)"/.exec(snapshots[key])?.[1] ?? "")
    .join("|");
}

export async function readCurrentState(network: string): Promise<Snapshots | null> {
  const snapshots = await readRgbL1Snapshots(network);
  return Object.keys(snapshots).length > 0 ? snapshots : null;
}

export async function saveRgbCopy(
  key: CryptoKey,
  id: string,
  network: string,
  snapshots: Snapshots,
): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await pipe(
    new TextEncoder().encode(JSON.stringify(snapshots)),
    new CompressionStream("gzip"),
  );
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: boundTo(id, network) },
    key,
    plain,
  );
  const copy: StoredCopy = { network, iv, data };
  await withCopies("readwrite", (store) => settled(store.put(copy, id)));
}

export async function openRgbCopy(key: CryptoKey, id: string, network: string): Promise<Snapshots> {
  const copy = await withCopies(
    "readonly",
    (store) => settled(store.get(id)) as Promise<StoredCopy | undefined>,
  );
  if (!copy || copy.network !== network) {
    throw new Error("This copy is no longer available for the current network");
  }
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: copy.iv, additionalData: boundTo(id, network) },
    key,
    copy.data,
  );
  const json = new TextDecoder().decode(await pipe(plain, new DecompressionStream("gzip")));
  return JSON.parse(json) as Snapshots;
}

/** Deletes every copy the history no longer lists. */
export async function deleteRgbCopiesExcept(ids: ReadonlySet<string>): Promise<void> {
  await withCopies("readwrite", async (store) => {
    for (const id of await settled(store.getAllKeys())) {
      if (!ids.has(String(id))) await settled(store.delete(id));
    }
  });
}

const SEQUENCE = /^(\{(?:"writer":\d+,)?"sequence":)(\d+)/;
// Leaves room for saves the closed wallet may still have in flight.
const SEQUENCE_GAP = 1_000n;

function sequenceOf(snapshot: string | undefined): bigint {
  return BigInt(SEQUENCE.exec(snapshot ?? "")?.[2] ?? 0);
}

/**
 * Puts a copy in place of the saved state. The wallet must be closed. rgb-lib
 * ignores a save whose sequence is not newer than the stored one, so the copy
 * gets a later sequence than the state it replaces. The number is rewritten in
 * the text: parsing the JSON would round 64-bit amounts.
 */
export async function putStateInPlace(network: string, snapshots: Snapshots): Promise<void> {
  const current = await readRgbL1Snapshots(network);
  let latest = 0n;
  for (const value of [...Object.values(current), ...Object.values(snapshots)]) {
    const sequence = sequenceOf(value);
    if (sequence > latest) latest = sequence;
  }
  const next = Object.fromEntries(
    Object.entries(snapshots).map(([key, value]) => {
      if (!SEQUENCE.test(value)) throw new Error("This copy has an unknown format");
      return [key, value.replace(SEQUENCE, `$1${latest + SEQUENCE_GAP}`)];
    }),
  );
  await replaceRgbL1Snapshots(network, next);
}

const VERSIONS = '"backup_versions":';

/** The last field of a snapshot: server version last written or restored, per store. */
function backupVersions(snapshot: string): { start: number; versions: Record<string, number> } {
  const start = snapshot.lastIndexOf(`${VERSIONS}{`);
  if (start < 0) throw new Error("The RGB state has an unknown format");
  const json = snapshot.slice(start + VERSIONS.length, -1);
  return { start, versions: JSON.parse(json) as Record<string, number> };
}

/** rgb-lib's name for a VSS store in `backup_versions`. */
export function vssStoreLabel(serverUrl: string, storeId: string, publicKey: string): string {
  return JSON.stringify(["vss", [serverUrl, storeId, publicKey]]);
}

/**
 * The server version rgb-lib expects to replace: it refuses to upload over any
 * other. 0 when this wallet never used the store, null when it cannot be read.
 */
export async function readExpectedServerVersion(
  network: string,
  label: string,
): Promise<number | null> {
  try {
    const state = await readCurrentState(network);
    if (!state) return null;
    return Math.max(...Object.values(state).map((s) => backupVersions(s).versions[label] ?? 0));
  } catch {
    return null;
  }
}

/** The state with another expected version, so an upload may replace that one. */
export function withExpectedServerVersion(
  snapshots: Snapshots,
  label: string,
  version: number,
): Snapshots {
  return Object.fromEntries(
    Object.entries(snapshots).map(([key, snapshot]) => {
      const { start, versions } = backupVersions(snapshot);
      const next = JSON.stringify({ ...versions, [label]: version });
      return [key, `${snapshot.slice(0, start)}${VERSIONS}${next}}`];
    }),
  );
}

/**
 * The state with these outputs ("txid:vout") marked spent. Rewritten in the
 * text, as elsewhere: parsing the JSON would round 64-bit amounts.
 */
export function withSpentOutputs(snapshots: Snapshots, outputs: readonly string[]): Snapshots {
  let marked = 0;
  const next = Object.fromEntries(
    Object.entries(snapshots).map(([key, snapshot]) => {
      let text = snapshot;
      for (const output of outputs) {
        const [txid, vout] = output.split(":");
        if (!/^[0-9a-f]{64}$/i.test(txid) || !/^\d+$/.test(vout ?? "")) continue;
        const row = new RegExp(
          `("txid":"${txid}","vout":${vout},"btc_amount":"\\d+","spent":)false`,
          "g",
        );
        text = text.replace(row, (_, head: string) => {
          marked++;
          return `${head}true`;
        });
      }
      return [key, text];
    }),
  );
  if (marked === 0) throw new Error("The RGB state has an unknown format");
  return next;
}
