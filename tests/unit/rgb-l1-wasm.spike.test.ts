// SPIKE (not a real unit test): proves @utexo/rgb-lib-wasm instantiates and its
// offline API works under a service-worker-like JS runtime. IndexedDB is
// polyfilled (the SW has it natively). goOnline()/sync() need a live indexer and
// are validated on-device, not here.
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import init, {
  init as rgbInit,
  generateKeys,
  restoreKeys,
  Wallet,
  type SinglesigKeysInput,
  type WalletDataInput,
} from "@utexo/rgb-lib-wasm";

const WASM_PATH = fileURLToPath(
  new URL(
    "../../node_modules/@utexo/rgb-lib-wasm/rgb_lib_wasm_bindings_bg.wasm",
    import.meta.url,
  ),
);

describe("rgb-lib-wasm spike", () => {
  // 30s timeout: loading/compiling the ~10MB wasm binary can exceed the 5s
  // default under parallel suite I/O with cold file caches.
  it("instantiates the wasm module from bytes (no fetch/fs needed)", async () => {
    const bytes = readFileSync(WASM_PATH);
    // wasm-bindgen web target: init() accepts a BufferSource as well as a URL.
    await init({ module_or_path: bytes });
    expect(typeof rgbInit).toBe("function");
    rgbInit(); // rgb-lib panic-hook / logging init
  }, 30_000);

  it("derives keys and constructs an offline wallet, returns an address", async () => {
    const network = "Regtest";
    const keys = generateKeys(network, "Taproot");
    // eslint-disable-next-line no-console
    console.log("[spike] generateKeys keys =", JSON.stringify(keys, null, 2));

    expect(keys.mnemonic).toBeTruthy();
    const restored = restoreKeys(network, keys.mnemonic, "Taproot");
    console.log("[spike] restoreKeys =", JSON.stringify(restored, null, 2));

    // Build WalletData from the derived keys. Field names follow rgb-lib's
    // WalletData; data_dir/database_type are ignored by the wasm (IndexedDB).
    // serde expects camelCase field names (see "missing field `dataDir`").
    const walletData: WalletDataInput = {
      dataDir: "rgb-l1-spike",
      bitcoinNetwork: network,
      databaseType: "Sqlite",
      maxAllocationsPerUtxo: 5,
      supportedSchemas: ["Nia", "Ifa"],
      allowRecklessSchemas: false,
    };
    const walletKeys: SinglesigKeysInput = {
      mnemonic: keys.mnemonic,
      masterFingerprint: keys.masterFingerprint,
      accountXpubVanilla: keys.accountXpubVanilla,
      accountXpubColored: keys.accountXpubColored,
      witnessVersion: keys.witnessVersion,
      vanillaKeychain: null,
    };

    let wallet: Wallet | null = null;
    try {
      wallet = await Wallet.create(walletData, walletKeys);
    } catch (e) {
      console.log("[spike] Wallet.create error:", String(e));
    }

    expect(wallet, "wallet should construct from derived keys").toBeTruthy();
    if (!wallet) return;

    const address = wallet.getAddress();
    console.log("[spike] getAddress =", address);
    expect(typeof address).toBe("string");
    expect(address.length).toBeGreaterThan(10);

    const assets = wallet.listAssets([]);
    console.log("[spike] listAssets =", JSON.stringify(assets));
    const wd = wallet.getWalletData();
    console.log("[spike] getWalletData keys =", Object.keys(wd ?? {}));
  }, 30_000);
});
