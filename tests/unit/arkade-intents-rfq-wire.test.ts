import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from "nostr-tools/pure";
import { decrypt, encrypt, getConversationKey } from "nostr-tools/nip44";
import { nostrRfqTransport } from "@arkade-os/swap/nostr";

/**
 * The Arkade Intents RFQ wire, against a deterministic solver.
 *
 * Everything above the transport is covered by the popup tests, which fake
 * the background. This covers the layer underneath that nothing else touches:
 * what our configuration actually puts on a relay. It runs a real Nostr relay
 * (minimal NIP-01) and a real solver keypair in-process, so the assertions are
 * about bytes on the wire rather than about a mock's arguments.
 *
 * Three properties matter, and all three are things an operator has to
 * configure elsewhere:
 *  - the relay must forward ephemeral kind 24859 (NIP-01),
 *  - it is addressed with a `p` tag to the pinned solver, so a relay serving
 *    many solvers routes it and no other solver can answer;
 *  - the payload is NIP-44 sealed to that solver, so an invoice the user is
 *    paying is not readable by the relay operator.
 *
 * No Arkade server is involved: quoting is a pure message exchange, and the
 * covenant derivation that needs arkd happens after a quote comes back.
 */

const SOLVER_SECRET = generateSecretKey();
const SOLVER_PUBKEY = getPublicKey(SOLVER_SECRET);

/** Well under each test's own timeout, so a missing reply fails the test that caused it. */
const REPLY_TIMEOUT_MS = 3000;

/** Directed RFQ traffic — provisional in the spec, ephemeral by design. */
const RFQ_DIRECTED_KIND = 24859;

interface Relay {
  url: string;
  /** Every event the client published, in order. */
  published: Event[];
  /** Reply to a client request, sealed to the client's transport key. */
  replyTo(request: Event, payload: Record<string, unknown>): void;
  close(): Promise<void>;
}

async function startRelay(): Promise<Relay> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const published: Event[] = [];
  const sockets = new Set<WsSocket>();
  // A pool drops events whose subscription id it never opened, so replies
  // have to go back on the id the client actually asked with.
  const subscriptions = new Map<WsSocket, Set<string>>();

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("message", (raw) => {
      let frame: unknown;
      try {
        frame = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!Array.isArray(frame)) return;
      const [verb] = frame as [string, ...unknown[]];
      if (verb === "REQ") {
        const subscriptionId = String(frame[1]);
        const open = subscriptions.get(socket) ?? new Set<string>();
        open.add(subscriptionId);
        subscriptions.set(socket, open);
        // Nothing stored: an ephemeral kind has no history to replay.
        socket.send(JSON.stringify(["EOSE", subscriptionId]));
        return;
      }
      if (verb === "CLOSE") {
        subscriptions.get(socket)?.delete(String(frame[1]));
        return;
      }
      if (verb === "EVENT") {
        const event = frame[1] as Event;
        published.push(event);
        socket.send(JSON.stringify(["OK", event.id, true, ""]));
      }
    });
    socket.on("close", () => {
      sockets.delete(socket);
      subscriptions.delete(socket);
    });
  });

  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (typeof address === "string" || address === null) throw new Error("no relay port");

  return {
    url: `ws://127.0.0.1:${address.port}`,
    published,
    replyTo(request, payload) {
      const clientPubkey = request.pubkey;
      const conversation = getConversationKey(SOLVER_SECRET, clientPubkey);
      const reply = finalizeEvent(
        {
          kind: RFQ_DIRECTED_KIND,
          created_at: Math.floor(Date.now() / 1000),
          tags: [["p", clientPubkey]],
          content: encrypt(JSON.stringify(payload), conversation),
        },
        SOLVER_SECRET,
      );
      for (const socket of sockets) {
        for (const subscriptionId of subscriptions.get(socket) ?? []) {
          socket.send(JSON.stringify(["EVENT", subscriptionId, reply]));
        }
      }
    },
    async close() {
      for (const socket of sockets) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Decrypt what the client sent to the solver. */
function readRequest(event: Event): Record<string, unknown> {
  const conversation = getConversationKey(SOLVER_SECRET, event.pubkey);
  return JSON.parse(decrypt(event.content, conversation)) as Record<string, unknown>;
}

describe("arkade intents RFQ wire", () => {
  let relay: Relay;
  let transport: ReturnType<typeof nostrRfqTransport>;

  beforeEach(async () => {
    relay = await startRelay();
    transport = nostrRfqTransport({
      relays: [relay.url],
      solverPubkey: SOLVER_PUBKEY,
      timeoutMs: REPLY_TIMEOUT_MS,
    });
  });

  afterEach(async () => {
    await transport.close();
    await relay.close();
  });

  it("publishes an ephemeral, solver-addressed, sealed request", { timeout: 20000 }, async () => {
    const pending = transport.requestQuote({
      v: 1,
      type: "rfq_request",
      rfq_id: "rfq-wire-1",
      pair: "arkade:BTC->lightning:BTC",
      profile: { invoice: "lnbc10u1pexample" },
    });
    // The solver answers so the promise settles; the assertions are about
    // what the client put on the wire before that.
    await expect
      .poll(() => relay.published.length, { timeout: 10000, interval: 100 })
      .toBeGreaterThan(0);
    const request = relay.published[0];

    expect(request.kind).toBe(RFQ_DIRECTED_KIND);
    expect(request.kind).toBeGreaterThanOrEqual(20000);
    expect(request.kind).toBeLessThan(30000);
    expect(request.tags).toContainEqual(["p", SOLVER_PUBKEY]);
    // Sealed, not merely serialized: the relay operator sees no invoice.
    expect(request.content).not.toContain("rfq_request");
    expect(request.content).not.toContain("lnbc10u1pexample");
    expect(readRequest(request)).toMatchObject({
      type: "rfq_request",
      rfq_id: "rfq-wire-1",
      pair: "arkade:BTC->lightning:BTC",
    });

    relay.replyTo(request, {
      v: 1,
      type: "rfq_refusal",
      rfq_id: "rfq-wire-1",
      reason: "route_disabled",
    });
    await expect(pending).rejects.toThrow();
  });

  it(
    "uses a fresh transport key per negotiation, not a wallet identity",
    { timeout: 20000 },
    async () => {
      const other = nostrRfqTransport({
        relays: [relay.url],
        solverPubkey: SOLVER_PUBKEY,
        timeoutMs: REPLY_TIMEOUT_MS,
      });
      // Never answered: the assertion is about the two transport keys, not a
      // quote. Swallow the expected timeout instead of leaving it to reject
      // unobserved once the test has moved on.
      const unanswered = [
        transport.requestQuote({ v: 1, type: "rfq_request", rfq_id: "a", pair: "p" }),
        other.requestQuote({ v: 1, type: "rfq_request", rfq_id: "b", pair: "p" }),
      ].map((pending) => pending.catch(() => undefined));
      try {
        await expect.poll(() => relay.published.length, { timeout: 10000, interval: 100 }).toBe(2);

        // Two negotiations are unlinkable at the relay: nothing ties them to one
        // wallet, which is the point of the transport's per-instance key.
        const [first, second] = relay.published;
        expect(first.pubkey).not.toEqual(second.pubkey);
      } finally {
        await other.close();
        await Promise.all(unanswered);
      }
    },
  );

  it("surfaces a solver quote back to the caller", { timeout: 20000 }, async () => {
    const pending = transport.requestQuote({
      v: 1,
      type: "rfq_request",
      rfq_id: "rfq-wire-2",
      pair: "arkade:BTC->lightning:BTC",
    });
    await expect.poll(() => relay.published.length, { timeout: 10000, interval: 100 }).toBe(1);

    relay.replyTo(relay.published[0], {
      v: 1,
      type: "rfq_quote",
      rfq_id: "rfq-wire-2",
      pair: "arkade:BTC->lightning:BTC",
      from_amount: 1005,
      to_amount: 1000,
      solver_pubkey: SOLVER_PUBKEY,
      valid_until: Math.floor(Date.now() / 1000) + 600,
      refund_locktime: Math.floor(Date.now() / 1000) + 5400,
      profile: { payment_hash: "bb".repeat(32) },
    });

    await expect(pending).resolves.toMatchObject({
      type: "rfq_quote",
      rfq_id: "rfq-wire-2",
      from_amount: 1005,
      to_amount: 1000,
    });
  });
});
