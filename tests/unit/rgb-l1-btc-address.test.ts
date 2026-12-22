/**
 * The refund's Bitcoin address, derived offline, is the address the RGB-L1
 * wallet itself hands out: same seed, same vanilla descriptor, same order.
 * Checked against rgb-lib-wasm (the engine the RGB-L1 account runs) on a
 * public test mnemonic, and against the BIP86 test vectors.
 */

import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  deriveRgbL1VanillaAddresses,
  firstUnusedRgbL1VanillaAddress,
  rgbL1VanillaPath,
} from "@/lib/wallet/rgb-l1-btc-address";

/** BIP86's own test mnemonic: public, holds nothing. */
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

type RgbLibWasm = {
  initSync(input: { module: Uint8Array }): unknown;
  restoreKeys(network: string, mnemonic: string, witnessVersion: string): Record<string, string>;
  Wallet: {
    create(
      walletData: Record<string, unknown>,
      keys: Record<string, unknown>,
    ): Promise<{ getAddress(): string; free(): void }>;
  };
};

async function loadRgbLibWasm(): Promise<RgbLibWasm> {
  const require = createRequire(import.meta.url);
  const pkg = dirname(require.resolve("@utexo/rgb-lib-wasm/package.json"));
  const mod = (await import(
    /* @vite-ignore */ join(pkg, "rgb_lib_wasm_bindings.js")
  )) as unknown as RgbLibWasm;
  mod.initSync({ module: readFileSync(join(pkg, "rgb_lib_wasm_bindings_bg.wasm")) });
  return mod;
}

/** A fresh RGB-L1 wallet built the way wallet-engine's RgbLibWasmAdapter builds it. */
function rgbLibWallet(wasm: RgbLibWasm, rgbNetwork: string) {
  const keys = wasm.restoreKeys(rgbNetwork, MNEMONIC, "Taproot");
  return wasm.Wallet.create(
    {
      dataDir: `test-${rgbNetwork.toLowerCase()}`,
      bitcoinNetwork: rgbNetwork,
      databaseType: "Sqlite",
      maxAllocationsPerUtxo: 5,
      supportedSchemas: ["Nia"],
      allowRecklessSchemas: false,
    },
    {
      accountXpubVanilla: keys.accountXpubVanilla,
      accountXpubColored: keys.accountXpubColored,
      masterFingerprint: keys.masterFingerprint,
      witnessVersion: keys.witnessVersion,
      mnemonic: MNEMONIC,
      vanillaKeychain: null,
    },
  );
}

describe("the RGB-L1 account's BTC address, derived offline", () => {
  it("follows BIP86 (m/86'/coin'/0'/0/i)", () => {
    expect(deriveRgbL1VanillaAddresses(MNEMONIC, "mainnet", [0, 1])).toEqual([
      "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr",
      "bc1p4qhjn9zdvkux4e44uhx8tc55attvtyu358kutcqkudyccelu0was9fqzwh",
    ]);
    expect(rgbL1VanillaPath("mutinynet", 7)).toBe("m/86'/1'/0'/0/7");
    expect(rgbL1VanillaPath("mainnet", 0)).toBe("m/86'/0'/0'/0/0");
  });

  it("is what rgb-lib-wasm's own wallet returns, in order, on Mutinynet and mainnet", async () => {
    const wasm = await loadRgbLibWasm();
    // wallet-engine maps Mutinynet to rgb-lib's SignetCustom.
    for (const [rgbNetwork, chain] of [
      ["SignetCustom", "mutinynet"],
      ["Mainnet", "mainnet"],
    ] as const) {
      const wallet = await rgbLibWallet(wasm, rgbNetwork);
      try {
        const fromRgbLib = [wallet.getAddress(), wallet.getAddress(), wallet.getAddress()];
        expect(deriveRgbL1VanillaAddresses(MNEMONIC, chain, [0, 1, 2])).toEqual(fromRgbLib);
      } finally {
        wallet.free();
      }
    }
  }, 30_000);

  it("picks the first address with no history, and its path", async () => {
    const all = deriveRgbL1VanillaAddresses(MNEMONIC, "mutinynet", [...Array(16).keys()]);
    const used = new Set(all.slice(0, 13));
    const seen: string[] = [];
    const own = await firstUnusedRgbL1VanillaAddress(MNEMONIC, "mutinynet", async (address) => {
      seen.push(address);
      return used.has(address);
    });
    expect(own).toEqual({ address: all[13], index: 13, path: "m/86'/1'/0'/0/13" });
    // Batches of ten: it stops at the batch holding the first free index.
    expect(seen).toHaveLength(20);
  });

  it("never guesses when the indexer cannot tell", async () => {
    await expect(
      firstUnusedRgbL1VanillaAddress(MNEMONIC, "mutinynet", async () => {
        throw new Error("Esplora answered 503");
      }),
    ).rejects.toThrow("503");
    await expect(
      firstUnusedRgbL1VanillaAddress(MNEMONIC, "mutinynet", async () => true, 30),
    ).rejects.toThrow("no unused Bitcoin address in the first 30");
  });
});
