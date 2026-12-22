/**
 * Nostr decrypt auto-allow for sites with STANDING decrypt consent.
 *
 * Decrypting runs the user's identity key against attacker-supplied ciphertext,
 * so it is NOT unconditionally allowed — a blanket allow would turn any
 * nostr-capable site into a decryption oracle over the user's DMs. Instead a
 * site with explicit standing nip04/nip44 decrypt consent may decrypt without
 * a per-message prompt. The default posture still prompts on every decrypt.
 * Signing and encryption always prompt unless separately consented.
 *
 * These tests drive the real handler + real crypto (no mocks): a decrypt that
 * resolves at all is the proof there was no prompt, since a popup-gated path
 * would hang forever waiting for an approval that never comes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encrypt as nip04Encrypt } from "nostr-tools/nip04";

import { createBackgroundMessageHandlers } from "@/background/messages";
import {
  approveWebAppOrigin,
  grantNostrConsent,
  setNostrConsentPreset,
} from "@/background/permission-store";
import { setWalletMnemonic } from "@/background/session";
import { resolveActiveNostrKeys } from "@/protocols/nostr/nostr";
import { clearStorage } from "./setup";

// `createBackgroundMessageHandlers` registers `chrome.windows.onRemoved` at
// construction and uses `chrome.runtime.getURL` when opening a confirmation; the
// shared setup mock covers storage/runtime, so stub the windows surface here
// (mirrors background-message-protocol.test.ts).
const g = globalThis as unknown as { chrome: Record<string, any> };
g.chrome.windows = {
  create: vi.fn().mockResolvedValue({ id: 1 }),
  remove: vi.fn().mockResolvedValue(undefined),
  onRemoved: { addListener: vi.fn() },
};
g.chrome.runtime = {
  ...(g.chrome.runtime || {}),
  getURL: vi.fn((p: string) => `chrome-extension://test-extension-id/${p}`),
};

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const ORIGIN = "https://dm-client.example";

function makeHandlers() {
  const adapter = { protocolName: "RGB", isConnected: () => true };
  const protocolManager = {
    getAdapter: () => adapter,
    getActiveAdapter: () => adapter,
    getActiveProtocol: () => "RGB",
    getSupportedProtocols: () => ["RGB"],
  } as any;
  return createBackgroundMessageHandlers({
    protocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => MNEMONIC,
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
}

async function pendingConfirmationId(): Promise<string | undefined> {
  // The confirmation queue is persisted as a record keyed by requestId in
  // chrome.storage.session (falling back to local). Return the newest entry's id.
  for (const area of [chrome.storage.session, chrome.storage.local]) {
    if (!area) continue;
    const stored = await area.get("pendingConfirmations");
    const record = stored.pendingConfirmations as
      Record<string, { requestId?: string; timestamp?: number }> | undefined;
    const entries = record && typeof record === "object" ? Object.values(record) : [];
    if (entries.length > 0) {
      entries.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
      return entries[0]?.requestId;
    }
  }
  return undefined;
}

describe("Nostr decrypt auto-allow for connected sites", () => {
  beforeEach(() => {
    clearStorage();
    vi.clearAllMocks();
    setWalletMnemonic(MNEMONIC);
  });

  afterEach(() => {
    setWalletMnemonic(null);
  });

  it("nip04 decrypt resolves WITHOUT a prompt when the site has explicit standing decrypt consent", async () => {
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
    await grantNostrConsent(ORIGIN, { type: "nip04Decrypt" }, "op", { action: "allow" });
    const keys = resolveActiveNostrKeys({ mnemonic: MNEMONIC, importedIdentitySecret: null });
    // Self-addressed ciphertext: the handler derives the same key from the
    // mnemonic, so ECDH(self, self) round-trips deterministically.
    const ciphertext = await nip04Encrypt(keys.privateKey, keys.publicKey, "gm");

    const handlers = makeHandlers();

    await expect(
      handlers.handleWebAppRequest({
        type: "NOSTR_NIP04_DECRYPT",
        params: { pubkey: keys.publicKey, ciphertext },
        origin: ORIGIN,
        domain: "dm-client.example",
      }),
    ).resolves.toEqual({ plaintext: "gm" });

    expect(await pendingConfirmationId()).toBeUndefined();
  });

  it("nip44 encrypt still creates a confirmation prompt", async () => {
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
    await setNostrConsentPreset(ORIGIN, "reasonable");
    const keys = resolveActiveNostrKeys({ mnemonic: MNEMONIC, importedIdentitySecret: null });

    const handlers = makeHandlers();
    const request = handlers.handleWebAppRequest({
      type: "NOSTR_NIP44_ENCRYPT",
      params: { pubkey: keys.publicKey, plaintext: "secret" },
      origin: ORIGIN,
      domain: "dm-client.example",
    });

    // Encryption must prompt — wait for the pending confirmation, then approve
    // so the request settles instead of leaking an unresolved promise.
    let id: string | undefined;
    await vi.waitFor(async () => {
      id = await pendingConfirmationId();
      expect(id).toMatch(/^confirmation_/);
    });
    await handlers.handleConfirmationResponse({ approved: true, requestId: id! });
    await expect(request).resolves.toHaveProperty("ciphertext");
  });

  it("nip04 decrypt PROMPTS under the reasonable posture — no silent oracle", async () => {
    // Approved for `nostr` with the connect-time default preset, which grants
    // no decrypt consent. A nostr-capable site must NOT be able to decrypt silently —
    // otherwise it could feed back the user's own relay-fetched DM ciphertext
    // and exfiltrate every plaintext. The request must hang on a prompt.
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
    await setNostrConsentPreset(ORIGIN, "reasonable");
    const keys = resolveActiveNostrKeys({ mnemonic: MNEMONIC, importedIdentitySecret: null });
    const ciphertext = await nip04Encrypt(keys.privateKey, keys.publicKey, "gm");

    const handlers = makeHandlers();
    const request = handlers.handleWebAppRequest({
      type: "NOSTR_NIP04_DECRYPT",
      params: { pubkey: keys.publicKey, ciphertext },
      origin: ORIGIN,
      domain: "dm-client.example",
    });

    // A confirmation must be pending (the proof a prompt was raised). Approve it
    // so the request settles instead of leaking an unresolved promise.
    let id: string | undefined;
    await vi.waitFor(async () => {
      id = await pendingConfirmationId();
      expect(id).toMatch(/^confirmation_/);
    });
    await handlers.handleConfirmationResponse({ approved: true, requestId: id! });
    await expect(request).resolves.toEqual({ plaintext: "gm" });
  });
});
