import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";

const engine = vi.hoisted(() => ({
  connectConfig: undefined as Record<string, unknown> | undefined,
}));

vi.mock("@/protocols/liquid/wasm-loader", () => ({
  loadLiquidWasmAdapter: async () => ({
    capabilities: [],
    connect: async (config: Record<string, unknown>) => {
      engine.connectConfig = config;
    },
    isConnected: () => true,
  }),
}));

import {
  createLiquidOutputSecretsStore,
  liquidOutputSecretsStorageKey,
  loadLiquidOutputSecrets,
} from "@/protocols/liquid/output-secrets-store";
import { LazyLiquidAdapter } from "@/protocols/base/LazyProtocolAdapters";
import type { ProtocolConfig } from "@/protocols/base/IProtocolAdapter";

// Argon2id key derivation (64 MiB) is slow — give each test headroom.
const TIMEOUT = 60_000;

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const OTHER = "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong";

function record(n: number, over: Record<string, unknown> = {}) {
  return {
    txid: n.toString(16).padStart(2, "0").repeat(32),
    vout: n,
    assetId: "a1".repeat(32),
    value: String(1000 + n),
    assetBlindingFactor: "b2".repeat(32),
    valueBlindingFactor: "c3".repeat(32),
    ...over,
  };
}

describe("Liquid output secrets store", () => {
  beforeEach(() => {
    clearStorage();
  });

  it(
    "keeps each outpoint's unblinding data once, encrypted at rest",
    async () => {
      const store = createLiquidOutputSecretsStore(MNEMONIC, "mainnet");
      await store.put([record(1), record(2)]);
      // a later observation of the same outpoint never replaces the first record
      await store.put([record(1, { value: "9", assetBlindingFactor: "d4".repeat(32) }), record(3)]);

      const kept = await loadLiquidOutputSecrets(MNEMONIC, "mainnet");
      expect(kept.map((r) => r.vout).sort()).toEqual([1, 2, 3]);
      expect(kept.find((r) => r.vout === 1)).toEqual(record(1));

      const key = await liquidOutputSecretsStorageKey(MNEMONIC, "mainnet");
      const raw = JSON.stringify((await chrome.storage.local.get(key))[key]);
      expect(raw).not.toContain("b2".repeat(32));
      expect(raw).not.toContain("c3".repeat(32));
      expect(raw).not.toContain("1001");
    },
    TIMEOUT,
  );

  it(
    "keeps every record of concurrent writes",
    async () => {
      const store = createLiquidOutputSecretsStore(MNEMONIC, "mainnet");
      await Promise.all([store.put([record(1)]), store.put([record(2)]), store.put([record(3)])]);
      expect((await loadLiquidOutputSecrets(MNEMONIC, "mainnet")).length).toBe(3);
    },
    TIMEOUT,
  );

  it(
    "keeps every record when two stores of one wallet write at once",
    async () => {
      const first = createLiquidOutputSecretsStore(MNEMONIC, "mainnet");
      const second = createLiquidOutputSecretsStore(MNEMONIC, "mainnet");
      await Promise.all([
        first.put([record(1)]),
        second.put([record(2)]),
        first.put([record(3)]),
        second.put([record(4)]),
      ]);
      const kept = await loadLiquidOutputSecrets(MNEMONIC, "mainnet");
      expect(kept.map((r) => r.vout).sort()).toEqual([1, 2, 3, 4]);
    },
    TIMEOUT,
  );

  it(
    "ignores malformed records and keeps wallets and networks apart",
    async () => {
      await createLiquidOutputSecretsStore(MNEMONIC, "mainnet").put([
        record(1),
        record(2, { assetBlindingFactor: "xyz" }),
        record(3, { value: "-1" }),
      ]);
      await createLiquidOutputSecretsStore(MNEMONIC, "testnet").put([record(4)]);
      await createLiquidOutputSecretsStore(OTHER, "mainnet").put([record(5)]);

      expect((await loadLiquidOutputSecrets(MNEMONIC, "mainnet")).map((r) => r.vout)).toEqual([1]);
      expect((await loadLiquidOutputSecrets(MNEMONIC, "testnet")).map((r) => r.vout)).toEqual([4]);
      expect((await loadLiquidOutputSecrets(OTHER, "mainnet")).map((r) => r.vout)).toEqual([5]);
    },
    TIMEOUT,
  );

  it(
    "is handed to the engine on connect and writes through",
    async () => {
      const adapter = new LazyLiquidAdapter();
      await adapter.connect({
        protocol: "LIQUID",
        mnemonic: MNEMONIC,
        network: "mainnet",
      } as ProtocolConfig);
      const store = engine.connectConfig?.secretsStore as
        { put: (r: ReturnType<typeof record>[]) => Promise<void> } | undefined;
      expect(typeof store?.put).toBe("function");
      await store!.put([record(7)]);
      expect((await loadLiquidOutputSecrets(MNEMONIC, "mainnet")).map((r) => r.vout)).toEqual([7]);
    },
    TIMEOUT,
  );
});
