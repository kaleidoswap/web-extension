import { finalizeEvent, getPublicKey } from "nostr-tools/pure";
import { decrypt, encrypt } from "nostr-tools/nip04";
import { hexToBytes } from "@noble/hashes/utils.js";
import { getOriginPermission, setSpendingAllowance } from "@/background/permission-store";
import { nwcPermissionScope } from "@/protocols/nostr/nwc";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// The site wallet checks are covered in nwc-site-wallet.test.ts.
vi.mock("@/background/site-wallet-restore", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSiteWalletRestore(await importOriginal()),
);
vi.mock("@/background/webln-messages", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSitePayableInvoice(await importOriginal()),
);
import { clearStorage, seedStorage } from "./setup";
import { setWalletMnemonic } from "@/background/session";
import {
  nwcConnect,
  nwcDisconnect,
  nwcGetConnections,
  hasLiveNwcSubscriptions,
} from "@/protocols/nostr/nwc";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
class Socket {
  static OPEN = 1;
  static instances: Socket[] = [];
  static stall = false;
  static rejectPublish = false;
  readyState = 0;
  closed = false;
  subscription = "";
  published: Array<ReturnType<typeof finalizeEvent>> = [];
  listeners: Record<string, Array<(e: { data?: string }) => void>> = {};
  constructor() {
    Socket.instances.push(this);
    if (Socket.stall) return;
    queueMicrotask(() => {
      this.readyState = 1;
      this.emit("open", {});
    });
  }
  addEventListener(t: string, h: (e: { data?: string }) => void) {
    (this.listeners[t] ??= []).push(h);
  }
  removeEventListener(t: string, h: (e: { data?: string }) => void) {
    this.listeners[t] = (this.listeners[t] ?? []).filter((x) => x !== h);
  }
  emit(t: string, e: { data?: string }) {
    for (const h of this.listeners[t] ?? []) h(e);
  }
  send(raw: string) {
    const p = JSON.parse(raw);
    if (p[0] === "REQ") this.subscription = p[1];
    if (p[0] === "EVENT") {
      this.published.push(p[1]);
      queueMicrotask(() =>
        this.emit("message", {
          data: JSON.stringify(["OK", p[1].id, !Socket.rejectPublish, ""]),
        }),
      );
    }
  }
  close() {
    this.closed = true;
    this.readyState = 3;
    this.emit("close", {});
  }
}
const adapter = {};
const manager = { getActiveAdapter: () => adapter } as unknown as ProtocolManager;
const connect = () =>
  nwcConnect({
    relayUrl: "wss://relay.example.com",
    protocolManager: manager,
    showUserConfirmation: vi.fn().mockResolvedValue({ approved: false }),
  });
beforeEach(() => {
  clearStorage();
  Socket.instances = [];
  Socket.stall = false;
  Socket.rejectPublish = false;
  vi.stubGlobal("WebSocket", Socket);
  setWalletMnemonic(
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
  );
});
afterEach(async () => {
  for (const c of await nwcGetConnections()) await nwcDisconnect(c.pubkey);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it("closes the live subscription when saving the connection fails", async () => {
  vi.mocked(chrome.storage.local.set).mockRejectedValueOnce(new Error("storage unavailable"));
  await expect(connect()).rejects.toThrow("storage unavailable");
  expect(Socket.instances.every((s) => s.closed)).toBe(true);
  expect(hasLiveNwcSubscriptions()).toBe(false);
  expect(await nwcGetConnections()).toEqual([]);
});
it("grants a new connection balance and history reads with its other defaults", async () => {
  const { connection } = await connect();
  expect((await getOriginPermission(nwcPermissionScope(connection.clientPubkey)))?.methods).toEqual(
    ["readWallet", "sendPayment", "makeInvoice", "signMessage"],
  );
});
it("retains both concurrently created connections", async () => {
  const results = await Promise.all([connect(), connect()]);
  expect((await nwcGetConnections()).map((c) => c.pubkey).sort()).toEqual(
    results.map((c) => c.connection.pubkey).sort(),
  );
});

it("reports a relay handshake timeout and closes the pending socket", async () => {
  vi.useFakeTimers();
  Socket.stall = true;

  const request = connect();
  const failure = expect(request).rejects.toThrow("Connecting to the NWC relay timed out.");
  await vi.advanceTimersByTimeAsync(10_000);
  await failure;
  expect(Socket.instances).toHaveLength(1);
  expect(Socket.instances[0].closed).toBe(true);
  expect(await nwcGetConnections()).toEqual([]);
});

it("reports a rejected relay advertisement without saving the connection", async () => {
  Socket.rejectPublish = true;
  await expect(connect()).rejects.toThrow(
    "The NWC relay did not accept the connection advertisement.",
  );
  expect(Socket.instances[0].closed).toBe(true);
  expect(await nwcGetConnections()).toEqual([]);
});

it("returns a bounded rate-limit response before dispatching an over-quota request", async () => {
  const getActiveAdapter = vi.fn(() => adapter);
  const connected = await nwcConnect({
    relayUrl: "wss://relay.example.com",
    protocolManager: { getActiveAdapter } as unknown as ProtocolManager,
    showUserConfirmation: vi.fn(),
  });
  getActiveAdapter.mockClear();
  const uri = new URL(connected.uri);
  const clientKey = hexToBytes(uri.searchParams.get("secret")!);
  const now = Math.floor(Date.now() / 1000);
  seedStorage({
    nwcRequestClaims: Object.fromEntries(
      Array.from({ length: 2048 }, (_, i) => [`${uri.hostname}:${i}`, { until: now + 100 }]),
    ),
  });
  const request = finalizeEvent(
    {
      kind: 23194,
      created_at: now,
      tags: [["p", uri.hostname]],
      content: await encrypt(clientKey, uri.hostname, JSON.stringify({ method: "get_balance" })),
    },
    clientKey,
  );

  const socket = Socket.instances[0];
  socket.emit("message", { data: JSON.stringify(["EVENT", socket.subscription, request]) });
  const response = await vi.waitFor(() => {
    const event = socket.published.find((event) => event.kind === 23195);
    expect(event).toBeDefined();
    return event!;
  });
  expect(JSON.parse(await decrypt(clientKey, uri.hostname, response.content))).toEqual({
    result_type: "get_balance",
    result: null,
    error: {
      code: "RATE_LIMITED",
      message: "This NWC connection has reached its request limit. Try again later.",
    },
  });
  expect(getActiveAdapter).not.toHaveBeenCalled();
});

it("executes a valid signed payment only once when the relay replays it", async () => {
  const payKeysend = vi.fn().mockResolvedValue({ preimage: "aa".repeat(32) });
  const connected = await nwcConnect({
    relayUrl: "wss://relay.example.com",
    protocolManager: { ...manager, payKeysend } as unknown as ProtocolManager,
    showUserConfirmation: vi.fn().mockResolvedValue({ approved: true }),
  });
  const uri = new URL(connected.uri);
  const secret = hexToBytes(uri.searchParams.get("secret")!);
  await setSpendingAllowance(nwcPermissionScope(getPublicKey(secret)), "BTC", 100);
  const event = finalizeEvent(
    {
      kind: 23194,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["p", uri.hostname]],
      content: await encrypt(
        secret,
        uri.hostname,
        JSON.stringify({
          method: "pay_keysend",
          params: { pubkey: "02" + "11".repeat(32), amount: 1000 },
        }),
      ),
    },
    secret,
  );
  const socket = Socket.instances[0];
  for (let i = 0; i < 3; i++)
    socket.emit("message", { data: JSON.stringify(["EVENT", socket.subscription, event]) });
  await vi.waitFor(() => expect(payKeysend).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(payKeysend).toHaveBeenCalledTimes(1);
});
