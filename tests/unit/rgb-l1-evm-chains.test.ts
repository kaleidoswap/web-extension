import { describe, expect, it } from "vitest";
import {
  getDefaultRgbL1EvmChains,
  parseRgbL1EvmChains,
  SEPOLIA_EVM_CHAIN,
  ARBITRUM_ONE_EVM_CHAIN,
} from "../../src/lib/config";
import { resolveRgbL1BfaOptions } from "../../src/background/rgb-l1-evm-chains";

const ANVIL = { rpcUrl: "http://127.0.0.1:8545", minMintLockBlocks: 2, maxMintLockBlocks: 100 };

describe("RGB-L1 EVM chains for BFA mints", () => {
  it("uses the local anvil chain on regtest", () => {
    expect(getDefaultRgbL1EvmChains("regtest")).toEqual({ "31337": ANVIL });
  });

  it("checks the RGB faucet's BFA mints on Sepolia on mutinynet", () => {
    expect(getDefaultRgbL1EvmChains("mutinynet")).toEqual({ "11155111": SEPOLIA_EVM_CHAIN });
    expect(SEPOLIA_EVM_CHAIN.rpcUrl.startsWith("https://")).toBe(true);
  });

  it.each(["mainnet", "signet"] as const)(
    "checks UTEXO USDT mints on Arbitrum One on %s",
    (network) => {
      expect(getDefaultRgbL1EvmChains(network)).toEqual({ "42161": ARBITRUM_ONE_EVM_CHAIN });
      expect(ARBITRUM_ONE_EVM_CHAIN.rpcUrl.startsWith("https://")).toBe(true);
    },
  );

  it("sets none on testnet", () => {
    expect(getDefaultRgbL1EvmChains("testnet")).toEqual({});
  });

  it("opens BFA assets on mainnet only once the risks were accepted", async () => {
    const never = async () => null;
    const accepted = async () => 1_700_000_000_000;
    expect((await resolveRgbL1BfaOptions("mainnet", never)).allowBfaOnMainnet).toBe(false);
    expect((await resolveRgbL1BfaOptions("mainnet", accepted)).allowBfaOnMainnet).toBe(true);
    expect((await resolveRgbL1BfaOptions("signet", accepted)).allowBfaOnMainnet).toBe(false);
  });

  it("reads the build override per network", () => {
    expect(parseRgbL1EvmChains(JSON.stringify({ mutinynet: { "31337": ANVIL } }))).toEqual({
      mutinynet: { "31337": ANVIL },
    });
  });

  it("drops unknown networks, invalid chains and bad JSON", () => {
    expect(
      parseRgbL1EvmChains(
        JSON.stringify({
          moon: { "1": ANVIL },
          mutinynet: {
            x: ANVIL,
            "2": { ...ANVIL, rpcUrl: "ftp://a" },
            "3": { ...ANVIL, minMintLockBlocks: "2" },
            "4": { ...ANVIL, minMintLockBlocks: -1 },
            "5": { ...ANVIL, minMintLockBlocks: 200, maxMintLockBlocks: 100 },
          },
        }),
      ),
    ).toEqual({ mutinynet: {} });
    expect(parseRgbL1EvmChains("{")).toEqual({});
    expect(parseRgbL1EvmChains("[]")).toEqual({});
    expect(parseRgbL1EvmChains(undefined)).toEqual({});
  });

  it("ignores inherited object keys as networks", () => {
    const parsed = parseRgbL1EvmChains(
      '{"__proto__":{"1":{}},"toString":{"1":{}},"constructor":{"1":{}}}',
    );
    expect(Object.keys(parsed)).toEqual([]);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(getDefaultRgbL1EvmChains("constructor" as never)).toEqual({});
  });

  it("takes https only in production builds", () => {
    const raw = JSON.stringify({
      mutinynet: {
        "1": ANVIL,
        "2": { ...ANVIL, rpcUrl: "https://arb.example" },
        "3": { ...ANVIL, rpcUrl: "http://anvil.internal:8545" },
      },
    });
    expect(Object.keys(parseRgbL1EvmChains(raw, true).mutinynet ?? {})).toEqual(["2"]);
    expect(Object.keys(parseRgbL1EvmChains(raw, false).mutinynet ?? {})).toEqual(["1", "2", "3"]);
  });
});
