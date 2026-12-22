import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers } from "@/background/messages";
import {
  approveWebAppOrigin,
  bindNostrConsentPubkey,
  getNostrConsentDecision,
  getOriginPermission,
  grantNostrConsent,
  setNostrConsentPreset,
  settleUnboundNostrConsents,
} from "@/background/permission-store";
import { setNostrIdentityRemovedInSession, setNostrIdentitySecret } from "@/background/session";
import { removeNostrIdentity } from "@/protocols/nostr/identity-store";
import { deriveNostrKeysFromMnemonic, importNostrPrivateKey } from "@/protocols/nostr/nostr";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

// Remembered NIP-07 choices belong to the key they were made for, and a
// removed Nostr account signs nothing.

const ORIGIN = "https://social.example";
const DOMAIN = "social.example";
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const DERIVED = deriveNostrKeysFromMnemonic(MNEMONIC);
const IMPORTED = importNostrPrivateKey("11".repeat(32))!;
const EVENT = { kind: 1, content: "hi", tags: [], created_at: 1_700_000_000 };

function setup() {
  const adapter = { protocolName: "SPARK", isConnected: () => true };
  const manager = {
    getActiveProtocol: () => "SPARK",
    getActiveAdapter: vi.fn(() => adapter),
    getSupportedProtocols: () => ["SPARK"],
    getAdapter: vi.fn(() => adapter),
  };
  const handlers = createBackgroundMessageHandlers({
    protocolManager: manager as unknown as ProtocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => MNEMONIC,
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const request = (type: string, params: Record<string, unknown> = {}) => {
    const p = handlers.handleWebAppRequest({ type, params, origin: ORIGIN, domain: DOMAIN });
    p.catch(() => {});
    return p;
  };
  return { handlers, request };
}

async function confirmationOfType(type: string): Promise<Record<string, unknown>> {
  let found: Record<string, unknown> | undefined;
  await vi.waitFor(async () => {
    for (const area of [chrome.storage.session, chrome.storage.local]) {
      const rec = (await area.get("pendingConfirmations")).pendingConfirmations as
        Record<string, Record<string, unknown>> | undefined;
      found ??= rec && Object.values(rec).find((c) => c.type === type);
    }
    expect(found).toBeDefined();
  });
  return found!;
}

const windowsOpened = () => (chrome.windows.create as ReturnType<typeof vi.fn>).mock.calls.length;

beforeEach(async () => {
  Object.assign(chrome, {
    windows: {
      create: vi.fn().mockResolvedValue({ id: 1 }),
      remove: vi.fn().mockResolvedValue(undefined),
      onRemoved: { addListener: vi.fn() },
    },
    runtime: {
      ...chrome.runtime,
      getURL: vi.fn((path: string) => `chrome-extension://test-extension-id/${path}`),
    },
  });
  await clearStorage();
  setNostrIdentitySecret(null);
  setNostrIdentityRemovedInSession(false);
});

afterEach(() => {
  setNostrIdentitySecret(null);
  setNostrIdentityRemovedInSession(false);
});

describe("consent store: identity binding", () => {
  beforeEach(async () => {
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
    await setNostrConsentPreset(ORIGIN, "paranoid");
  });

  it("treats consent bound to another key as absent", async () => {
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", {
      nostrPubkey: DERIVED.publicKey,
    });
    const op = { type: "sign", kind: 1 } as const;
    expect(await getNostrConsentDecision(ORIGIN, op, undefined, undefined, DERIVED.publicKey)).toBe(
      "allow",
    );
    expect(
      await getNostrConsentDecision(ORIGIN, op, undefined, undefined, IMPORTED.publicKey),
    ).toBe("ask");
  });

  it("binds unbound consent once and never rebinds it", async () => {
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op");
    await bindNostrConsentPubkey(ORIGIN, DERIVED.publicKey);
    await bindNostrConsentPubkey(ORIGIN, IMPORTED.publicKey);
    expect((await getOriginPermission(ORIGIN))?.nostrConsentPubkey).toBe(DERIVED.publicKey);
  });

  it("a choice remembered for a new key replaces the old key's choices", async () => {
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", {
      nostrPubkey: DERIVED.publicKey,
    });
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 7 }, "op", {
      nostrPubkey: IMPORTED.publicKey,
    });
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsentPubkey).toBe(IMPORTED.publicKey);
    expect(perm?.nostrConsent).toEqual({ signKinds: [7] });
  });

  it("a new preset is bound again at the next request", async () => {
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", {
      nostrPubkey: DERIVED.publicKey,
    });
    await setNostrConsentPreset(ORIGIN, "reasonable");
    expect((await getOriginPermission(ORIGIN))?.nostrConsentPubkey).toBeUndefined();
  });
});

describe("consent store: unbound consent across an identity change", () => {
  const SIGN_1 = { type: "sign", kind: 1 } as const;
  const decide = (pubkey: string) =>
    getNostrConsentDecision(ORIGIN, SIGN_1, undefined, undefined, pubkey);

  beforeEach(async () => {
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
  });

  it("a preset chosen while unlocked is bound to the key in use", async () => {
    await setNostrConsentPreset(ORIGIN, "reasonable", DERIVED.publicKey);
    expect((await getOriginPermission(ORIGIN))?.nostrConsentPubkey).toBe(DERIVED.publicKey);
  });

  it("unbound consent stays with the key it was given under", async () => {
    await setNostrConsentPreset(ORIGIN, "all");
    await settleUnboundNostrConsents(DERIVED.publicKey);
    await bindNostrConsentPubkey(ORIGIN, IMPORTED.publicKey);
    expect((await getOriginPermission(ORIGIN))?.nostrConsentPubkey).toBe(DERIVED.publicKey);
    expect(await decide(IMPORTED.publicKey)).toBe("ask");
    expect(await decide(DERIVED.publicKey)).toBe("allow");
  });

  it("leaves consent already bound to a key alone", async () => {
    await setNostrConsentPreset(ORIGIN, "all", IMPORTED.publicKey);
    await settleUnboundNostrConsents(DERIVED.publicKey);
    expect((await getOriginPermission(ORIGIN))?.nostrConsentPubkey).toBe(IMPORTED.publicKey);
  });

  it("with no previous key, unbound consent asks every time", async () => {
    await setNostrConsentPreset(ORIGIN, "all");
    await settleUnboundNostrConsents(null);
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent).toEqual({});
    expect(perm?.nostrConsentPubkey).toBeUndefined();
    expect(await decide(IMPORTED.publicKey)).toBe("ask");
  });

  it("does not create a posture for a site that never connected Nostr", async () => {
    await settleUnboundNostrConsents(DERIVED.publicKey);
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent).toBeUndefined();
    expect(perm?.nostrConsentPubkey).toBeUndefined();
  });
});

describe("Nostr connect prompt", () => {
  it("binds the chosen preset to the key in use", async () => {
    setNostrIdentitySecret(IMPORTED.nsec);
    const { request, handlers } = setup();
    const pending = request("NOSTR_GET_PUBLIC_KEY");
    const prompt = await confirmationOfType("CONNECT_WEBAPP");
    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: prompt.requestId as string,
      responseData: { nostrPreset: "reasonable" },
    });
    await pending;
    expect((await getOriginPermission(ORIGIN))?.nostrConsentPubkey).toBe(IMPORTED.publicKey);
  });
});

describe("NIP-07 after a key change", () => {
  it("asks again when the site's remembered consent was given to another key", async () => {
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
    await setNostrConsentPreset(ORIGIN, "paranoid");
    // Remembered before this release: not bound to a key yet.
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op");
    const { request, handlers } = setup();

    const first = (await request("NOSTR_SIGN_EVENT", { event: EVENT })) as {
      event: { pubkey: string };
    };
    expect(first.event.pubkey).toBe(DERIVED.publicKey);
    expect(windowsOpened()).toBe(0);
    expect((await getOriginPermission(ORIGIN))?.nostrConsentPubkey).toBe(DERIVED.publicKey);

    // The user imports another nsec.
    setNostrIdentitySecret(IMPORTED.nsec);
    const pending = request("NOSTR_SIGN_EVENT", { event: EVENT });
    const prompt = await confirmationOfType("NOSTR_SIGN_EVENT");
    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: prompt.requestId as string,
      responseData: { remember: true },
    });
    const second = (await pending) as { event: { pubkey: string } };
    expect(second.event.pubkey).toBe(IMPORTED.publicKey);

    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsentPubkey).toBe(IMPORTED.publicKey);
    expect(perm?.nostrConsent).toEqual({ signKinds: [1] });

    // Back on the derived key, the imported key's choice does not apply.
    setNostrIdentitySecret(null);
    const back = request("NOSTR_SIGN_EVENT", { event: EVENT });
    await vi.waitFor(() => expect(windowsOpened()).toBe(2));
    void back;
  });
});

describe("removed Nostr account", () => {
  it("refuses every NIP-07 call before any prompt, for a new site too", async () => {
    await removeNostrIdentity();
    setNostrIdentityRemovedInSession(true);
    const { request } = setup();
    for (const type of ["NOSTR_GET_PUBLIC_KEY", "NOSTR_SIGN_EVENT"]) {
      await expect(request(type, { event: EVENT })).rejects.toMatchObject({
        code: "NOSTR_ACCOUNT_REMOVED",
      });
    }
    expect(windowsOpened()).toBe(0);
    expect(await getOriginPermission(ORIGIN)).toBeNull();
  });

  it("does not sign with the derived key when only the session knows of the removal", async () => {
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
    await setNostrConsentPreset(ORIGIN, "all");
    setNostrIdentityRemovedInSession(true);
    const { request } = setup();
    await expect(request("NOSTR_GET_PUBLIC_KEY")).rejects.toMatchObject({
      code: "NOSTR_ACCOUNT_REMOVED",
    });
    await expect(request("NOSTR_SIGN_EVENT", { event: EVENT })).rejects.toMatchObject({
      code: "NOSTR_ACCOUNT_REMOVED",
    });
  });
});
