import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nsecEncode } from "nostr-tools/nip19";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import {
  approveWebAppOrigin,
  getNostrConsentDecision,
  grantNostrConsent,
} from "@/background/permission-store";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, mockStorageSet } from "./setup";

const { connectRelay } = vi.hoisted(() => ({
  connectRelay: vi.fn(async () => ({
    connected: true,
    publish: vi.fn(),
    close: vi.fn(),
    subscribe: vi.fn(() => ({ close: vi.fn() })),
  })),
}));
vi.mock("@/protocols/nostr/nwc", () => ({ connectRelay }));

const walletKey = generateSecretKey();
const walletNsec = nsecEncode(walletKey);
const signerPubkey = getPublicKey(walletKey);
const clientPubkey = getPublicKey(generateSecretKey());
const origin = `nip46:${clientPubkey}`;
const op = { type: "sign", kind: 1 } as const;
const sessionKey = STORAGE_KEYS.NIP46_SESSION;
const options = {
  relayUrl: "wss://relay.example.test",
  getWalletSecret: () => walletNsec,
  showUserConfirmation: vi.fn().mockResolvedValue({ approved: true }),
};
const writeStorage = mockStorageSet.getMockImplementation()!;

async function rememberClient() {
  await chrome.storage.local.set({
    [sessionKey]: {
      signerPubkey,
      relay: options.relayUrl,
      secret: "old-session",
      createdAt: Date.now(),
      authorizedClients: [clientPubkey],
    },
  });
  await approveWebAppOrigin(origin, ["nostr"]);
  await grantNostrConsent(origin, op, "op", {
    nip46SignerPubkey: signerPubkey,
    nip46SessionId: "old",
  });
}

function failPermissionWrites() {
  mockStorageSet.mockImplementation(async (items) => {
    if (STORAGE_KEYS.WEBAPP_PERMISSIONS in items) throw new Error("Permission store write failed");
    if ((items[sessionKey] as { revocationPending?: boolean } | undefined)?.revocationPending) {
      throw new Error("Session update failed");
    }
    return writeStorage(items);
  });
}

describe("bunker revocation requires durable consent cleanup", () => {
  beforeEach(() => {
    clearStorage();
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal("chrome", {
      ...chrome,
      alarms: { ...chrome.alarms, clear: vi.fn(), create: vi.fn() },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockStorageSet.mockImplementation(writeStorage);
  });

  it("replaces a session while old consent cleanup is pending", async () => {
    const nip46 = await import("@/protocols/nostr/nip46");
    await rememberClient();
    failPermissionWrites();

    await expect(nip46.nip46Generate(options)).resolves.toMatchObject({
      success: true,
      session: { authorizedClients: 0 },
    });
    expect(await chrome.storage.local.get(STORAGE_KEYS.NIP46_REVOCATIONS)).toEqual({
      [STORAGE_KEYS.NIP46_REVOCATIONS]: [clientPubkey],
    });
    mockStorageSet.mockImplementation(writeStorage);
    await nip46.handleNip46HealthAlarm(options.getWalletSecret, options.showUserConfirmation);
    await expect(getNostrConsentDecision(origin, op)).resolves.toBe("ask");
    expect(connectRelay).toHaveBeenCalledOnce();
  });

  it("prevents a failed disconnect from restoring the old bunker after restart", async () => {
    const nip46 = await import("@/protocols/nostr/nip46");
    await rememberClient();
    failPermissionWrites();

    await expect(nip46.nip46Disconnect()).resolves.toEqual({ success: true });

    vi.resetModules();
    const restarted = await import("@/protocols/nostr/nip46");
    await restarted.nip46Restore(options);
    await expect(restarted.nip46GetSession()).resolves.toBeNull();
    expect(connectRelay).not.toHaveBeenCalled();

    mockStorageSet.mockImplementation(writeStorage);
    await restarted.handleNip46HealthAlarm(options.getWalletSecret, options.showUserConfirmation);
    const configured = await chrome.storage.local.get(sessionKey);
    expect(configured[sessionKey]).toBeUndefined();
    await expect(getNostrConsentDecision(origin, op)).resolves.toBe("ask");
  });

  it("only honors remembered consent from the current bunker session", async () => {
    const { resolveBunkerConfirmation } = await import("@/protocols/nostr/nip46");
    await rememberClient();
    const data = { type: "NOSTR_SIGN_EVENT", domain: "Nostr Connect (bunker)", params: {} };
    const showUserConfirmation = vi.fn().mockResolvedValue({ approved: false });

    await expect(
      resolveBunkerConfirmation({
        consentOrigin: origin,
        signerPubkey,
        sessionId: "new",
        op,
        data,
        showUserConfirmation,
      }),
    ).resolves.toBe(false);
    expect(showUserConfirmation).toHaveBeenCalledOnce();
  });
});
