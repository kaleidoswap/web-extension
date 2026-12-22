/**
 * NIP-46 bunker permission model.
 *
 * Before this fix, every authorized bunker client re-prompted on *every*
 * sign_event/nip04/nip44 request forever — there was no standing consent and
 * no cleanup when the bunker was revoked, unlike NIP-07 dApp origins which
 * get a permission record + "remember this" support. These tests drive the
 * same permission-store primitives NIP-07 uses (getNostrConsentDecision /
 * grantNostrConsent) through the bunker's `dispatch` + `resolveBunkerConfirmation`
 * to confirm bunker clients now get equivalent treatment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { bytesToHex } from "@noble/hashes/utils.js";

import {
  dispatch,
  bunkerConsentOrigin,
  resolveBunkerConfirmation,
  nip46Disconnect,
  nip46Generate,
  handleRequest,
  claimNip46EventId,
  type Nip46Request,
} from "@/protocols/nostr/nip46";
import {
  isApprovedWebAppOrigin,
  getNostrConsentDecision,
  approveWebAppOrigin,
  blockWebAppOrigin,
} from "@/background/permission-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage } from "./setup";
import type { NwcRelay } from "@/protocols/nostr/nwc";
import type { Event } from "nostr-tools/core";

const g = globalThis as unknown as { chrome: Record<string, any> };
g.chrome.alarms = {
  create: vi.fn(),
  clear: vi.fn(),
};

const SIGNER_SECRET = generateSecretKey();
const SIGNER_KEYS = {
  privateKey: bytesToHex(SIGNER_SECRET),
  publicKey: getPublicKey(SIGNER_SECRET),
};
const CLIENT_PUBKEY = "b".repeat(64);

function baseSession() {
  return {
    signerPubkey: SIGNER_KEYS.publicKey,
    relay: "wss://relay.example.com",
    secret: "sekret",
    createdAt: Date.now(),
    authorizedClients: [] as string[],
  };
}

function connectRequest(): Nip46Request {
  return { id: "req-1", method: "connect", params: [SIGNER_KEYS.publicKey, "sekret"] };
}

/** Connect CLIENT_PUBKEY with the right secret and the user's approval. */
async function connectApprovedClient(session = baseSession()) {
  await chrome.storage.local.set({ [STORAGE_KEYS.NIP46_SESSION]: session });
  return dispatch({
    request: connectRequest(),
    session,
    clientPubkey: CLIENT_PUBKEY,
    keys: SIGNER_KEYS,
    signerPriv: SIGNER_SECRET,
    confirm: vi.fn().mockResolvedValue(true),
    approveClient: vi.fn().mockResolvedValue(true),
  });
}

describe("bunker permission model", () => {
  beforeEach(() => {
    clearStorage();
    vi.clearAllMocks();
  });

  it("grants a permission-store record for the client on connect (parity with NIP-07 origin approval)", async () => {
    await expect(isApprovedWebAppOrigin(bunkerConsentOrigin(CLIENT_PUBKEY))).resolves.toBe(false);

    await connectApprovedClient();

    await expect(isApprovedWebAppOrigin(bunkerConsentOrigin(CLIENT_PUBKEY))).resolves.toBe(true);
  });

  it("prompts on the first sign_event request and skips the prompt after a remembered allow", async () => {
    const consentOrigin = bunkerConsentOrigin(CLIENT_PUBKEY);
    // A connect must precede standing consent — mirrors approveWebAppOrigin
    // being a no-op unless the origin already has a record.
    await connectApprovedClient();

    const showUserConfirmation = vi.fn().mockResolvedValue({
      approved: true,
      data: { remember: true, rememberScope: "op" },
    });

    const firstDecision = await resolveBunkerConfirmation({
      consentOrigin,
      op: { type: "sign", kind: 1 },
      data: { type: "NOSTR_SIGN_EVENT", domain: "Nostr Connect (bunker)", params: { kind: 1 } },
      showUserConfirmation,
    });
    expect(firstDecision).toBe(true);
    expect(showUserConfirmation).toHaveBeenCalledTimes(1);

    await expect(getNostrConsentDecision(consentOrigin, { type: "sign", kind: 1 })).resolves.toBe(
      "allow",
    );

    const secondDecision = await resolveBunkerConfirmation({
      consentOrigin,
      op: { type: "sign", kind: 1 },
      data: { type: "NOSTR_SIGN_EVENT", domain: "Nostr Connect (bunker)", params: { kind: 1 } },
      showUserConfirmation,
    });
    expect(secondDecision).toBe(true);
    // No second prompt — the standing consent short-circuits it.
    expect(showUserConfirmation).toHaveBeenCalledTimes(1);

    // A different event kind was never remembered, so it still prompts.
    const thirdDecision = await resolveBunkerConfirmation({
      consentOrigin,
      op: { type: "sign", kind: 30023 },
      data: {
        type: "NOSTR_SIGN_EVENT",
        domain: "Nostr Connect (bunker)",
        params: { kind: 30023 },
      },
      showUserConfirmation,
    });
    expect(thirdDecision).toBe(true);
    expect(showUserConfirmation).toHaveBeenCalledTimes(2);
  });

  it("remembers an 'always reject' decision and auto-denies without prompting again", async () => {
    const consentOrigin = bunkerConsentOrigin(CLIENT_PUBKEY);
    await connectApprovedClient();

    const showUserConfirmation = vi
      .fn()
      .mockResolvedValue({ approved: false, data: { remember: true } });

    const decision = await resolveBunkerConfirmation({
      consentOrigin,
      op: { type: "nip04Decrypt" },
      data: { type: "NOSTR_NIP04_DECRYPT", domain: "Nostr Connect (bunker)", params: {} },
      showUserConfirmation,
    });
    expect(decision).toBe(false);

    const secondDecision = await resolveBunkerConfirmation({
      consentOrigin,
      op: { type: "nip04Decrypt" },
      data: { type: "NOSTR_NIP04_DECRYPT", domain: "Nostr Connect (bunker)", params: {} },
      showUserConfirmation,
    });
    expect(secondDecision).toBe(false);
    expect(showUserConfirmation).toHaveBeenCalledTimes(1);
  });

  it("revokes standing consent for every authorized client when the bunker is disconnected", async () => {
    const consentOrigin = bunkerConsentOrigin(CLIENT_PUBKEY);
    await connectApprovedClient();
    await expect(isApprovedWebAppOrigin(consentOrigin)).resolves.toBe(true);

    // The approved client is persisted in the stored session.
    const stored = await chrome.storage.local.get(STORAGE_KEYS.NIP46_SESSION);
    expect(stored[STORAGE_KEYS.NIP46_SESSION].authorizedClients).toContain(CLIENT_PUBKEY);

    await nip46Disconnect();

    await expect(isApprovedWebAppOrigin(consentOrigin)).resolves.toBe(false);
  });
});

describe("bunker locked-wallet + block-list gates (handleRequest)", () => {
  const NEVER_CALL_RELAY = {
    connected: true,
    publish: vi.fn(async () => {
      throw new Error("must not publish — request should have been dropped");
    }),
    subscribe: vi.fn(() => {
      throw new Error("must not subscribe");
    }),
    close: vi.fn(),
  } as unknown as NwcRelay;

  function fakeIncomingEvent(pubkey: string): Event {
    // The locked/blocked gates run before decryption, so the content just
    // needs to exist — it's never parsed in these tests.
    return {
      id: "e".repeat(64),
      pubkey,
      kind: 24133,
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content: "irrelevant-ciphertext",
      sig: "0".repeat(128),
    };
  }

  beforeEach(async () => {
    clearStorage();
    vi.clearAllMocks();
    await chrome.storage.local.set({ [STORAGE_KEYS.NIP46_SESSION]: baseSession() });
  });

  it("does NOT prompt to unlock for a client that never authorized (connect never happened)", async () => {
    const getWalletSecret = vi.fn().mockReturnValue(null);
    const showUserConfirmation = vi.fn();

    await handleRequest(
      fakeIncomingEvent(CLIENT_PUBKEY),
      getWalletSecret,
      showUserConfirmation,
      NEVER_CALL_RELAY,
    );

    expect(showUserConfirmation).not.toHaveBeenCalled();
  });

  it("prompts to unlock for a client that already authorized (known client) while locked", async () => {
    const session = { ...baseSession(), authorizedClients: [CLIENT_PUBKEY] };
    await chrome.storage.local.set({ [STORAGE_KEYS.NIP46_SESSION]: session });
    const getWalletSecret = vi.fn().mockReturnValue(null);
    // Deny the unlock so the request stops right after — we only care that
    // the prompt was shown, not the rest of the (unreachable) dispatch flow.
    const showUserConfirmation = vi.fn().mockResolvedValue({ approved: false });

    await handleRequest(
      fakeIncomingEvent(CLIENT_PUBKEY),
      getWalletSecret,
      showUserConfirmation,
      NEVER_CALL_RELAY,
    );

    expect(showUserConfirmation).toHaveBeenCalledTimes(1);
    expect(showUserConfirmation.mock.calls[0][0]).toMatchObject({ type: "UNLOCK_WALLET" });
  });

  it("drops a request from a blocked client even if it was previously authorized", async () => {
    const session = { ...baseSession(), authorizedClients: [CLIENT_PUBKEY] };
    await chrome.storage.local.set({ [STORAGE_KEYS.NIP46_SESSION]: session });
    const consentOrigin = bunkerConsentOrigin(CLIENT_PUBKEY);
    await approveWebAppOrigin(consentOrigin);
    await blockWebAppOrigin(consentOrigin);

    const getWalletSecret = vi.fn().mockReturnValue("some-secret");
    const showUserConfirmation = vi.fn();

    await handleRequest(
      fakeIncomingEvent(CLIENT_PUBKEY),
      getWalletSecret,
      showUserConfirmation,
      NEVER_CALL_RELAY,
    );

    expect(showUserConfirmation).not.toHaveBeenCalled();
  });
});

describe("nip46Generate cleans up the previous session's consent on regenerate", () => {
  const MNEMONIC =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

  /** Minimal fake relay socket so nip46Generate's openSigner()/connectRelay()
   * can complete without a real network connection. */
  class FakeRelaySocket {
    static OPEN = 1;
    readyState = 1;
    private listeners: Record<string, Array<(ev: { data?: string }) => void>> = {};
    constructor(_url: string) {
      queueMicrotask(() => this.dispatch("open", {}));
    }
    addEventListener(type: string, handler: (ev: { data?: string }) => void) {
      (this.listeners[type] ??= []).push(handler);
    }
    removeEventListener(type: string, handler: (ev: { data?: string }) => void) {
      this.listeners[type] = (this.listeners[type] || []).filter((h) => h !== handler);
    }
    send() {
      /* no-op — the test never simulates an incoming relay event */
    }
    close() {
      this.dispatch("close", {});
    }
    private dispatch(type: string, ev: { data?: string }) {
      for (const handler of this.listeners[type] || []) handler(ev);
    }
  }

  const g2 = globalThis as unknown as { WebSocket: unknown };
  let originalWebSocket: unknown;

  beforeEach(() => {
    clearStorage();
    vi.clearAllMocks();
    originalWebSocket = g2.WebSocket;
    g2.WebSocket = FakeRelaySocket;
  });

  afterEach(() => {
    g2.WebSocket = originalWebSocket;
  });

  it("revokes the outgoing session's client consent when regenerating without an explicit disconnect", async () => {
    const getWalletSecret = vi.fn().mockReturnValue(MNEMONIC);
    const showUserConfirmation = vi.fn().mockResolvedValue({ approved: true });

    const first = await nip46Generate({ getWalletSecret, showUserConfirmation });
    const firstSignerPubkey = first.session.signerPubkey;

    // Authorize a client under the first session directly in storage (bypassing
    // a full relay round trip, which isn't the point of this test).
    const storedFirst = await chrome.storage.local.get(STORAGE_KEYS.NIP46_SESSION);
    const firstSession = storedFirst[STORAGE_KEYS.NIP46_SESSION];
    firstSession.authorizedClients = [CLIENT_PUBKEY];
    await chrome.storage.local.set({ [STORAGE_KEYS.NIP46_SESSION]: firstSession });
    const consentOrigin = bunkerConsentOrigin(CLIENT_PUBKEY);
    await approveWebAppOrigin(consentOrigin);
    await expect(isApprovedWebAppOrigin(consentOrigin)).resolves.toBe(true);

    // Regenerate WITHOUT calling nip46Disconnect first — simulates the user
    // hitting "Generate new bunker connection" again from settings.
    const second = await nip46Generate({ getWalletSecret, showUserConfirmation });
    expect(second.session.signerPubkey).toBe(firstSignerPubkey); // same identity, new secret/session

    await expect(isApprovedWebAppOrigin(consentOrigin)).resolves.toBe(false);
  });
});

describe("replay guard (claimNip46EventId)", () => {
  it("claims a fresh event id once and rejects the same id on replay", () => {
    // Deterministic, non-colliding ids for this test run.
    const id = "replay-guard-test-event-id-0001";
    expect(claimNip46EventId(id)).toBe(true); // first delivery: serviced
    expect(claimNip46EventId(id)).toBe(false); // replay: dropped
    expect(claimNip46EventId(id)).toBe(false);
  });

  it("does not dedup on an empty id (nothing to key on)", () => {
    expect(claimNip46EventId("")).toBe(true);
    expect(claimNip46EventId("")).toBe(true);
  });

  it("treats distinct ids independently", () => {
    const a = "replay-guard-test-event-id-A";
    const b = "replay-guard-test-event-id-B";
    expect(claimNip46EventId(a)).toBe(true);
    expect(claimNip46EventId(b)).toBe(true);
    expect(claimNip46EventId(a)).toBe(false);
    expect(claimNip46EventId(b)).toBe(false);
  });
});
