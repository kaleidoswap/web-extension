/**
 * Regression tests for the 2026-08-04 fund-loss security review.
 * One block per finding so a future refactor that reopens a hole fails loudly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage, mockStorageSet, seedStorage } from "./setup";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

afterEach(() => {
  clearStorage();
  vi.restoreAllMocks();
  vi.resetModules();
});

// ---------------------------------------------------------------------------
// M1 — bare node hostnames must not default to plaintext http://
// ---------------------------------------------------------------------------
describe("M1: node URL normalization defaults to https for remote hosts", () => {
  it("defaults a bare remote hostname to https://", async () => {
    const { normalizeHttpUrl } = await import("@/lib/runtime/node-url");
    expect(normalizeHttpUrl("mynode.example.com:3001")).toBe("https://mynode.example.com:3001");
    expect(normalizeHttpUrl("10.0.0.5:3001")).toBe("https://10.0.0.5:3001");
  });

  it("keeps http:// for loopback hosts (local dev nodes)", async () => {
    const { normalizeHttpUrl } = await import("@/lib/runtime/node-url");
    expect(normalizeHttpUrl("localhost:3001")).toBe("http://localhost:3001");
    expect(normalizeHttpUrl("127.0.0.1:3001")).toBe("http://127.0.0.1:3001");
    expect(normalizeHttpUrl("[::1]:3001")).toBe("http://[::1]:3001");
  });

  it("respects an explicit scheme in either direction", async () => {
    const { normalizeHttpUrl } = await import("@/lib/runtime/node-url");
    expect(normalizeHttpUrl("http://lan-node.local:3001")).toBe("http://lan-node.local:3001");
    expect(normalizeHttpUrl("https://node.example.com/")).toBe("https://node.example.com");
  });

  it("flags cleartext traffic to non-loopback hosts", async () => {
    const { isInsecureRemoteUrl } = await import("@/lib/runtime/node-url");
    expect(isInsecureRemoteUrl("http://node.example.com:3001")).toBe(true);
    expect(isInsecureRemoteUrl("http://localhost:3001")).toBe(false);
    expect(isInsecureRemoteUrl("https://node.example.com")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// M2 — NWC wallet-service key must be encrypted at rest
// ---------------------------------------------------------------------------
describe("M2: NWC connection secrets are encrypted at rest", () => {
  const MNEMONIC =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  const PLAINTEXT_SECRET = "a".repeat(64);

  it("migrates a legacy plaintext secret to ciphertext on restore", async () => {
    seedStorage({
      [STORAGE_KEYS.NWC_CONNECTIONS]: [
        {
          pubkey: "02service",
          clientPubkey: "02client",
          relay: "wss://relay.example.com",
          secret: PLAINTEXT_SECRET,
          connectedAt: Date.now(),
        },
      ],
    });

    const session = await import("@/background/session");
    session.setWalletMnemonic(MNEMONIC);
    const { nwcRestoreConnections } = await import("@/protocols/nostr/nwc");

    // The relay connection itself will fail in this environment; the
    // migration runs regardless and is what we assert on.
    await nwcRestoreConnections({
      protocolManager: {} as never,
      showUserConfirmation: async () => ({ approved: true }),
    }).catch(() => {});

    const stored = await chrome.storage.local.get(STORAGE_KEYS.NWC_CONNECTIONS);
    const [entry] = stored[STORAGE_KEYS.NWC_CONNECTIONS] as Array<Record<string, unknown>>;

    expect(entry.secret).toBeUndefined();
    expect(typeof entry.secretEncrypted).toBe("string");
    expect(typeof entry.secretSalt).toBe("string");
    // The plaintext key must not survive anywhere in the persisted record.
    expect(JSON.stringify(entry)).not.toContain(PLAINTEXT_SECRET);

    // ...and it must still decrypt back to the original key.
    const { deriveEncryptionKey, decryptData } = await import("@/lib/wallet/crypto");
    const key = await deriveEncryptionKey(MNEMONIC, entry.secretSalt as string);
    await expect(decryptData(JSON.parse(entry.secretEncrypted as string), key)).resolves.toBe(
      PLAINTEXT_SECRET,
    );

    session.setWalletMnemonic(null);
  });

  it("skips connections whose secret cannot be decrypted instead of failing open", async () => {
    seedStorage({
      [STORAGE_KEYS.NWC_CONNECTIONS]: [
        {
          pubkey: "02service",
          clientPubkey: "02client",
          relay: "wss://relay.example.com",
          secretEncrypted: JSON.stringify({ iv: "00", ciphertext: "00" }),
          secretSalt: "00",
          connectedAt: Date.now(),
        },
      ],
    });

    const session = await import("@/background/session");
    session.setWalletMnemonic(MNEMONIC);
    const { nwcRestoreConnections } = await import("@/protocols/nostr/nwc");

    await expect(
      nwcRestoreConnections({
        protocolManager: {} as never,
        showUserConfirmation: async () => ({ approved: true }),
      }),
    ).resolves.toBeUndefined();

    session.setWalletMnemonic(null);
  });
});

// ---------------------------------------------------------------------------
// L3 — Nostr transport relays must be wss:// unless local/onion
// ---------------------------------------------------------------------------
describe("L3: plaintext ws:// relays are refused", () => {
  it("NWC refuses a plaintext remote relay", async () => {
    const { nwcConnect } = await import("@/protocols/nostr/nwc");
    await expect(
      nwcConnect({
        relayUrl: "ws://relay.example.com",
        protocolManager: {} as never,
        showUserConfirmation: async () => ({ approved: true }),
      }),
    ).rejects.toThrow(/wss:\/\//i);
  });

  it("NWC allows a plaintext localhost relay for development", async () => {
    const { nwcConnect } = await import("@/protocols/nostr/nwc");
    // Reaches past URL validation, then fails on the (unmocked) relay
    // connection — the scheme check is what this asserts.
    await expect(
      nwcConnect({
        relayUrl: "ws://localhost:7000",
        protocolManager: {} as never,
        showUserConfirmation: async () => ({ approved: true }),
      }),
    ).rejects.not.toThrow(/wss:\/\//i);
  });
});

// ---------------------------------------------------------------------------
// L1 — isWalletLocked() must fail CLOSED
// ---------------------------------------------------------------------------
describe("L1: isWalletLocked fails closed", () => {
  it("reports locked when a configured wallet has no recorded activity", async () => {
    seedStorage({ [STORAGE_KEYS.FIRST_TIME_SETUP]: true });
    const { isWalletLocked } = await import("@/background/accounts");
    expect(await isWalletLocked()).toBe(true);
  });

  it("reports locked when the activity timestamp is not a number", async () => {
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.LAST_ACTIVITY_TIME]: "not-a-timestamp",
    });
    const { isWalletLocked } = await import("@/background/accounts");
    expect(await isWalletLocked()).toBe(true);
  });

  it("reports locked when storage cannot be read", async () => {
    seedStorage({ [STORAGE_KEYS.FIRST_TIME_SETUP]: true });
    vi.spyOn(chrome.storage.local, "get").mockRejectedValueOnce(new Error("storage unavailable"));
    const { isWalletLocked } = await import("@/background/accounts");
    expect(await isWalletLocked()).toBe(true);
  });

  it("still reports unlocked for a fresh install (no wallet yet)", async () => {
    const { isWalletLocked } = await import("@/background/accounts");
    expect(await isWalletLocked()).toBe(false);
  });

  it("still honors recent activity within the timeout", async () => {
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.LAST_ACTIVITY_TIME]: Date.now(),
      [STORAGE_KEYS.LOCK_TIMEOUT]: 600_000,
    });
    const { isWalletLocked } = await import("@/background/accounts");
    expect(await isWalletLocked()).toBe(false);
  });

  it("still honors the opt-out timeout (-1)", async () => {
    seedStorage({
      [STORAGE_KEYS.FIRST_TIME_SETUP]: true,
      [STORAGE_KEYS.LOCK_TIMEOUT]: -1,
    });
    const { isWalletLocked } = await import("@/background/accounts");
    expect(await isWalletLocked()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// L4 — broadcast must not trust the server-reported txid
// ---------------------------------------------------------------------------
describe("L4: esplora broadcast computes the txid locally", () => {
  // A minimal, valid 1-in/1-out mainnet transaction (segwit-free) and its txid.
  const TX_HEX =
    "0100000001c997a5e56e104102fa209c6a852dd90660a20b2d9c352423edce25857fcd3704000000004847304402204e45e16932b8af514961a1d3a1a25fdf3f4f7732e9d624c6c61548ab5fb8cd410220181522ec8eca07de4860a4acdd12909d831cc56cbbac4622082221a8768d1d0901ffffffff0200ca9a3b00000000434104ae1a62fe09c5f51b13905f07f06b99a2f7159b2225f374cd378d71302fa28414e7aab37397f554a7df5f142c21c1b7303b8a0626f1baded5c72a704f7e6cd84cac00286bee0000000043410411db93e1dcdb8a016b49840f8c53bc1eb68a382e97b1482ecad7b148a6909a5cb2e0eaddfb84ccf9744464f82e160bfa9b8b64f9d4c03f999b8643f656b412a3ac00000000";
  const TX_ID = "f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16";

  async function broadcastWith(responseBody: string) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(responseBody, { status: 200 })));
    const { broadcastViaEsplora } = await import("@/lib/wallet/broadcast");
    return broadcastViaEsplora(TX_HEX, "mainnet");
  }

  it("returns the locally computed txid, not the one the server reports", async () => {
    const result = await broadcastWith("0".repeat(64));
    expect(result.txid).toBe(TX_ID);
  });

  it("agrees with the server when the server is honest", async () => {
    const result = await broadcastWith(TX_ID);
    expect(result.txid).toBe(TX_ID);
  });

  it("rejects hex that is not a parseable transaction before broadcasting", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { broadcastViaEsplora } = await import("@/lib/wallet/broadcast");
    await expect(broadcastViaEsplora("deadbeef", "mainnet")).rejects.toThrow(
      /Invalid transaction/i,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// L5 — issuer-controlled icon URIs are scheme-restricted
// ---------------------------------------------------------------------------
describe("L5: token logo URIs are scheme-restricted", () => {
  async function normalize(logoURI: unknown) {
    const mod = await import("@/protocols/spark/btkn-token-list");
    mod.clearBtknTokenMetadataCache();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ "https://flashnet.xyz/api/tokenlist": {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            tokens: [
              {
                address: "btkn1token",
                name: "Token",
                symbol: "TKN",
                decimals: 8,
                logoURI,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    const metadata = await mod.getBtknTokenMetadata("btkn1token", fetchMock);
    return metadata?.logoURI;
  }

  it("keeps https: icons", async () => {
    expect(await normalize("https://cdn.example.com/icon.png")).toBe(
      "https://cdn.example.com/icon.png",
    );
  });

  it("drops http: icons", async () => {
    expect(await normalize("http://cdn.example.com/icon.png")).toBeUndefined();
  });

  it("drops javascript: and other exotic schemes", async () => {
    expect(await normalize("javascript:alert(1)")).toBeUndefined();
    expect(await normalize("file:///etc/passwd")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// L7 — unlock throttling survives service-worker eviction
// ---------------------------------------------------------------------------
describe("L7: unlock throttle is persisted", () => {
  beforeEach(() => {
    clearStorage();
    vi.resetModules();
  });

  it("persists the backoff so a restarted worker still honors it", async () => {
    const first = await import("@/background/session");
    // Exceed the 5-failure threshold so a backoff window opens.
    for (let i = 0; i < 8; i++) first.recordUnlockFailure();
    expect(first.getUnlockBackoffRemainingMs()).toBeGreaterThan(0);

    // Simulate SW eviction: fresh module instance, in-memory counters at zero.
    vi.resetModules();
    const restarted = await import("@/background/session");
    expect(restarted.getUnlockBackoffRemainingMs()).toBe(0);

    await restarted.hydrateUnlockThrottle();
    expect(restarted.getUnlockBackoffRemainingMs()).toBeGreaterThan(0);
  });

  it("clears the persisted state on a successful unlock", async () => {
    const mod = await import("@/background/session");
    for (let i = 0; i < 8; i++) mod.recordUnlockFailure();
    mod.resetUnlockFailures();

    vi.resetModules();
    const restarted = await import("@/background/session");
    await restarted.hydrateUnlockThrottle();
    expect(restarted.getUnlockBackoffRemainingMs()).toBe(0);
  });

  it("does not throttle below the failure threshold", async () => {
    const mod = await import("@/background/session");
    for (let i = 0; i < 4; i++) mod.recordUnlockFailure();
    expect(mod.getUnlockBackoffRemainingMs()).toBe(0);
  });

  it("keeps a failure whose write has not landed when it reloads", async () => {
    const mod = await import("@/background/session");
    for (let i = 0; i < 5; i++) mod.recordUnlockFailure();
    await mod.hydrateUnlockThrottle();
    expect(mod.getUnlockBackoffRemainingMs()).toBe(0);

    let land!: () => void;
    mockStorageSet.mockImplementationOnce(
      (items: Record<string, unknown>) =>
        new Promise<void>((resolve) => {
          land = () => {
            seedStorage(items);
            resolve();
          };
        }),
    );
    mod.recordUnlockFailure();
    const reload = mod.hydrateUnlockThrottle();
    land();
    await reload;
    expect(mod.getUnlockBackoffRemainingMs()).toBeGreaterThan(0);
  });

  it("keeps a failure whose write failed when it reloads", async () => {
    const mod = await import("@/background/session");
    for (let i = 0; i < 5; i++) mod.recordUnlockFailure();
    await mod.hydrateUnlockThrottle();

    mockStorageSet.mockImplementationOnce(() => Promise.reject(new Error("storage full")));
    mod.recordUnlockFailure();
    await mod.hydrateUnlockThrottle();
    expect(mod.getUnlockBackoffRemainingMs()).toBeGreaterThan(0);
  });
});
