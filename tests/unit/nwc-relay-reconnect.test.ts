import { finalizeEvent } from "nostr-tools/pure";
import { encrypt } from "nostr-tools/nip04";
import { hexToBytes } from "@noble/hashes/utils.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import { setWalletMnemonic } from "@/background/session";
import {
  hasLiveNwcSubscriptions,
  nwcCloseAll,
  nwcConnect,
  nwcDisconnect,
  nwcGetConnections,
  nwcReconnectDelayMs,
} from "@/protocols/nostr/nwc";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";

class Socket {
  static OPEN = 1;
  static instances: Socket[] = [];
  static stall = false;
  readyState = 0;
  closed = false;
  subscription = "";
  published: Array<ReturnType<typeof finalizeEvent>> = [];
  listeners: Record<string, Array<(e: { data?: string }) => void>> = {};
  constructor() {
    Socket.instances.push(this);
    if (!Socket.stall) queueMicrotask(() => this.open());
  }
  open() {
    if (this.closed) return;
    this.readyState = 1;
    this.emit("open", {});
  }
  addEventListener(t: string, h: (e: { data?: string }) => void) {
    (this.listeners[t] ??= []).push(h);
  }
  removeEventListener(t: string, h: (e: { data?: string }) => void) {
    this.listeners[t] = (this.listeners[t] ?? []).filter((x) => x !== h);
  }
  emit(t: string, e: { data?: string }) {
    for (const h of [...(this.listeners[t] ?? [])]) h(e);
  }
  send(raw: string) {
    const p = JSON.parse(raw);
    if (p[0] === "REQ") this.subscription = p[1];
    if (p[0] === "EVENT") {
      this.published.push(p[1]);
      queueMicrotask(() =>
        this.emit("message", { data: JSON.stringify(["OK", p[1].id, true, ""]) }),
      );
    }
  }
  close() {
    this.closed = true;
    this.readyState = 3;
    this.emit("close", {});
  }
}

const adapter = { protocolName: "SPARK", getBtcBalance: async () => ({ total: 4242 }) };
const manager = { getActiveAdapter: () => adapter } as unknown as ProtocolManager;
const connect = () =>
  nwcConnect({
    relayUrl: "wss://relay.example.com",
    protocolManager: manager,
    showUserConfirmation: vi.fn(),
  });

beforeEach(() => {
  clearStorage();
  Socket.instances = [];
  Socket.stall = false;
  vi.stubGlobal("WebSocket", Socket);
  setWalletMnemonic(
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
  );
});

afterEach(async () => {
  for (const c of await nwcGetConnections()) await nwcDisconnect(c.pubkey);
  await nwcCloseAll();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("NWC relay reconnect", () => {
  it("backs off exponentially up to five minutes", () => {
    expect([1, 2, 3, 4].map(nwcReconnectDelayMs)).toEqual([5_000, 10_000, 20_000, 40_000]);
    expect(nwcReconnectDelayMs(20)).toBe(5 * 60_000);
    expect(nwcReconnectDelayMs(1_000)).toBe(5 * 60_000);
  });

  it("keeps retrying after a failed reconnect and reports the real state", async () => {
    vi.useFakeTimers();
    await connect();
    expect((await nwcGetConnections())[0].status).toBe("connected");

    Socket.stall = true;
    Socket.instances[0].close(); // relay drops, e.g. laptop sleep
    expect((await nwcGetConnections())[0].status).toBe("reconnecting");

    await vi.advanceTimersByTimeAsync(15_000); // health tick starts a reconnect
    await vi.advanceTimersByTimeAsync(10_000); // that attempt times out
    expect(Socket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5_000); // first retry, also stalls and times out
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Socket.instances).toHaveLength(3);
    expect((await nwcGetConnections())[0].status).toBe("reconnecting");
    // The worker must stay up for the pending retry.
    expect(hasLiveNwcSubscriptions()).toBe(true);

    Socket.stall = false; // relay is reachable again
    await vi.advanceTimersByTimeAsync(10_000); // second retry after 10 s
    expect(Socket.instances).toHaveLength(4);
    expect(Socket.instances[3].subscription).not.toBe("");
    expect((await nwcGetConnections())[0].status).toBe("connected");
    expect(hasLiveNwcSubscriptions()).toBe(true);
  });

  it("closes a reconnecting relay when the connection is revoked meanwhile", async () => {
    vi.useFakeTimers();
    const { uri, connection } = await connect();
    const clientSecret = new URL(
      uri.replace("nostr+walletconnect://", "https://"),
    ).searchParams.get("secret")!;
    Socket.stall = true;
    Socket.instances[0].close();
    await vi.advanceTimersByTimeAsync(15_000); // reconnect in flight
    expect(Socket.instances).toHaveLength(2);

    await nwcDisconnect(connection.pubkey);
    const late = Socket.instances[1];
    late.open(); // the handshake completes after the revoke
    await vi.advanceTimersByTimeAsync(0);

    expect(late.closed).toBe(true);
    expect(late.subscription).toBe("");
    expect(hasLiveNwcSubscriptions()).toBe(false);

    const sk = hexToBytes(clientSecret);
    const request = finalizeEvent(
      {
        kind: 23194,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["p", connection.pubkey]],
        content: encrypt(sk, connection.pubkey, JSON.stringify({ method: "get_balance" })),
      },
      sk,
    );
    late.emit("message", { data: JSON.stringify(["EVENT", late.subscription, request]) });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(late.published.filter((event) => event.kind === 23195)).toHaveLength(0);
    // No further reconnect attempts for a revoked connection.
    expect(Socket.instances).toHaveLength(2);
  });

  it("stops retrying once the wallet locks", async () => {
    vi.useFakeTimers();
    await connect();
    Socket.stall = true;
    Socket.instances[0].close();
    await vi.advanceTimersByTimeAsync(25_000); // one failed reconnect
    expect(Socket.instances).toHaveLength(2);

    await nwcCloseAll();
    Socket.stall = false;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(Socket.instances).toHaveLength(2);
    expect(hasLiveNwcSubscriptions()).toBe(false);
  });
});
