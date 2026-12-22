/**
 * MAKER_V2_SWAP_STATUS and MAKER_V2_LIST_PAIRS answer with what the swap SDK
 * returns, and the SDK hands 64-bit integers over the wasm boundary as
 * bigint. Chrome messaging cannot carry a bigint and fails the whole response
 * with "Could not serialize message", so these must come back as plain JSON.
 * Synthetic swap events and pair tables exercise both safe integers and
 * values that need a lossless string representation.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("kaleidoswap", () => {
  class SwapClient {
    apiKeyId = undefined;
    apiKeyEnvironment = undefined;
    constructor(public url: string) {}
    async swap(id: string) {
      return {
        id,
        status: "transaction.confirmed",
        type: "submarine",
        paymentStatus: "confirmed",
        zeroConfRejected: undefined,
        events: [
          { kind: "created", ts: 1_700_000_000n },
          { kind: "deposit_confirmed", ts: 1_700_000_060n },
        ],
      };
    }
    async submarinePairs() {
      return {
        BTC: { BTC: { rate: 1 } },
        "L-BTC": {
          BTC: {
            hash: "h",
            rate: 1,
            limits: { maximal: 250_000n, minimal: 10_000n, maximalZeroConf: 0n },
            fees: { percentage: 0.25, minerFees: 120n },
          },
        },
        // Larger than Number can hold exactly: kept, as a string.
        "L-USDT": { BTC: { limits: { maximal: 2n ** 64n } } },
      };
    }
    async reversePairs() {
      return new Map([
        [
          "BTC",
          new Map<string, unknown>([
            ["BTC", { rate: 1 }],
            ["L-BTC", { fees: { minerFees: { lockup: 240n } } }],
          ]),
        ],
      ]);
    }
    async chainPairs() {
      return { BTC: { "L-USDT": { limits: { minimal: 10_000n } } } };
    }
    free() {}
  }
  return { init: vi.fn(async () => undefined), SwapClient };
});

import { SwapClient } from "kaleidoswap";
import { getMakerV2Swap, listMakerV2Pairs, toMessageSafe } from "@/background/maker-v2";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { clearStorage } from "./setup";

(chrome.runtime as unknown as { getURL: (p: string) => string }).getURL = (p) => p;

/** What Chrome messaging does to a response: JSON, and nothing it cannot hold. */
function roundTrip(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

describe("maker-v2 responses cross chrome messaging", () => {
  beforeEach(async () => {
    clearStorage();
    await chrome.storage.local.set({
      [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    });
  });

  it("returns a swap status with no bigint in it", async () => {
    const status = await getMakerV2Swap(null, "swap-test-001");
    expect(() => JSON.stringify(status)).not.toThrow();
    expect(roundTrip(status)).toEqual({
      id: "swap-test-001",
      status: "transaction.confirmed",
      type: "submarine",
      paymentStatus: "confirmed",
      events: [
        { kind: "created", ts: 1_700_000_000 },
        { kind: "deposit_confirmed", ts: 1_700_000_060 },
      ],
    });
  });

  it("returns the pair tables as plain JSON", async () => {
    const pairs = (await listMakerV2Pairs(null)) as Record<string, any>;
    expect(() => JSON.stringify(pairs)).not.toThrow();
    expect(roundTrip(pairs)).toEqual(pairs);
    expect(pairs.submarine["L-BTC"].BTC.limits).toEqual({
      maximal: 250_000,
      minimal: 10_000,
      maximalZeroConf: 0,
    });
    expect(pairs.submarine["L-USDT"].BTC.limits.maximal).toBe("18446744073709551616");
    expect(pairs.reverse).toEqual({
      BTC: { BTC: { rate: 1 }, "L-BTC": { fees: { minerFees: { lockup: 240 } } } },
    });
    expect(pairs.chain.BTC["L-USDT"].limits.minimal).toBe(10_000);
  });

  it.each(["maker-beta.mutinynet", "beta.signet"])(
    "keeps the BTC pairs on %s without requesting unsupported chain pairs",
    async (host) => {
      await chrome.storage.local.set({
        [STORAGE_KEYS.MAKER_V2_URL]: `https://${host}.kaleidoswap.com/v2`,
      });
      const chain = vi.spyOn(SwapClient.prototype, "chainPairs");
      try {
        const pairs = await listMakerV2Pairs(null);
        expect(chain).not.toHaveBeenCalled();
        expect(pairs.chain).toEqual({});
        expect(pairs.submarine).toHaveProperty("BTC.BTC");
        expect(pairs.reverse).toHaveProperty("BTC.BTC");
      } finally {
        chain.mockRestore();
      }
    },
  );

  it.each(["maker-next.mutinynet.kaleidoswap.com", "beta.signet.example.org"])(
    "propagates chain pair errors from %s",
    async (host) => {
      await chrome.storage.local.set({
        [STORAGE_KEYS.MAKER_V2_URL]: `https://${host}/v2`,
      });
      const chain = vi
        .spyOn(SwapClient.prototype, "chainPairs")
        .mockRejectedValueOnce(new Error("404"));
      try {
        await expect(listMakerV2Pairs(null)).rejects.toThrow("404");
      } finally {
        chain.mockRestore();
      }
    },
  );

  it("converts sets, dates and nested arrays, and drops functions", () => {
    expect(
      toMessageSafe({
        set: new Set([1n, "a"]),
        when: new Date(0),
        nested: [[3n]],
        fn: () => 1,
      }),
    ).toEqual({ set: [1, "a"], when: "1970-01-01T00:00:00.000Z", nested: [[3]], fn: undefined });
  });
});
