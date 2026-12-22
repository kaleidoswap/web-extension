import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clearStorage } from "./setup";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { runStorageMigrations, STORAGE_SCHEMA_VERSION } from "@/lib/runtime/storage-migrations";
import { GRANTABLE_CAPABILITIES } from "@/background/permission-store";

describe("runStorageMigrations", () => {
  beforeEach(() => clearStorage());
  afterEach(() => clearStorage());

  const old = "https://esplora.signet.kaleidoswap.com";
  const dedicated = "https://esplora.mutinynet.kaleidoswap.com";
  it.each([
    ["mutinynet", old, dedicated],
    ["mutinynet", old + "/", dedicated],
    ["mutinynet", old + "/custom", old + "/custom"],
    ["mutinynet", old + ".invalid", old + ".invalid"],
    ["mutinynet", "https://custom.test", "https://custom.test"],
    ["mutinynet", dedicated, dedicated],
    ["signet", old, old],
    ["mainnet", old, old],
  ])(
    "migrates only the old Mutinynet default for %s / %s",
    async (network, indexerUrl, expected) => {
      const key = STORAGE_KEYS.PROTOCOLS;
      const rgbL1 = { network, indexerUrl, other: 42 };
      const arkade = { network: "signet" };
      await chrome.storage.local.set({
        [STORAGE_KEYS.STORAGE_SCHEMA_VERSION]: 7,
        [key]: { rgbL1, arkade },
      });
      await runStorageMigrations();
      await runStorageMigrations();
      expect((await chrome.storage.local.get(key))[key]).toEqual({
        rgbL1: { ...rgbL1, indexerUrl: expected },
        arkade,
      });
    },
  );
  it("preserves the chain on upgrades from the original signet schema", async () => {
    const key = STORAGE_KEYS.PROTOCOLS;
    await chrome.storage.local.set({
      [STORAGE_KEYS.STORAGE_SCHEMA_VERSION]: 3,
      [key]: { rgbL1: { network: "signet", indexerUrl: old } },
    });
    await runStorageMigrations();
    expect((await chrome.storage.local.get(key))[key].rgbL1).toEqual({
      network: "mutinynet",
      indexerUrl: dedicated,
    });
  });

  it("stamps a fresh install straight to the current schema version", async () => {
    await runStorageMigrations();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.STORAGE_SCHEMA_VERSION);
    expect(stored[STORAGE_KEYS.STORAGE_SCHEMA_VERSION]).toBe(STORAGE_SCHEMA_VERSION);
  });

  it("stamps a pre-versioning install that already has a wallet", async () => {
    // 0.1.0-beta.1 shipped no schema version key.
    await chrome.storage.local.set({
      [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: JSON.stringify({ iv: "x", ciphertext: "y" }),
      [STORAGE_KEYS.FIRST_TIME_SETUP]: false,
    });
    await runStorageMigrations();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.STORAGE_SCHEMA_VERSION);
    expect(stored[STORAGE_KEYS.STORAGE_SCHEMA_VERSION]).toBe(STORAGE_SCHEMA_VERSION);
  });

  it("is a no-op when storage is already at the current version", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.STORAGE_SCHEMA_VERSION]: STORAGE_SCHEMA_VERSION,
    });
    await runStorageMigrations();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.STORAGE_SCHEMA_VERSION);
    expect(stored[STORAGE_KEYS.STORAGE_SCHEMA_VERSION]).toBe(STORAGE_SCHEMA_VERSION);
  });

  it("is idempotent across repeated runs", async () => {
    await runStorageMigrations();
    await runStorageMigrations();
    await runStorageMigrations();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.STORAGE_SCHEMA_VERSION);
    expect(stored[STORAGE_KEYS.STORAGE_SCHEMA_VERSION]).toBe(STORAGE_SCHEMA_VERSION);
  });

  it("normalizes saved history during startup before the wallet is opened", async () => {
    const key = STORAGE_KEYS.RLN_CONNECTION_HISTORY;
    const metadata = { nodeUrl: "https://node.example", timestamp: 5, alias: "Node" };
    await chrome.storage.local.set({
      [STORAGE_KEYS.STORAGE_SCHEMA_VERSION]: 5,
      [key]: [null, { ...metadata, unused: "discard" }, { nodeUrl: 42, timestamp: 6 }],
    });
    await runStorageMigrations();
    expect(await chrome.storage.local.get(key)).toEqual({ [key]: [metadata] });
  });

  it("preserves existing wallet data while stamping the version", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: "encrypted-blob",
      [STORAGE_KEYS.SAVED_JWT]: "legacy-plaintext-jwt",
    });
    await runStorageMigrations();
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED,
      STORAGE_KEYS.SAVED_JWT,
      STORAGE_KEYS.STORAGE_SCHEMA_VERSION,
    ]);
    expect(stored[STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]).toBe("encrypted-blob");
    expect(stored[STORAGE_KEYS.SAVED_JWT]).toBe("legacy-plaintext-jwt");
    expect(stored[STORAGE_KEYS.STORAGE_SCHEMA_VERSION]).toBe(STORAGE_SCHEMA_VERSION);
  });
});

describe("storage v2: explicit dApp grants", () => {
  const LEGACY_KINDS = [
    0, 1, 3, 5, 6, 7, 16, 1111, 9734, 10000, 10002, 10003, 22242, 24133, 27235, 30008, 30009, 30023,
    30078,
  ];

  beforeEach(() => clearStorage());
  afterEach(() => clearStorage());

  async function migrateFromV1(permissions: Record<string, unknown>) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.STORAGE_SCHEMA_VERSION]: 1,
      [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: "encrypted-blob",
      [STORAGE_KEYS.WEBAPP_PERMISSIONS]: permissions,
    });
    await runStorageMigrations();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.WEBAPP_PERMISSIONS);
    return stored[STORAGE_KEYS.WEBAPP_PERMISSIONS] as Record<string, Record<string, unknown>>;
  }

  it("drops the beta.1 auto-granted Nostr consent so the site is asked again", async () => {
    const out = await migrateFromV1({
      "https://webln.example": {
        origin: "https://webln.example",
        approvedAt: 1,
        nostrConsent: { signKinds: [...LEGACY_KINDS].reverse() },
      },
    });
    expect(out["https://webln.example"].nostrConsent).toBeUndefined();
  });

  it("keeps other Nostr consent the user granted", async () => {
    const out = await migrateFromV1({
      "https://a.example": {
        origin: "https://a.example",
        approvedAt: 1,
        nostrConsent: { signKinds: LEGACY_KINDS, ops: ["nip44Decrypt"] },
      },
      "https://b.example": {
        origin: "https://b.example",
        approvedAt: 1,
        nostrConsent: { signKinds: [1, 7] },
      },
      "https://c.example": { origin: "https://c.example", approvedAt: 1, nostrConsent: {} },
    });
    expect(out["https://a.example"].nostrConsent).toEqual({ ops: ["nip44Decrypt"] });
    expect(out["https://b.example"].nostrConsent).toEqual({ signKinds: [1, 7] });
    expect(out["https://c.example"].nostrConsent).toEqual({});
  });

  it("writes an explicit capability list where none was stored", async () => {
    const out = await migrateFromV1({
      "https://full.example": { origin: "https://full.example", approvedAt: 1 },
      "https://custom.example": {
        origin: "https://custom.example",
        approvedAt: 1,
        methods: ["makeInvoice"],
      },
    });
    expect(out["https://full.example"].methods).toEqual([...GRANTABLE_CAPABILITIES]);
    // v7 adds readWallet to every wallet connection.
    expect(out["https://custom.example"].methods).toEqual(["readWallet", "makeInvoice"]);
  });

  it("runs once", async () => {
    await migrateFromV1({});
    await chrome.storage.local.set({
      [STORAGE_KEYS.WEBAPP_PERMISSIONS]: {
        "https://later.example": {
          origin: "https://later.example",
          approvedAt: 2,
          nostrConsent: { signKinds: LEGACY_KINDS },
        },
      },
    });
    await runStorageMigrations();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.WEBAPP_PERMISSIONS);
    const out = stored[STORAGE_KEYS.WEBAPP_PERMISSIONS] as Record<string, Record<string, unknown>>;
    expect(out["https://later.example"].nostrConsent).toEqual({ signKinds: LEGACY_KINDS });
  });
});

describe("storage v7: wallet reads need readWallet", () => {
  beforeEach(() => clearStorage());
  afterEach(() => clearStorage());

  async function migrateFromV6(permissions: Record<string, unknown>) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.STORAGE_SCHEMA_VERSION]: 6,
      [STORAGE_KEYS.MASTER_MNEMONIC_ENCRYPTED]: "encrypted-blob",
      [STORAGE_KEYS.WEBAPP_PERMISSIONS]: permissions,
    });
    await runStorageMigrations();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.WEBAPP_PERMISSIONS);
    return stored[STORAGE_KEYS.WEBAPP_PERMISSIONS] as Record<string, Record<string, unknown>>;
  }

  it("grants readWallet to wallet connections and NWC scopes, not to Nostr-only sites", async () => {
    const out = await migrateFromV6({
      "https://webln.example": {
        origin: "https://webln.example",
        approvedAt: 1,
        methods: ["makeInvoice", "sendPayment", "nostr"],
      },
      "nwc:02client": { origin: "nwc:02client", approvedAt: 1, methods: ["sendPayment"] },
      "https://nostr.example": {
        origin: "https://nostr.example",
        approvedAt: 1,
        methods: ["nostr"],
      },
      "https://none.example": { origin: "https://none.example", approvedAt: 1, methods: [] },
    });
    expect(out["https://webln.example"].methods).toEqual([
      "readWallet",
      "makeInvoice",
      "sendPayment",
      "nostr",
    ]);
    expect(out["nwc:02client"].methods).toEqual(["readWallet", "sendPayment"]);
    expect(out["https://nostr.example"].methods).toEqual(["nostr"]);
    expect(out["https://none.example"].methods).toEqual([]);
  });
});
