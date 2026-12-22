import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertSwapNetworkCurrent,
  isMakerV2Configured,
  liquidToSwapNetwork,
  loadMakerV2Config,
  recordNetwork,
  resolveMakerV2Network,
} from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { clearStorage } from "./setup";

/**
 * The swap network used to be a hard-coded "signet". It now follows the
 * Liquid account, because Liquid is the chain this venue locks on and the SDK
 * validates the maker's lockup address against the network it is given.
 */
describe("maker-v2 swap network", () => {
  beforeEach(() => clearStorage());

  it("maps Liquid mainnet to mainnet and Liquid testnet to the signet maker", () => {
    expect(liquidToSwapNetwork("mainnet")).toBe("mainnet");
    // "testnet" in the SDK is testnet3, which no KaleidoSwap maker serves.
    expect(liquidToSwapNetwork("testnet")).toBe("signet");
  });

  it("reads the Liquid account network from storage", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "testnet" } },
    });
    expect(await resolveMakerV2Network()).toBe("signet");

    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "mainnet" } },
    });
    expect(await resolveMakerV2Network()).toBe("mainnet");
  });

  it("treats a record without a network as the signet swap it was", () => {
    expect(recordNetwork({})).toBe("signet");
    expect(recordNetwork({ network: "mainnet" })).toBe("mainnet");
  });

  it("refuses a swap made on another network than the account's", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "mainnet" } },
    });
    await expect(assertSwapNetworkCurrent({ id: "s1" })).rejects.toThrow(/signet/);
    await expect(
      assertSwapNetworkCurrent({ id: "s1", network: "mainnet" }),
    ).resolves.toBeUndefined();
  });

  it("defaults to KaleidoSwap's signet maker on signet, and to none on mainnet", async () => {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mutinynet" } },
    });
    expect(await isMakerV2Configured()).toBe(true);
    expect((await loadMakerV2Config(null))?.makerUrl).toBe(
      process.env.VITE_MUTINYNET_MAKER_ALIASES === "1"
        ? "https://maker-next.mutinynet.kaleidoswap.com/v2"
        : "https://maker.signet.kaleidoswap.com/v2",
    );

    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mainnet" } },
    });
    expect(await isMakerV2Configured()).toBe(false);

    // A stored maker wins over the default.
    await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.example/v2" });
    expect((await loadMakerV2Config(null))?.makerUrl).toBe("https://maker.example/v2");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("sends the build partner key only to the default signet maker", async () => {
    vi.stubEnv("VITE_SIGNET_PARTNER_API_KEY", "kld_test_build");
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mutinynet" } },
    });
    expect((await loadMakerV2Config(null))?.apiKey).toBe("kld_test_build");

    await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.example/v2" });
    expect((await loadMakerV2Config(null))?.apiKey).toBeUndefined();

    await chrome.storage.local.set({
      [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
      [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mainnet" } },
    });
    expect((await loadMakerV2Config(null))?.apiKey).toBeUndefined();
  });

  it.each(["beta.signet", "maker-beta.mutinynet"])("keeps %s separate from Next", async (host) => {
    vi.stubEnv("VITE_SIGNET_PARTNER_API_KEY", "kld_test_build");
    const makerUrl = `https://${host}.kaleidoswap.com/v2`;
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mutinynet" } },
      [STORAGE_KEYS.MAKER_V2_URL]: makerUrl,
    });
    expect(await loadMakerV2Config(null)).toEqual({ makerUrl, apiKey: undefined });
  });

  it("sends no partner key when the build has none", async () => {
    vi.stubEnv("VITE_SIGNET_PARTNER_API_KEY", "");
    await chrome.storage.local.set({
      [STORAGE_KEYS.PROTOCOLS]: { rgbL1: { network: "mutinynet" } },
    });
    expect((await loadMakerV2Config(null))?.apiKey).toBeUndefined();
  });
});
