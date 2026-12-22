/**
 * Durable record of the unblinding data of the confidential Liquid outputs this
 * wallet received: asset, value and both blinding factors per outpoint.
 *
 * The engine reads these values back out of the funding transaction on every
 * sync, and a seed-only restore re-derives addresses but not these values. A
 * wallet that keeps its own record does not depend on that read alone.
 *
 * The record is key material (the blinding factors make an output's amount and
 * asset legible), so it is stored encrypted with a key derived from the wallet
 * mnemonic, as the saved node credentials are, one record per wallet and network.
 */
import type {
  LiquidOutputSecretsRecord,
  LiquidSecretsStore,
} from "@kaleidoswap/wallet-engine/adapters/wdk";
import {
  computeMnemonicFingerprint,
  decryptData,
  deriveEncryptionKey,
  encryptData,
  generateSalt,
  type EncryptedPayload,
} from "@/lib/wallet/crypto";
import { log } from "@/lib/log";

export const LIQUID_OUTPUT_SECRETS_KEY_PREFIX = "liquidOutputSecrets";

interface StoredSecrets {
  salt: string;
  payload: EncryptedPayload;
}

type SecretsByOutpoint = Record<string, LiquidOutputSecretsRecord>;

const HEX64 = /^[0-9a-f]{64}$/i;

function outpointKey(r: { txid: string; vout: number }): string {
  return `${r.txid.toLowerCase()}:${r.vout}`;
}

function isRecord(r: unknown): r is LiquidOutputSecretsRecord {
  const v = r as Partial<LiquidOutputSecretsRecord> | null;
  return (
    !!v &&
    typeof v.txid === "string" &&
    HEX64.test(v.txid) &&
    Number.isInteger(v.vout) &&
    (v.vout as number) >= 0 &&
    typeof v.assetId === "string" &&
    HEX64.test(v.assetId) &&
    typeof v.value === "string" &&
    /^\d+$/.test(v.value) &&
    typeof v.assetBlindingFactor === "string" &&
    HEX64.test(v.assetBlindingFactor) &&
    typeof v.valueBlindingFactor === "string" &&
    HEX64.test(v.valueBlindingFactor)
  );
}

/** Storage key of the record of the wallet with this mnemonic, on `network`. */
export async function liquidOutputSecretsStorageKey(
  mnemonic: string,
  network: string,
): Promise<string> {
  const fingerprint = (await computeMnemonicFingerprint(mnemonic)).slice(0, 16);
  return `${LIQUID_OUTPUT_SECRETS_KEY_PREFIX}:${fingerprint}:${network}`;
}

async function readStored(storageKey: string): Promise<StoredSecrets | null> {
  const stored = (await chrome.storage.local.get(storageKey))[storageKey] as
    StoredSecrets | undefined;
  return stored && typeof stored.salt === "string" && stored.payload ? stored : null;
}

async function decryptAll(stored: StoredSecrets, key: CryptoKey): Promise<SecretsByOutpoint> {
  const parsed = JSON.parse(await decryptData(stored.payload, key)) as unknown;
  return parsed && typeof parsed === "object" ? (parsed as SecretsByOutpoint) : {};
}

/** Pending writes per storage key, shared by every store of the same wallet and network. */
const writeQueues = new Map<string, Promise<void>>();

function enqueueWrite(storageKey: string, task: () => Promise<void>): Promise<void> {
  const next = (writeQueues.get(storageKey) ?? Promise.resolve()).then(task);
  const settled = next.catch(() => {});
  writeQueues.set(storageKey, settled);
  void settled.then(() => {
    if (writeQueues.get(storageKey) === settled) writeQueues.delete(storageKey);
  });
  return next;
}

/**
 * A `secretsStore` for the Liquid adapter of the wallet with this mnemonic, on
 * `network`. The key is derived on the first write, not at connect, from the
 * salt in storage. Writes to one record are serialized across stores,
 * idempotent per outpoint, and never drop a record already kept: a record that
 * does not decrypt is left in place and the write fails, so the engine retries
 * it after the next sync.
 */
export function createLiquidOutputSecretsStore(
  mnemonic: string,
  network: string,
): LiquidSecretsStore {
  let storageKey: Promise<string> | null = null;
  const getStorageKey = () => {
    storageKey ??= liquidOutputSecretsStorageKey(mnemonic, network).catch((e) => {
      storageKey = null;
      throw e;
    });
    return storageKey;
  };
  let derived: { salt: string; key: CryptoKey } | null = null;
  const keyFor = async (salt: string): Promise<CryptoKey> => {
    if (derived?.salt !== salt) derived = { salt, key: await deriveEncryptionKey(mnemonic, salt) };
    return derived.key;
  };

  const write = async (key: string, records: LiquidOutputSecretsRecord[]): Promise<void> => {
    const stored = await readStored(key);
    const salt = stored?.salt ?? generateSalt();
    const cryptoKey = await keyFor(salt);
    const current = stored ? await decryptAll(stored, cryptoKey) : {};
    let changed = false;
    for (const r of records) {
      const k = outpointKey(r);
      if (current[k]) continue;
      current[k] = { ...r, txid: r.txid.toLowerCase() };
      changed = true;
    }
    if (!changed) return;
    const payload = await encryptData(JSON.stringify(current), cryptoKey);
    await chrome.storage.local.set({ [key]: { salt, payload } satisfies StoredSecrets });
  };

  return {
    async put(records) {
      const valid = records.filter(isRecord);
      if (valid.length < records.length) {
        // never the record contents: the blinding factors are key material
        log.warn(
          `[Liquid] skipped ${records.length - valid.length} malformed output secrets record(s)`,
        );
      }
      if (valid.length === 0) return;
      const key = await getStorageKey();
      await enqueueWrite(key, () => write(key, valid));
    },
  };
}

/** Every record kept for the wallet with this mnemonic on `network` (for recovery). */
export async function loadLiquidOutputSecrets(
  mnemonic: string,
  network: string,
): Promise<LiquidOutputSecretsRecord[]> {
  const storageKey = await liquidOutputSecretsStorageKey(mnemonic, network);
  const stored = await readStored(storageKey);
  if (!stored) return [];
  const key = await deriveEncryptionKey(mnemonic, stored.salt);
  return Object.values(await decryptAll(stored, key)).filter(isRecord);
}
