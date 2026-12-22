import { beforeEach, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type Event } from "nostr-tools";
import { bytesToHex } from "@noble/hashes/utils.js";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  approvePhoneOrigin,
  disconnectPhoneCompanion,
  getPhoneCompanion,
  getPhonePayment,
  payPhoneInvoice,
  readPairingReceipt,
  startPhonePairing,
} from "@/lib/runtime/phone-companion";

const wire = vi.hoisted(() => ({
  receipts: [] as Event[],
  requests: [] as Event[],
  reply: undefined as ((event: Event) => Event) | undefined,
}));
vi.mock("nostr-tools/pool", () => ({
  SimplePool: class {
    async querySync() {
      return wire.receipts;
    }
    close() {}
  },
}));
vi.mock("nostr-tools", async (original) => ({
  ...(await original<typeof import("nostr-tools")>()),
  SimplePool: class {
    receive?: (event: Event) => void;
    subscribeMany(
      _relays: unknown,
      _filter: unknown,
      handlers: { onevent: (event: Event) => void },
    ) {
      this.receive = handlers.onevent;
      return { close() {} };
    }
    publish(_relays: unknown, event: Event) {
      wire.requests.push(event);
      queueMicrotask(() => {
        if (wire.reply) this.receive?.(wire.reply(event));
      });
      return [Promise.resolve("ok")];
    }
    close() {}
  },
}));
vi.mock("@/lib/wallet/session-key-store", async () => {
  let saved: CryptoKey | undefined;
  return {
    generateSessionWrapKey: () =>
      crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
    putKey: async (_: string, key: CryptoKey) => {
      saved = key;
    },
    getKey: async () => saved,
    deleteKey: async () => {
      saved = undefined;
    },
  };
});
const key = generateSecretKey();
const wallet = getPublicKey(key);
const txid = "ab".repeat(32);
const store: Record<string, unknown> = {};
beforeEach(() => {
  wire.receipts = [];
  wire.requests = [];
  wire.reply = undefined;
  for (const name of Object.keys(store)) delete store[name];
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (keys: string[]) =>
          Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])),
        set: async (data: Record<string, unknown>) => Object.assign(store, data),
        remove: async (name: string) => {
          delete store[name];
        },
      },
    },
  });
});

function receipt(client: string, nonce: string, expires: number) {
  return finalizeEvent(
    {
      kind: 4147,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ["p", client],
        ["expiration", String(expires)],
      ],
      content: nip44.encrypt(
        JSON.stringify({ version: 1, wallet, nonce, network: "mutinynet" }),
        nip44.getConversationKey(key, client),
      ),
    },
    key,
  );
}
async function pair() {
  await startPhonePairing();
  const pending = await getPhoneCompanion();
  if (pending.status !== "pairing") throw Error("missing QR");
  const qr = new URL(pending.invitation).searchParams;
  expect(qr.has("secret")).toBe(false);
  const client = qr.get("client")!;
  const expires = Number(qr.get("expires"));
  wire.receipts = [receipt(client, "wrong", expires), receipt(client, qr.get("nonce")!, expires)];
  expect(await getPhoneCompanion()).toMatchObject({ status: "connected", network: "mutinynet" });
  return client;
}

function responses(
  handler: (method: string, params: Record<string, unknown>) => Record<string, unknown>,
) {
  wire.reply = (event) => {
    expect(event.tags).toContainEqual(["encryption", "nip44_v2"]);
    const shared = nip44.getConversationKey(key, event.pubkey);
    const { method, params } = JSON.parse(nip44.decrypt(event.content, shared));
    return finalizeEvent(
      {
        kind: 23195,
        created_at: event.created_at,
        tags: [
          ["p", event.pubkey],
          ["e", event.id],
          ["encryption", "nip44_v2"],
        ],
        content: nip44.encrypt(
          JSON.stringify({ result_type: method, ...handler(method, params) }),
          shared,
        ),
      },
      key,
    );
  };
}

it("checks the encrypted one-time challenge, signature, and QR deadline", () => {
  const sk = generateSecretKey(),
    client = getPublicKey(sk);
  const pair = { client, nonce: "1".repeat(32), expires: Math.floor(Date.now() / 1000) + 250 };
  const event = receipt(client, pair.nonce, pair.expires);
  expect(readPairingReceipt(event, pair, bytesToHex(sk))).toEqual({ wallet, network: "mutinynet" });
  expect(
    readPairingReceipt(
      { ...JSON.parse(JSON.stringify(event)), sig: "0".repeat(128) },
      pair,
      bytesToHex(sk),
    ),
  ).toBeNull();
  expect(readPairingReceipt(event, { ...pair, nonce: "2".repeat(32) }, bytesToHex(sk))).toBeNull();
  expect(readPairingReceipt(event, { ...pair, expires: 0 }, bytesToHex(sk))).toBeNull();
});

it("sends an approved site's invoice once and never discloses a local seed", async () => {
  const client = await pair();
  const origin = "https://shop.example";
  await expect(payPhoneInvoice("rgb:fixed", origin, client)).rejects.toThrow("Website");
  await approvePhoneOrigin(client, origin, true);
  responses((method, params) => {
    expect(method).toBe("kaleido_pay_rgb_invoice");
    expect(params).toMatchObject({
      invoice: "rgb:fixed",
      origin,
      payment_id: expect.stringMatching(/^[a-f0-9]{32}$/),
    });
    expect(Object.keys(params)).toHaveLength(4);
    return { result: { txid } };
  });
  expect(await payPhoneInvoice("rgb:fixed", origin, client)).toMatchObject({
    status: "succeeded",
    txid,
  });
  expect(await payPhoneInvoice("rgb:fixed", origin, client)).toMatchObject({
    status: "succeeded",
    txid,
  });
  expect(wire.requests).toHaveLength(1);
  await disconnectPhoneCompanion();
  expect(await getPhoneCompanion()).toEqual({ status: "disconnected" });
  expect(Object.keys(store)).toHaveLength(0);
});

it("recovers by querying status after a lost result instead of publishing a second spend", async () => {
  await pair();
  let id: unknown;
  let statusReads = 0;
  responses((method, params) => {
    if (method === "kaleido_pay_rgb_invoice") {
      id = params.payment_id;
      return { result: {} };
    }
    expect(method).toBe("kaleido_rgb_payment_status");
    expect(params.payment_id).toBe(id);
    return ++statusReads === 1
      ? { result: { status: "pending" } }
      : { result: { status: "succeeded", txid } };
  });
  expect(await payPhoneInvoice("rgb:fixed")).toMatchObject({ status: "pending" });
  await expect(payPhoneInvoice("rgb:other")).rejects.toThrow("pending");
  expect(await payPhoneInvoice("rgb:fixed")).toMatchObject({ status: "succeeded", txid });
  expect(await getPhonePayment()).toMatchObject({ status: "succeeded", txid });
  expect(wire.requests).toHaveLength(3);
});

it("refuses to pair over a local wallet, including unfinished passkey enrollment", async () => {
  for (const name of [
    STORAGE_KEYS.PASSKEY_WALLET_PENDING,
    STORAGE_KEYS.PASSKEY_CREDENTIAL,
    STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
  ]) {
    store[name] = {};
    await expect(startPhonePairing()).rejects.toThrow("local wallet");
    expect(await getPhoneCompanion()).toEqual({ status: "disconnected" });
    delete store[name];
  }
});
