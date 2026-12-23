// Only the revocable NWC client credential is held by the extension. The QR
// contains its public key and a one-time pairing challenge, never its secret.
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { generateSecretKey, getPublicKey, verifyEvent } from "nostr-tools/pure";
import { getConversationKey, decrypt } from "nostr-tools/nip44";
import { SimplePool } from "nostr-tools/pool";
import type { Event } from "nostr-tools/core";
import { NWCClient, NwcError } from "@/protocols/nwc/client";
import { decryptData, encryptData, type EncryptedPayload } from "@/lib/wallet/crypto";
import { deleteKey, generateSessionWrapKey, getKey, putKey } from "@/lib/wallet/session-key-store";
import { withWalletSetupLock } from "@/lib/wallet/setup-lock";
import { STORAGE_KEYS } from "./storage-keys";

const RELAY = "wss://relay.kaleidoswap.com";
const KEY_ID = "phone-nwc-client-wrap";
const RECORD = STORAGE_KEYS.PHONE_COMPANION;
const PAIRING_LIFETIME = 300;
const PAYMENT_LIFETIME = 120;
const now = () => Math.floor(Date.now() / 1000);
const randomId = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
const isTxid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);

export type PhonePayment = {
  status: "pending" | "succeeded" | "failed";
  txid?: string;
  message?: string;
};
export type PhoneCompanion =
  | { status: "disconnected" }
  | { status: "pairing"; invitation: string; expiresAt: number }
  | { status: "connected"; name: string; network: string };

interface StoredPayment extends PhonePayment {
  id: string;
  digest: string;
  expires: number;
  origin?: string;
}
interface Pair {
  version: 1;
  client: string;
  secret: EncryptedPayload;
  nonce: string;
  expires: number;
  wallet?: string;
  network?: string;
  grants?: Record<string, { send: boolean }>;
  payment?: StoredPayment;
}

async function readPair(): Promise<Pair | undefined> {
  const keys = [
    RECORD,
    STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
    STORAGE_KEYS.PASSWORD_HASH,
    STORAGE_KEYS.PASSKEY_CREDENTIAL,
    STORAGE_KEYS.PASSKEY_WALLET_PENDING,
  ];
  const stored = await chrome.storage.local.get(keys);
  if (keys.slice(1).some((key) => stored[key])) return undefined;
  const record = stored[RECORD] as Pair | undefined;
  return record?.version === 1 && (record.wallet || record.expires > now()) ? record : undefined;
}

function save(pair: Pair) {
  return chrome.storage.local.set({ [RECORD]: pair });
}

async function clientSecret(pair: Pair): Promise<string> {
  const key = await getKey(KEY_ID);
  if (!key) throw new Error("Phone connection credential is unavailable. Pair Rate again.");
  return decryptData(pair.secret, key);
}

export async function getPhoneCompanionPresence(): Promise<boolean> {
  return Boolean(await readPair());
}

export async function getPairedPhone(): Promise<{ client: string; network: string } | null> {
  const pair = await readPair();
  return pair?.wallet && pair.network ? { client: pair.client, network: pair.network } : null;
}

export async function getPhoneGrant(client: string, origin: string) {
  const pair = await readPair();
  return pair?.client === client ? pair.grants?.[origin] : undefined;
}

export async function approvePhoneOrigin(client: string, origin: string, send: boolean) {
  await withWalletSetupLock(async () => {
    const pair = await readPair();
    if (!pair?.wallet || pair.client !== client) throw new Error("Phone pairing changed.");
    await save({ ...pair, grants: { ...pair.grants, [origin]: { send } } });
  });
}

export async function startPhonePairing(): Promise<void> {
  await withWalletSetupLock(async () => {
    const local = await chrome.storage.local.get([
      STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
      STORAGE_KEYS.PASSWORD_HASH,
      STORAGE_KEYS.PASSKEY_CREDENTIAL,
      STORAGE_KEYS.PASSKEY_WALLET_PENDING,
    ]);
    if (Object.values(local).some(Boolean)) throw new Error("A local wallet is already set up.");
    if (await readPair()) return;
    const sk = generateSecretKey();
    const key = await generateSessionWrapKey();
    await putKey(KEY_ID, key);
    await save({
      version: 1,
      client: getPublicKey(sk),
      secret: await encryptData(bytesToHex(sk), key),
      nonce: randomId(),
      expires: now() + PAIRING_LIFETIME,
    });
  });
}

function invitation(pair: Pair): string {
  const query = new URLSearchParams({
    version: "1",
    client: pair.client,
    relay: RELAY,
    nonce: pair.nonce,
    expires: String(pair.expires),
  });
  return `kaleidoswap://pair?${query}`;
}

// A stored, short-lived response lets the popup be reopened after Rate scans
// the QR. The challenge is disclosed only in the QR and the encrypted reply.
export function readPairingReceipt(
  event: Event,
  pair: { client: string; nonce: string; expires: number },
  secret: string,
) {
  if (
    pair.expires <= now() ||
    event.kind !== 4147 ||
    event.created_at > pair.expires ||
    event.created_at < pair.expires - PAIRING_LIFETIME - 10 ||
    !event.tags.some(([key, value]) => key === "p" && value === pair.client) ||
    !event.tags.some(([key, value]) => key === "expiration" && value === String(pair.expires))
  )
    return null;
  try {
    if (!verifyEvent(event)) return null;
    const payload = JSON.parse(
      decrypt(event.content, getConversationKey(hexToBytes(secret), event.pubkey)),
    );
    if (
      payload.version !== 1 ||
      payload.nonce !== pair.nonce ||
      payload.wallet !== event.pubkey ||
      !["bitcoin", "mainnet", "mutinynet", "signet", "testnet", "testnet4", "regtest"].includes(
        payload.network,
      )
    )
      return null;
    return { wallet: event.pubkey, network: payload.network as string };
  } catch {
    return null;
  }
}

export async function getPhoneCompanion(): Promise<PhoneCompanion> {
  let pair = await readPair();
  if (pair && !pair.wallet) {
    const pool = new SimplePool();
    const { client } = pair;
    try {
      const events = await pool.querySync(
        [RELAY],
        { kinds: [4147], "#p": [client], since: pair.expires - PAIRING_LIFETIME - 10, limit: 32 },
        { maxWait: 1800 },
      );
      if (events.length) {
        const secret = await clientSecret(pair);
        for (const event of events) {
          const receipt = readPairingReceipt(event, pair, secret);
          if (!receipt) continue;
          await withWalletSetupLock(async () => {
            const current = await readPair();
            if (current?.client === client && !current.wallet)
              await save({ ...current, ...receipt });
          });
          break;
        }
      }
    } finally {
      pool.close([RELAY]);
    }
    pair = await readPair();
  }
  if (!pair) return { status: "disconnected" };
  if (pair.wallet && pair.network)
    return { status: "connected", name: "Rate", network: pair.network };
  return { status: "pairing", invitation: invitation(pair), expiresAt: pair.expires * 1000 };
}

const PENDING_TOMBSTONE = "phoneCompanionPendingPayment";

interface PendingPaymentTombstone {
  digest: string;
  origin?: string;
  expires: number;
}

export async function disconnectPhoneCompanion(): Promise<void> {
  await withWalletSetupLock(async () => {
    const pair = await readPair();
    if (pair?.payment?.status === "pending" && pair.payment.expires > now()) {
      const tombstone: PendingPaymentTombstone = {
        digest: pair.payment.digest,
        origin: pair.payment.origin,
        expires: pair.payment.expires,
      };
      await chrome.storage.local.set({ [PENDING_TOMBSTONE]: tombstone });
    }
    await chrome.storage.local.remove(RECORD);
    await deleteKey(KEY_ID);
  });
}

async function makeClient(pair: Pair): Promise<NWCClient> {
  return new NWCClient(
    `nostr+walletconnect://${pair.wallet}?relay=${encodeURIComponent(RELAY)}&secret=${await clientSecret(pair)}`,
    { encryption: "nip44" },
  );
}

function publicPayment(payment: StoredPayment): PhonePayment {
  return { status: payment.status, txid: payment.txid, message: payment.message };
}

// A late status reply (including from a previous pairing) must never overwrite
// a settled payment or recreate a deleted pairing.
async function recordOutcome(
  client: string,
  id: string,
  outcome: PhonePayment,
): Promise<PhonePayment> {
  return withWalletSetupLock(async () => {
    const pair = await readPair();
    if (!pair?.payment || pair.client !== client || pair.payment.id !== id) return outcome;
    if (pair.payment.status !== "pending") return publicPayment(pair.payment);
    if (outcome.status !== "pending")
      await save({ ...pair, payment: { ...pair.payment, ...outcome } });
    return outcome;
  });
}

export async function payPhoneInvoice(
  input: string,
  origin?: string,
  expectedClient?: string,
): Promise<PhonePayment> {
  const invoice = input.trim();
  if (!invoice || /\s/.test(invoice) || invoice.length > 8192)
    throw new Error("Enter a valid RGB invoice.");
  const digest = bytesToHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(invoice))),
  );
  const claim = await withWalletSetupLock(async () => {
    const pair = await readPair();
    if (!pair?.wallet || (expectedClient && expectedClient !== pair.client))
      throw new Error("Pair Rate first.");
    if (origin && !pair.grants?.[origin]?.send)
      throw new Error("Website may not request payments.");
    const tombstoneStored = await chrome.storage.local.get([PENDING_TOMBSTONE]);
    const tombstone = tombstoneStored[PENDING_TOMBSTONE] as PendingPaymentTombstone | undefined;
    if (tombstone && typeof tombstone.expires === "number") {
      if (tombstone.expires > now()) {
        throw new Error("Check the pending payment in Rate first.");
      }
      await chrome.storage.local.remove(PENDING_TOMBSTONE);
    }
    const previous = pair.payment;
    if (
      previous?.status === "pending" ||
      (previous?.digest === digest && previous.status === "succeeded")
    ) {
      if (previous.digest !== digest || previous.origin !== origin)
        throw new Error("Check the pending payment in Rate first.");
      return { existing: previous, pair };
    }
    const payment: StoredPayment = {
      id: randomId(),
      digest,
      expires: now() + PAYMENT_LIFETIME,
      status: "pending",
      origin,
    };
    const client = await makeClient(pair);
    await save({ ...pair, payment });
    return { payment, client, pair };
  });
  if (claim.existing) return reconcilePhonePayment(claim.pair, claim.existing);
  const { client, payment, pair } = claim;
  try {
    const result = await client.request<{ txid?: string }>(
      "kaleido_pay_rgb_invoice",
      {
        invoice,
        payment_id: payment.id,
        expires_at: payment.expires,
        ...(origin ? { origin } : {}),
      },
      (PAYMENT_LIFETIME + 5) * 1000,
      payment.expires,
    );
    if (isTxid(result?.txid))
      return await recordOutcome(pair.client, payment.id, {
        status: "succeeded",
        txid: result.txid,
      });
  } catch (error) {
    // Only an authenticated definitive refusal can release the pending claim.
    if (
      error instanceof NwcError &&
      ["RESTRICTED", "EXPIRED", "INVALID_PARAMS", "UNAUTHORIZED"].includes(error.code)
    ) {
      return await recordOutcome(pair.client, payment.id, {
        status: "failed",
        message: error.message.slice(0, 240),
      });
    }
  } finally {
    client.close();
  }
  // A replay after reconnect can answer before the original response. Query
  // only this payment ID, even if another tab has since changed the pairing.
  return reconcilePhonePayment(pair, payment);
}

export async function getPhonePayment(): Promise<PhonePayment | null> {
  const pair = await readPair();
  if (!pair?.wallet || !pair.payment) return null;
  return reconcilePhonePayment(pair, pair.payment);
}

async function reconcilePhonePayment(pair: Pair, payment: StoredPayment): Promise<PhonePayment> {
  if (payment.status !== "pending") return publicPayment(payment);
  const latest = await readPair();
  if (latest?.client !== pair.client) return publicPayment(payment);
  if (latest.payment?.id === payment.id && latest.payment.status !== "pending")
    return publicPayment(latest.payment);
  const client = await makeClient(pair);
  try {
    const result = await client.request<{ status?: string; txid?: string }>(
      "kaleido_rgb_payment_status",
      { payment_id: payment.id },
      4000,
      now() + 15,
    );
    if (result?.status === "succeeded" && isTxid(result.txid)) {
      return await recordOutcome(pair.client, payment.id, {
        status: "succeeded",
        txid: result.txid,
      });
    }
    if (
      result?.status === "failed" ||
      (result?.status === "not_found" && now() > payment.expires + 60)
    ) {
      return await recordOutcome(pair.client, payment.id, { status: "failed" });
    }
  } catch {
    /* A missing response is not a payment outcome. Poll again on reopen. */
  } finally {
    client.close();
  }
  return recordOutcome(pair.client, payment.id, publicPayment(payment));
}
