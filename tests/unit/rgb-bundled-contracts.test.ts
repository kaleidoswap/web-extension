import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import init, * as rgb from "@utexo/rgb-lib-wasm";
import { RgbLibWasmAdapter } from "@kaleidoswap/wallet-engine/adapters/wdk/wasm-rgb";
import { countRgbAssets } from "@/background/rgb-backup-copies";
import { USDT_RGB_CONTRACT_IDS } from "@/lib/assets/known-assets";
import { ensureBundledContract, type ContractWallet } from "@/protocols/rgb-l1/bundled-contracts";
import { importContractsForInvoices } from "@/protocols/rgb-l1/wasm-loader";

const USDT = USDT_RGB_CONTRACT_IDS.mainnet;
const SIGNET_USDT = USDT_RGB_CONTRACT_IDS.signet;
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/** A real, offline rgb-lib wallet set up as the engine does. */
async function openWallet(
  network: "Mainnet" | "Signet" | "SignetCustom",
  dataDir: string,
  bfa = true,
) {
  const keys = rgb.restoreKeys(network, MNEMONIC, "Taproot");
  const mainnet = network === "Mainnet";
  return await rgb.Wallet.create(
    {
      dataDir,
      bitcoinNetwork: network,
      databaseType: "Sqlite",
      maxAllocationsPerUtxo: 5,
      allowRecklessSchemas: mainnet && bfa,
      supportedSchemas: bfa ? ["Nia", "Bfa"] : ["Nia"],
    } as never,
    {
      accountXpubVanilla: keys.accountXpubVanilla,
      accountXpubColored: keys.accountXpubColored,
      masterFingerprint: keys.masterFingerprint,
      witnessVersion: keys.witnessVersion,
      mnemonic: MNEMONIC,
      vanillaKeychain: null,
    } as never,
  );
}

describe("contracts shipped with the wallet", () => {
  beforeAll(async () => {
    const path = createRequire(import.meta.url).resolve(
      "@utexo/rgb-lib-wasm/rgb_lib_wasm_bindings_bg.wasm",
    );
    await init({ module_or_path: readFileSync(path) });
  });

  it.each([
    ["Mainnet", USDT],
    ["Signet", SIGNET_USDT],
  ] as const)("imports %s USDT into rgb-lib under the expected id, once", async (network, id) => {
    const wallet = await openWallet(network, `bundled-${network}`);
    expect(() => wallet.getAssetBalance(id)).toThrow(/not found/);
    await ensureBundledContract(wallet as unknown as ContractWallet, id);
    expect(wallet.getAssetMetadata(id)).toMatchObject({ ticker: "USDTBitcoin", precision: 6 });
    expect(Number(wallet.getAssetBalance(id).settled)).toBe(0);

    const again = vi.spyOn(wallet, "importContract");
    await ensureBundledContract(wallet as unknown as ContractWallet, id);
    expect(again).not.toHaveBeenCalled();
  });

  it.each([
    ["mainnet USDT on signet", "Signet", USDT, true],
    ["signet USDT on mainnet", "Mainnet", SIGNET_USDT, true],
    ["signet USDT on Mutinynet", "SignetCustom", SIGNET_USDT, true],
    ["mainnet USDT without BFA", "Mainnet", USDT, false],
  ] as const)("does not import %s", async (name, network, id, bfa) => {
    const wallet = await openWallet(network, `refused-${name}`, bfa);
    const tried = vi.spyOn(wallet, "importContract");
    await ensureBundledContract(wallet as unknown as ContractWallet, id);
    expect(tried).toHaveBeenCalledOnce();
    expect(() => wallet.getAssetBalance(id)).toThrow(/not found/);
  });

  it("imports before the invoice, and only for a shipped asset it names", async () => {
    const calls: string[] = [];
    const adapter = {
      account: {
        getAssetMetadata: vi.fn(async () => {
          throw new Error("Asset with id x not found");
        }),
        importContract: vi.fn(async () => void calls.push("import")),
      },
      createRgbInvoice: async (params: Record<string, unknown>) => {
        calls.push(`invoice ${String(params.assetId)}`);
      },
    };
    importContractsForInvoices(adapter);
    await adapter.createRgbInvoice({ assetId: undefined });
    await adapter.createRgbInvoice({ assetId: "rgb:other" });
    await adapter.createRgbInvoice({ assetId: USDT });
    expect(calls).toEqual(["invoice undefined", "invoice rgb:other", "import", `invoice ${USDT}`]);
  });
});

describe("the asset count that protects the cloud backup", () => {
  const empty = { total: 0, settled: 0, future: 0, spendable: 0, pending: 0, locked: 0 };

  it("ignores a shipped contract with nothing held, and nothing else", () => {
    expect(countRgbAssets([{ id: "BTC" }, { id: USDT, balance: empty }])).toBe(0);
    expect(countRgbAssets([{ id: USDT, balance: { ...empty, future: 5 } }])).toBe(1);
    expect(countRgbAssets([{ id: USDT }])).toBe(1);
    expect(countRgbAssets([{ id: "rgb:other", balance: empty }])).toBe(1);
  });

  it("counts a shipped contract whose balance does not state every amount", () => {
    expect(countRgbAssets([{ id: USDT, balance: {} }])).toBe(1);
    expect(countRgbAssets([{ id: USDT, balance: { ...empty, future: undefined } }])).toBe(1);
  });

  it("recognises the empty balance the engine gives an imported contract", async () => {
    const wallet = await openWallet("Mainnet", "bundled-count");
    await ensureBundledContract(wallet as unknown as ContractWallet, USDT);
    const adapter = new RgbLibWasmAdapter();
    Object.assign(adapter, {
      connected: true,
      account: {
        listAssets: (schemas: never) => wallet.listAssets(schemas),
        getBtcBalance: () => ({ vanilla: {}, colored: {} }),
      },
    });
    const assets = await adapter.listAssets();
    expect(assets.map((a) => a.id)).toContain(USDT);
    expect(countRgbAssets(assets)).toBe(0);
  });
});
