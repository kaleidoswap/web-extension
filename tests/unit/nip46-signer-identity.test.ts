import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nsecEncode } from "nostr-tools/nip19";
import { encrypt, getConversationKey } from "nostr-tools/nip44";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { approveWebAppOrigin, getNostrConsentDecision } from "@/background/permission-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  bunkerConsentOrigin,
  handleRequest,
  nip46DisconnectIfSignerChanged,
  nip46GetSession,
  resolveBunkerConfirmation,
} from "@/protocols/nostr/nip46";
import type { NwcRelay } from "@/protocols/nostr/nwc";
import { clearStorage } from "./setup";

const firstSigner = generateSecretKey();
const firstPubkey = getPublicKey(firstSigner);
const secondSigner = generateSecretKey();
const secondPubkey = getPublicKey(secondSigner);
const client = generateSecretKey();
const clientPubkey = getPublicKey(client);
const consentOrigin = bunkerConsentOrigin(clientPubkey);
const op = { type: "sign", kind: 1 } as const;
const data = { type: "NOSTR_SIGN_EVENT", domain: "Nostr Connect (bunker)", params: { kind: 1 } };

async function storeFirstSession() {
  await chrome.storage.local.set({
    [STORAGE_KEYS.NIP46_SESSION]: {
      signerPubkey: firstPubkey,
      relay: "wss://relay.example.test",
      secret: "session",
      createdAt: Date.now(),
      authorizedClients: [clientPubkey],
    },
  });
  await approveWebAppOrigin(consentOrigin, ["nostr"]);
}

describe("NIP-46 signer identity", () => {
  beforeEach(() => {
    clearStorage();
    vi.clearAllMocks();
    vi.stubGlobal("chrome", {
      ...chrome,
      alarms: { ...chrome.alarms, clear: vi.fn() },
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("scopes remembered consent to the signer selected when it was granted", async () => {
    await storeFirstSession();
    const showFirst = vi.fn().mockResolvedValue({ approved: true, data: { remember: true } });
    await expect(
      resolveBunkerConfirmation({
        consentOrigin,
        op,
        data,
        signerPubkey: firstPubkey,
        showUserConfirmation: showFirst,
      }),
    ).resolves.toBe(true);

    await expect(getNostrConsentDecision(consentOrigin, op, firstPubkey)).resolves.toBe("allow");
    await expect(getNostrConsentDecision(consentOrigin, op, secondPubkey)).resolves.toBe("ask");
    const showSecond = vi.fn().mockResolvedValue({ approved: false });
    await expect(
      resolveBunkerConfirmation({
        consentOrigin,
        op,
        data,
        signerPubkey: secondPubkey,
        showUserConfirmation: showSecond,
      }),
    ).resolves.toBe(false);
    expect(showSecond).toHaveBeenCalledOnce();
  });

  it("keeps the bunker for the same signer and revokes it when the identity changes", async () => {
    await storeFirstSession();

    await nip46DisconnectIfSignerChanged(() => nsecEncode(firstSigner));
    await expect(nip46GetSession()).resolves.toMatchObject({ signerPubkey: firstPubkey });

    await nip46DisconnectIfSignerChanged(() => nsecEncode(secondSigner));
    await expect(nip46GetSession()).resolves.toBeNull();
  });

  it("drops a pending live response when the selected signer changes during review", async () => {
    await storeFirstSession();
    const unsigned = {
      kind: 1,
      tags: [],
      content: "Sample note",
      created_at: Math.floor(Date.now() / 1000),
    };
    const content = encrypt(
      JSON.stringify({ id: "note", method: "sign_event", params: [JSON.stringify(unsigned)] }),
      getConversationKey(client, firstPubkey),
    );
    const request = finalizeEvent(
      {
        created_at: Math.floor(Date.now() / 1000),
        kind: 24133,
        tags: [["p", firstPubkey]],
        content,
      },
      client,
    );
    let selected = nsecEncode(firstSigner);
    const showUserConfirmation = vi.fn(async () => {
      selected = nsecEncode(secondSigner);
      return { approved: true, data: { remember: true } };
    });
    const relay = { connected: true, publish: vi.fn() } as unknown as NwcRelay;

    await handleRequest(request, () => selected, showUserConfirmation, relay);

    expect(showUserConfirmation).toHaveBeenCalledOnce();
    expect(relay.publish).not.toHaveBeenCalled();
    await expect(getNostrConsentDecision(consentOrigin, op, firstPubkey)).resolves.toBe("ask");
  });
});
