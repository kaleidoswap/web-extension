/**
 * NIP-46 signer: single-use connect secret with user approval of each new
 * client, client names in prompts, per-client revoke, answering across a
 * wallet lock, and no repeated prompts after a worker restart.
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nsecEncode } from "nostr-tools/nip19";
import { decrypt, encrypt, getConversationKey } from "nostr-tools/nip44";
import { encrypt as nip04Encrypt } from "nostr-tools/nip04";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";

const { connectRelay, relay, subscription } = vi.hoisted(() => {
  const subscription = { close: vi.fn() };
  const relay = {
    connected: true,
    publish: vi.fn(async (_event: unknown) => {}),
    subscribe: vi.fn(() => subscription),
    close: vi.fn(),
  };
  return { connectRelay: vi.fn(async () => relay), relay, subscription };
});
vi.mock("@/protocols/nostr/nwc", () => ({ connectRelay }));

const g = globalThis as unknown as { chrome: Record<string, any> };
g.chrome.alarms = { create: vi.fn(), clear: vi.fn() };

const signerPriv = generateSecretKey();
const nsec = nsecEncode(signerPriv);
const signerPubkey = getPublicKey(signerPriv);
const RELAY = "wss://relay.example.test";
const FIRST_SECRET = "first-connect-secret";

type Prompt = { type: string; domain: string; params: Record<string, unknown> };

function requestEvent(
  clientPriv: Uint8Array,
  body: object,
  options: { algo?: "nip44" | "nip04"; createdAt?: number } = {},
) {
  const json = JSON.stringify(body);
  const content =
    options.algo === "nip04"
      ? nip04Encrypt(clientPriv, signerPubkey, json)
      : encrypt(json, getConversationKey(clientPriv, signerPubkey));
  return finalizeEvent(
    {
      created_at: options.createdAt ?? Math.floor(Date.now() / 1000),
      kind: 24133,
      tags: [["p", signerPubkey]],
      content,
    },
    clientPriv,
  );
}

function responsesTo(
  clientPriv: Uint8Array,
): Array<{ id: string; result: string; error?: string }> {
  const clientPubkey = getPublicKey(clientPriv);
  return relay.publish.mock.calls
    .map(([event]) => event as { content: string; tags: string[][] })
    .filter((event) => event.tags.some((tag) => tag[0] === "p" && tag[1] === clientPubkey))
    .map((event) =>
      JSON.parse(decrypt(event.content, getConversationKey(clientPriv, signerPubkey))),
    );
}

function lastResponse(clientPriv: Uint8Array) {
  return responsesTo(clientPriv).at(-1);
}

async function storedSession() {
  return (await chrome.storage.local.get(STORAGE_KEYS.NIP46_SESSION))[STORAGE_KEYS.NIP46_SESSION];
}

async function loadSigner() {
  const wallet = await import("@/background/session");
  await wallet.cacheSession({ mnemonic: nsec });
  return import("@/protocols/nostr/nip46");
}

async function setup() {
  await chrome.storage.local.set({
    [STORAGE_KEYS.NIP46_SESSION]: {
      signerPubkey,
      relay: RELAY,
      secret: "session-token",
      connectSecret: FIRST_SECRET,
      createdAt: Date.now(),
      authorizedClients: [],
    },
  });
  return loadSigner();
}

const getSecret = () => nsec;
const signNote = (content: string) =>
  JSON.stringify({ kind: 1, tags: [], content, created_at: Math.floor(Date.now() / 1000) });

function promptRecorder(answer: (prompt: Prompt) => boolean = () => true) {
  const prompts: Prompt[] = [];
  const show = vi.fn(async (prompt: Prompt) => {
    prompts.push(prompt);
    return { approved: answer(prompt) };
  });
  return { prompts, show };
}

beforeEach(() => {
  vi.resetModules();
  clearStorage();
  relay.publish.mockClear();
  relay.subscribe.mockClear();
  relay.close.mockClear();
  subscription.close.mockClear();
});

describe("connect: single-use secret and user approval", () => {
  it("asks the user to approve a new client, then replaces the secret", async () => {
    const nip46 = await setup();
    const { prompts, show } = promptRecorder();
    const client = generateSecretKey();

    await nip46.handleRequest(
      requestEvent(client, { id: "c1", method: "connect", params: [signerPubkey, FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );

    expect(lastResponse(client)).toMatchObject({ id: "c1", result: "ack" });
    expect(prompts).toHaveLength(1);
    expect(prompts[0].type).toBe("NIP46_CONNECT");
    expect(prompts[0].params.clientPubkey).toBe(getPublicKey(client));

    const session = await storedSession();
    expect(session.authorizedClients).toEqual([getPublicKey(client)]);
    expect(session.connectSecret).toMatch(/^[0-9a-f]{32}$/);
    expect(session.connectSecret).not.toBe(FIRST_SECRET);
    // The session identity is unchanged, so remembered choices stay valid.
    expect(session.secret).toBe("session-token");

    const view = await nip46.nip46GetSession();
    expect(view?.connectionUri).toContain(`secret=${session.connectSecret}`);
    expect(view?.connectionUri).not.toContain(FIRST_SECRET);
  });

  it("refuses a second client that presents a secret already used", async () => {
    const nip46 = await setup();
    const { show } = promptRecorder();
    const first = generateSecretKey();
    const second = generateSecretKey();
    const connect = (client: Uint8Array, id: string) =>
      nip46.handleRequest(
        requestEvent(client, { id, method: "connect", params: [signerPubkey, FIRST_SECRET] }),
        getSecret,
        show,
        relay as never,
      );

    await connect(first, "a");
    await connect(second, "b");

    expect(lastResponse(second)).toMatchObject({ id: "b", error: "Invalid connection secret" });
    expect(show).toHaveBeenCalledTimes(1);
    expect((await storedSession()).authorizedClients).toEqual([getPublicKey(first)]);
  });

  it("does not prompt for a wrong secret and keeps the secret when the user rejects", async () => {
    const nip46 = await setup();
    const { show } = promptRecorder(() => false);
    const client = generateSecretKey();

    await nip46.handleRequest(
      requestEvent(client, { id: "w", method: "connect", params: [signerPubkey, "guess"] }),
      getSecret,
      show,
      relay as never,
    );
    expect(show).not.toHaveBeenCalled();
    expect(lastResponse(client)?.error).toBe("Invalid connection secret");

    await nip46.handleRequest(
      requestEvent(client, { id: "r", method: "connect", params: [signerPubkey, FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );
    expect(show).toHaveBeenCalledTimes(1);
    expect(lastResponse(client)?.error).toBe("User rejected the connection");
    const session = await storedSession();
    expect(session.authorizedClients).toEqual([]);
    expect(session.connectSecret).toBe(FIRST_SECRET);
  });

  it("acks an approved client that connects again, without a secret or prompt", async () => {
    const nip46 = await setup();
    const { show } = promptRecorder();
    const client = generateSecretKey();
    await nip46.handleRequest(
      requestEvent(client, { id: "1", method: "connect", params: [signerPubkey, FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );
    await nip46.handleRequest(
      requestEvent(client, { id: "2", method: "connect", params: [signerPubkey] }),
      getSecret,
      show,
      relay as never,
    );
    expect(lastResponse(client)).toMatchObject({ id: "2", result: "ack" });
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("refuses a connect addressed to another remote signer", async () => {
    const nip46 = await setup();
    const { show } = promptRecorder();
    const client = generateSecretKey();
    await nip46.handleRequest(
      requestEvent(client, { id: "x", method: "connect", params: ["00".repeat(32), FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );
    expect(show).not.toHaveBeenCalled();
    expect(lastResponse(client)?.error).toBe("Unknown remote signer");
  });

  it("does not answer requests from a client that was never approved", async () => {
    const nip46 = await setup();
    const { show } = promptRecorder();
    const client = generateSecretKey();
    await nip46.handleRequest(
      requestEvent(client, { id: "s", method: "sign_event", params: [signNote("hi")] }),
      getSecret,
      show,
      relay as never,
    );
    expect(show).not.toHaveBeenCalled();
    expect(responsesTo(client)).toEqual([]);
  });
});

describe("client names in prompts", () => {
  it("names the client by its connect metadata and npub, distinct per client", async () => {
    const nip46 = await setup();
    const { prompts, show } = promptRecorder();
    const named = generateSecretKey();
    const anonymous = generateSecretKey();

    await nip46.handleRequest(
      requestEvent(named, {
        id: "c",
        method: "connect",
        params: [signerPubkey, FIRST_SECRET, "sign_event:1", JSON.stringify({ name: "Coracle" })],
      }),
      getSecret,
      show,
      relay as never,
    );
    const nextSecret = (await storedSession()).connectSecret;
    await nip46.handleRequest(
      requestEvent(anonymous, { id: "c", method: "connect", params: [signerPubkey, nextSecret] }),
      getSecret,
      show,
      relay as never,
    );

    const namedNpub = nip46.shortNpub(getPublicKey(named));
    const anonymousNpub = nip46.shortNpub(getPublicKey(anonymous));
    expect(namedNpub).toMatch(/^npub1[0-9a-z]{8}…[0-9a-z]{6}$/);
    expect(prompts[0].domain).toBe(`Nostr Connect: Coracle (${namedNpub})`);
    expect(prompts[1].domain).toBe(`Nostr Connect: ${anonymousNpub}`);

    await nip46.handleRequest(
      requestEvent(named, { id: "s1", method: "sign_event", params: [signNote("a")] }),
      getSecret,
      show,
      relay as never,
    );
    await nip46.handleRequest(
      requestEvent(anonymous, { id: "s2", method: "sign_event", params: [signNote("b")] }),
      getSecret,
      show,
      relay as never,
    );
    expect(prompts[2]).toMatchObject({
      type: "NOSTR_SIGN_EVENT",
      domain: `Nostr Connect: Coracle (${namedNpub})`,
    });
    expect(prompts[3]).toMatchObject({
      type: "NOSTR_SIGN_EVENT",
      domain: `Nostr Connect: ${anonymousNpub}`,
    });

    const view = await nip46.nip46GetSession();
    expect(view?.clients).toEqual([
      expect.objectContaining({ pubkey: getPublicKey(named), name: "Coracle", npub: namedNpub }),
      expect.objectContaining({ pubkey: getPublicKey(anonymous), npub: anonymousNpub }),
    ]);
  });

  it("strips control characters from a client name and caps its length", async () => {
    const nip46 = await setup();
    const { prompts, show } = promptRecorder();
    const client = generateSecretKey();
    await nip46.handleRequest(
      requestEvent(client, {
        id: "c",
        method: "connect",
        params: [
          signerPubkey,
          FIRST_SECRET,
          "",
          JSON.stringify({ name: `‮Ap\u0000p ${"x".repeat(80)}` }),
        ],
      }),
      getSecret,
      show,
      relay as never,
    );
    expect(prompts[0].params.clientName).toMatch(/^App x+…$/);
    expect(String(prompts[0].params.clientName)).toHaveLength(48);
  });
});

describe("per-client revoke", () => {
  it("stops serving a revoked client and refuses its old secret", async () => {
    const nip46 = await setup();
    const permissions = await import("@/background/permission-store");
    const { show } = promptRecorder();
    const kept = generateSecretKey();
    const revoked = generateSecretKey();

    await nip46.handleRequest(
      requestEvent(revoked, { id: "c", method: "connect", params: [signerPubkey, FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );
    const keptSecret = (await storedSession()).connectSecret;
    await nip46.handleRequest(
      requestEvent(kept, { id: "c", method: "connect", params: [signerPubkey, keptSecret] }),
      getSecret,
      show,
      relay as never,
    );

    await expect(nip46.nip46RevokeClient(getPublicKey(revoked))).resolves.toEqual({
      success: true,
    });
    const session = await storedSession();
    expect(session.authorizedClients).toEqual([getPublicKey(kept)]);
    expect(session.clients).not.toHaveProperty(getPublicKey(revoked));
    await expect(
      permissions.isApprovedWebAppOrigin(nip46.bunkerConsentOrigin(getPublicKey(revoked))),
    ).resolves.toBe(false);
    await expect(
      permissions.isApprovedWebAppOrigin(nip46.bunkerConsentOrigin(getPublicKey(kept))),
    ).resolves.toBe(true);

    const promptsBefore = show.mock.calls.length;
    await nip46.handleRequest(
      requestEvent(revoked, { id: "s", method: "sign_event", params: [signNote("x")] }),
      getSecret,
      show,
      relay as never,
    );
    for (const secret of [FIRST_SECRET, keptSecret]) {
      await nip46.handleRequest(
        requestEvent(revoked, {
          id: `again-${secret}`,
          method: "connect",
          params: [signerPubkey, secret],
        }),
        getSecret,
        show,
        relay as never,
      );
      expect(lastResponse(revoked)?.error).toBe("Invalid connection secret");
    }
    expect(show.mock.calls.length).toBe(promptsBefore);
    expect(responsesTo(revoked).some((response) => response.id === "s")).toBe(false);

    // The current secret still lets it ask again — and the user is asked.
    await nip46.handleRequest(
      requestEvent(revoked, {
        id: "fresh",
        method: "connect",
        params: [signerPubkey, session.connectSecret],
      }),
      getSecret,
      show,
      relay as never,
    );
    expect(show.mock.calls.length).toBe(promptsBefore + 1);
    expect(show.mock.calls.at(-1)?.[0]).toMatchObject({ type: "NIP46_CONNECT" });
  });

  it("requires a new approval when the client's permission was removed elsewhere", async () => {
    const nip46 = await setup();
    const permissions = await import("@/background/permission-store");
    const { show } = promptRecorder();
    const client = generateSecretKey();
    await nip46.handleRequest(
      requestEvent(client, { id: "1", method: "connect", params: [signerPubkey, FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );
    await permissions.revokeWebAppOrigin(nip46.bunkerConsentOrigin(getPublicKey(client)));

    await nip46.handleRequest(
      requestEvent(client, { id: "2", method: "connect", params: [signerPubkey, FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );
    expect(lastResponse(client)?.error).toBe("Invalid connection secret");
    await expect(
      permissions.isApprovedWebAppOrigin(nip46.bunkerConsentOrigin(getPublicKey(client))),
    ).resolves.toBe(false);
  });
});

describe("session continuity", () => {
  it("keeps the relay subscription across a wallet lock and asks to unlock", async () => {
    const nip46 = await setup();
    const { show } = promptRecorder();
    const client = generateSecretKey();
    await nip46.nip46Restore({ getWalletSecret: getSecret, showUserConfirmation: show });
    expect(relay.subscribe).toHaveBeenCalledTimes(1);
    await nip46.handleRequest(
      requestEvent(client, { id: "c", method: "connect", params: [signerPubkey, FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );

    await nip46.nip46Suspend();
    expect(subscription.close).not.toHaveBeenCalled();
    expect(relay.close).not.toHaveBeenCalled();
    expect((await nip46.nip46GetSession())?.connected).toBe(true);

    // Locked: the request is not decrypted until the user unlocks.
    const locked = promptRecorder(() => false);
    const publishedBefore = relay.publish.mock.calls.length;
    await nip46.handleRequest(
      requestEvent(client, { id: "s", method: "sign_event", params: [signNote("x")] }),
      () => null,
      locked.show,
      relay as never,
    );
    expect(locked.prompts).toEqual([
      expect.objectContaining({
        type: "UNLOCK_WALLET",
        params: expect.objectContaining({ reason: "nip46" }),
      }),
    ]);
    expect(relay.publish.mock.calls.length).toBe(publishedBefore);

    // A restore after unlock reuses the open subscription.
    await nip46.nip46Restore({ getWalletSecret: getSecret, showUserConfirmation: show });
    expect(relay.subscribe).toHaveBeenCalledTimes(1);
  });

  it("does not ask again for an answered request after a worker restart", async () => {
    const nip46 = await setup();
    const { show } = promptRecorder();
    const client = generateSecretKey();
    await nip46.handleRequest(
      requestEvent(client, { id: "c", method: "connect", params: [signerPubkey, FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );
    const sign = requestEvent(client, {
      id: "s",
      method: "sign_event",
      params: [signNote("once")],
    });
    await nip46.handleRequest(sign, getSecret, show, relay as never);
    expect(show).toHaveBeenCalledTimes(2);
    expect(lastResponse(client)?.id).toBe("s");

    vi.resetModules();
    const restarted = await loadSigner();
    const publishedBefore = relay.publish.mock.calls.length;
    await restarted.handleRequest(sign, getSecret, show, relay as never);
    expect(show).toHaveBeenCalledTimes(2);
    expect(relay.publish.mock.calls.length).toBe(publishedBefore);
  });

  it("refuses requests older than the replay window", async () => {
    const nip46 = await loadSigner();
    const client = generateSecretKey();
    const now = Math.floor(Date.now() / 1000);
    const fresh = requestEvent(client, { id: "f" });
    const stale = requestEvent(client, { id: "o" }, { createdAt: now - 11 * 60 });
    await expect(nip46.claimNip46Request(fresh, getPublicKey(client))).resolves.toBe(true);
    await expect(nip46.claimNip46Request(fresh, getPublicKey(client))).resolves.toBe(false);
    await expect(nip46.claimNip46Request(stale, getPublicKey(client))).resolves.toBe(false);
  });
});

describe("protocol compatibility", () => {
  it("answers switch_relays with the relay it listens on", async () => {
    const nip46 = await setup();
    const { show } = promptRecorder();
    const client = generateSecretKey();
    await nip46.handleRequest(
      requestEvent(client, { id: "c", method: "connect", params: [signerPubkey, FIRST_SECRET] }),
      getSecret,
      show,
      relay as never,
    );
    await nip46.handleRequest(
      requestEvent(client, { id: "r", method: "switch_relays", params: [] }),
      getSecret,
      show,
      relay as never,
    );
    expect(lastResponse(client)).toMatchObject({ id: "r", result: JSON.stringify([RELAY]) });
  });

  it("accepts only NIP-44 transport encryption", async () => {
    const nip46 = await setup();
    const { show } = promptRecorder();
    const client = generateSecretKey();
    await nip46.handleRequest(
      requestEvent(
        client,
        { id: "c", method: "connect", params: [signerPubkey, FIRST_SECRET] },
        { algo: "nip04" },
      ),
      getSecret,
      show,
      relay as never,
    );
    expect(show).not.toHaveBeenCalled();
    expect(relay.publish).not.toHaveBeenCalled();
  });

  it("issues new sessions with a connect secret separate from the session token", async () => {
    const nip46 = await loadSigner();
    const { session, uri } = await nip46.nip46Generate({
      getWalletSecret: getSecret,
      showUserConfirmation: vi.fn(),
    });
    const stored = await storedSession();
    expect(stored.connectSecret).toMatch(/^[0-9a-f]{32}$/);
    expect(stored.connectSecret).not.toBe(stored.secret);
    expect(uri).toContain(`secret=${stored.connectSecret}`);
    expect(uri).not.toContain(stored.secret);
    expect(session.clients).toEqual([]);
  });
});
