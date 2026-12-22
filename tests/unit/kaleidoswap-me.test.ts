import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage, seedStorage } from "./setup";

const { getWalletMock, getIdentityPublicKeyMock, getSparkAddressMock } = vi.hoisted(() => ({
  getWalletMock: vi.fn(),
  getIdentityPublicKeyMock: vi.fn(),
  getSparkAddressMock: vi.fn(),
}));

vi.mock("@/protocols/spark/client-manager", () => ({
  sparkClientManager: { getWallet: getWalletMock },
}));

import {
  getStoredHandle,
  lookupHandleByIdentity,
  syncHandleNostrPubkey,
} from "@/lib/kaleidoswap-me";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const IDENTITY = "02" + "a".repeat(64);
const SPARK_ADDRESS = "spark1pnewwallet";
const STALE_HANDLE = {
  name: "old-wallet",
  lightningAddress: "old-wallet@kaleidoswap.me",
  sparkAddress: "spark1poldwallet",
  claimedAt: 1,
  access: "owner" as const,
};

function registryResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("kaleidoswap.me automatic handle lookup", () => {
  beforeEach(() => {
    clearStorage();
    vi.restoreAllMocks();
    getIdentityPublicKeyMock.mockResolvedValue(IDENTITY);
    getSparkAddressMock.mockResolvedValue(SPARK_ADDRESS);
    getWalletMock.mockReturnValue({
      getIdentityPublicKey: getIdentityPublicKeyMock,
      getSparkAddress: getSparkAddressMock,
    });
  });

  it("links an identity-owned handle without asking for its name", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      registryResponse({
        record: {
          name: "alice",
          lightningAddress: "alice@kaleidoswap.me",
          sparkAddress: SPARK_ADDRESS,
          nostrPubkey: null,
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const linked = await lookupHandleByIdentity();

    expect(linked).toMatchObject({ name: "alice", access: "owner" });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(await getStoredHandle()).toMatchObject({ name: "alice", access: "owner" });
  });

  it("falls back to the current Spark payment target after an identity miss", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(registryResponse({ error: "no handle for this identity" }, 404))
      .mockResolvedValueOnce(
        registryResponse({
          record: {
            name: "moaki",
            lightningAddress: "moaki@kaleidoswap.me",
            sparkAddress: SPARK_ADDRESS,
            nostrPubkey: null,
          },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const linked = await lookupHandleByIdentity();

    expect(linked).toMatchObject({ name: "moaki", access: "target" });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `https://kaleidoswap.me/v1/target/${SPARK_ADDRESS}`,
    );
    expect(await getStoredHandle()).toMatchObject({ name: "moaki", access: "target" });
  });

  it("rejects a target response that does not match the connected wallet", async () => {
    seedStorage({ [STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE]: STALE_HANDLE });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(registryResponse({ error: "no handle for this identity" }, 404))
        .mockResolvedValueOnce(
          registryResponse({
            record: {
              name: "mallory",
              lightningAddress: "mallory@kaleidoswap.me",
              sparkAddress: "spark1pdifferentwallet",
              nostrPubkey: null,
            },
          }),
        ),
    );

    expect(await lookupHandleByIdentity()).toBeNull();
    expect(await getStoredHandle()).toBeNull();
  });

  it("clears a previous wallet's stored handle after confirmed lookup misses", async () => {
    seedStorage({ [STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE]: STALE_HANDLE });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(registryResponse({ error: "identity miss" }, 404))
        .mockResolvedValueOnce(registryResponse({ error: "target miss" }, 404)),
    );

    expect(await lookupHandleByIdentity()).toBeNull();
    expect(await getStoredHandle()).toBeNull();
  });

  it("preserves the stored handle when lookup fails transiently", async () => {
    seedStorage({ [STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE]: STALE_HANDLE });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    expect(await lookupHandleByIdentity()).toEqual(STALE_HANDLE);
    expect(await getStoredHandle()).toEqual(STALE_HANDLE);
  });
});

describe("kaleidoswap.me NIP-05 record after a Nostr key change", () => {
  const OLD_NOSTR = "aa".repeat(32);
  const NEW_NOSTR = "bb".repeat(32);
  const HANDLE = {
    name: "alice",
    lightningAddress: "alice@kaleidoswap.me",
    sparkAddress: SPARK_ADDRESS,
    claimedAt: 1,
    access: "owner" as const,
    nostrPubkey: OLD_NOSTR,
  };
  const signMock = vi.fn();

  beforeEach(() => {
    clearStorage();
    vi.restoreAllMocks();
    signMock.mockResolvedValue("30" + "ab".repeat(35));
    getIdentityPublicKeyMock.mockResolvedValue(IDENTITY);
    getSparkAddressMock.mockResolvedValue(SPARK_ADDRESS);
    getWalletMock.mockReturnValue({
      getIdentityPublicKey: getIdentityPublicKeyMock,
      getSparkAddress: getSparkAddressMock,
      signMessageWithIdentityKey: signMock,
    });
  });

  it("points the handle at the new key with an owner-signed update", async () => {
    seedStorage({ [STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE]: HANDLE });
    const fetchMock = vi.fn().mockResolvedValue(registryResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncHandleNostrPubkey(NEW_NOSTR)).resolves.toEqual({
      ok: true,
      updated: true,
      stale: false,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://kaleidoswap.me/v1/names/alice/target");
    expect(JSON.parse(init.body as string)).toMatchObject({
      name: "alice",
      sparkAddress: SPARK_ADDRESS,
      identityPubkey: IDENTITY,
      nostrPubkey: NEW_NOSTR,
    });
    expect(signMock.mock.calls[0][0]).toMatch(/^kaleidoswap-me:update:alice:spark1pnewwallet:\d+$/);
    expect(await getStoredHandle()).toMatchObject({ nostrPubkey: NEW_NOSTR, nostrStale: false });
  });

  it("marks the handle stale after a removal, which the registry cannot clear", async () => {
    seedStorage({ [STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE]: HANDLE });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncHandleNostrPubkey(null)).resolves.toMatchObject({ ok: true, stale: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getStoredHandle()).toMatchObject({ nostrPubkey: OLD_NOSTR, nostrStale: true });
  });

  it("marks the handle stale when the update fails", async () => {
    seedStorage({ [STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE]: HANDLE });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(registryResponse({ error: "nope" }, 500)));

    await expect(syncHandleNostrPubkey(NEW_NOSTR)).resolves.toMatchObject({
      ok: false,
      stale: true,
      error: "nope",
    });
    expect(await getStoredHandle()).toMatchObject({ nostrPubkey: OLD_NOSTR, nostrStale: true });
  });

  it("leaves a handle registered without a Nostr key alone", async () => {
    seedStorage({ [STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE]: { ...HANDLE, nostrPubkey: null } });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncHandleNostrPubkey(NEW_NOSTR)).resolves.toEqual({
      ok: true,
      updated: false,
      stale: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("clears a stale mark once the keys match again", async () => {
    seedStorage({ [STORAGE_KEYS.KALEIDOSWAP_ME_HANDLE]: { ...HANDLE, nostrStale: true } });
    vi.stubGlobal("fetch", vi.fn());

    await syncHandleNostrPubkey(OLD_NOSTR);
    expect(await getStoredHandle()).toMatchObject({ nostrStale: false });
  });
});
