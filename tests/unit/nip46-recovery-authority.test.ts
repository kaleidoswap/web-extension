import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nsecEncode } from "nostr-tools/nip19";
import { encrypt, getConversationKey } from "nostr-tools/nip44";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import {
  approveWebAppOrigin,
  blockWebAppOrigin,
  unblockWebAppOrigin,
} from "@/background/permission-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { Nip46PendingRequest } from "@/protocols/nostr/nip46-pending-store";
import type { DappAuthority } from "@/background/dapp-authority";
import { clearStorage } from "./setup";

const { connectRelay, relay } = vi.hoisted(() => {
  const relay = {
    connected: true,
    publish: vi.fn(async () => {}),
    subscribe: vi.fn(() => ({ close: vi.fn() })),
    close: vi.fn(),
  };
  return { connectRelay: vi.fn(async () => relay), relay };
});

vi.mock("@/protocols/nostr/nwc", () => ({ connectRelay }));

const confirmationId = "confirmation";
const signerPriv = generateSecretKey();
const nsec = nsecEncode(signerPriv);
const signerPubkey = getPublicKey(signerPriv);
const clientPriv = generateSecretKey();
const clientPubkey = getPublicKey(clientPriv);
const consentOrigin = `nip46:${clientPubkey}`;
const sessionKey = STORAGE_KEYS.NIP46_SESSION;
const pendingKey = STORAGE_KEYS.NIP46_PENDING;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

async function openApproval(
  approve?: (authority: DappAuthority | undefined) => Promise<{ approved: boolean }>,
) {
  const wallet = await import("@/background/session");
  const nip46 = await import("@/protocols/nostr/nip46");
  await wallet.cacheSession({ mnemonic: nsec });
  await chrome.storage.local.set({
    [sessionKey]: {
      signerPubkey,
      relay: "wss://relay.example.test",
      secret: "session-one",
      createdAt: Date.now(),
      authorizedClients: [clientPubkey],
    },
  });
  await approveWebAppOrigin(consentOrigin, ["nostr"]);

  const unsigned = {
    kind: 1,
    tags: [],
    content: "Sample note",
    created_at: Math.floor(Date.now() / 1000),
  };
  const wireRequest = encrypt(
    JSON.stringify({ id: "note", method: "sign_event", params: [JSON.stringify(unsigned)] }),
    getConversationKey(clientPriv, signerPubkey),
  );
  const event = finalizeEvent(
    {
      created_at: Math.floor(Date.now() / 1000),
      kind: 24133,
      tags: [["p", signerPubkey]],
      content: wireRequest,
    },
    clientPriv,
  );

  const { promise: waiting, resolve } = deferred<void>();
  // The originating worker remains parked on the popup, just as it would
  // before eviction. The new worker has no resolver or relay connection.
  const running = nip46.handleRequest(
    event,
    wallet.getWalletMnemonic,
    async (_, onCreated, authority) => {
      await onCreated?.(confirmationId);
      resolve();
      return approve ? approve(authority) : new Promise(() => {});
    },
    relay,
  );
  await waiting;
  return { running, wallet };
}

async function recoverApproval(getKey?: () => string | null) {
  vi.resetModules();
  const wallet = await import("@/background/session");
  const nip46 = await import("@/protocols/nostr/nip46");
  await wallet.ensureSessionHydrated();
  return nip46.nip46CompletePendingRequest(
    confirmationId,
    true,
    getKey ?? wallet.getWalletMnemonic,
  );
}

describe("recovered bunker approval authority", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    clearStorage();
  });

  it("completes a valid approval once after service-worker eviction", async () => {
    await openApproval();
    await recoverApproval();
    await recoverApproval();

    expect(relay.publish).toHaveBeenCalledTimes(1);
  });

  it.each(["lock", "revoke", "block"] as const)(
    "invalidates an open signer approval on %s",
    async (action) => {
      const approval = deferred<{ approved: boolean }>();
      const confirm = vi.fn((_authority: DappAuthority | undefined) => approval.promise);
      const { running, wallet } = await openApproval(confirm);
      const authority = confirm.mock.calls[0]?.[0] as DappAuthority | undefined;
      const permissions = await import("@/background/permission-store");
      if (action === "lock") await wallet.clearWalletSession();
      if (action === "revoke") await permissions.revokeWebAppOrigin(consentOrigin);
      if (action === "block") await permissions.blockWebAppOrigin(consentOrigin);
      expect(authority?.some((signal) => signal.aborted)).toBe(true);

      approval.resolve({ approved: true });
      await running;
      expect(relay.publish).not.toHaveBeenCalled();
    },
  );

  it("drops an approval for an earlier wallet unlock", async () => {
    await openApproval();
    const wallet = await import("@/background/session");
    await wallet.clearWalletSession();
    await wallet.cacheSession({ mnemonic: nsec });

    await recoverApproval();

    expect(connectRelay).not.toHaveBeenCalled();
  });

  it("does not derive a key after the bunker session is disconnected", async () => {
    await openApproval();
    await chrome.storage.local.remove(sessionKey);
    const getKey = vi.fn(() => nsec);

    await recoverApproval(getKey);

    expect(getKey).not.toHaveBeenCalled();
    expect(connectRelay).not.toHaveBeenCalled();
  });

  it("refuses a different current signer", async () => {
    await openApproval();

    await recoverApproval(() => nsecEncode(generateSecretKey()));

    expect(connectRelay).not.toHaveBeenCalled();
  });

  it("does not recover earlier approvals when a blocked client is approved again", async () => {
    await openApproval();
    await blockWebAppOrigin(consentOrigin);
    await unblockWebAppOrigin(consentOrigin);
    await approveWebAppOrigin(consentOrigin, ["nostr"]);

    await recoverApproval();

    expect(connectRelay).not.toHaveBeenCalled();
  });

  it("drops pre-upgrade approvals without recorded authority", async () => {
    await openApproval();
    const stored = await chrome.storage.session.get(pendingKey);
    const entries = stored[pendingKey] as Record<string, Nip46PendingRequest>;
    const { authority: _authority, ...legacy } = entries[confirmationId];
    await chrome.storage.session.set({ [pendingKey]: { [confirmationId]: legacy } });

    await recoverApproval();

    expect(connectRelay).not.toHaveBeenCalled();
  });

  it("drops pre-upgrade event approvals that used a partial review", async () => {
    await openApproval();
    const stored = await chrome.storage.session.get(pendingKey);
    const entries = stored[pendingKey] as Record<string, Nip46PendingRequest>;
    const { eventReviewVersion: _eventReviewVersion, ...legacy } = entries[confirmationId];
    await chrome.storage.session.set({ [pendingKey]: { [confirmationId]: legacy } });

    await recoverApproval();

    expect(connectRelay).not.toHaveBeenCalled();
  });

  it("checks client authority again after opening a replacement relay", async () => {
    await openApproval();
    const { promise: starting, resolve: started } = deferred<void>();
    const { promise: connecting, resolve: opened } = deferred<typeof relay>();
    connectRelay.mockImplementationOnce(() => {
      started();
      return connecting;
    });

    const recovered = recoverApproval();
    await starting;
    await blockWebAppOrigin(consentOrigin);
    opened(relay);
    await recovered;

    expect(relay.publish).not.toHaveBeenCalled();
    expect(relay.close).toHaveBeenCalledTimes(1);
  });
});
