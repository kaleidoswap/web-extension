import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  findSparkTokenArrival,
  readDepositDetectionMetric,
  readSparkTokenSnapshot,
  shouldWatchSparkTokens,
  type SparkTokenSnapshot,
} from "@/lib/transfers/deposit-detection";
import { BTC_ASSET_ID } from "@/types/wallet";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { AccountReceiveResult } from "@/lib/transfers/execution";

// Mock background-api at the module boundary — the detection module uses
// the namespace import, so we replace the specific functions it calls.
vi.mock("@/lib/runtime/background-api-protocol", () => ({
  getOnchainBalance: vi.fn(),
  getAssetBalance: vi.fn(),
  getSparkTokenBalances: vi.fn(),
  getArkVtxos: vi.fn(),
  getArkBoardingUtxos: vi.fn(),
}));

const getOnchainBalanceMock = vi.mocked(backgroundApi.getOnchainBalance);
const getAssetBalanceMock = vi.mocked(backgroundApi.getAssetBalance);
const getSparkTokenBalancesMock = vi.mocked(backgroundApi.getSparkTokenBalances);
const getArkVtxosMock = vi.mocked(backgroundApi.getArkVtxos);
const getArkBoardingUtxosMock = vi.mocked(backgroundApi.getArkBoardingUtxos);

const DUMMY_RECEIVE_RESULT = {} as AccountReceiveResult;

function baseArgs(
  overrides: Partial<Parameters<typeof readDepositDetectionMetric>[0]> = {},
): Parameters<typeof readDepositDetectionMetric>[0] {
  return {
    selectedAssetId: BTC_ASSET_ID,
    effectiveAssetId: BTC_ASSET_ID,
    network: "onchain",
    btcSelectedAccount: "RGB",
    accountReceiveResult: DUMMY_RECEIVE_RESULT,
    isRgbConnected: true,
    newSparkAssetId: "",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getArkBoardingUtxosMock.mockResolvedValue([]);
});

describe("readDepositDetectionMetric — empty-asset-id guard", () => {
  it("returns null when effectiveAssetId is blank for an RGB asset (asset not yet entered)", async () => {
    // The SDK rejects empty asset IDs with "Invalid asset ID:" — bail
    // out instead of poll-spamming the error every detection cycle.
    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "rgb:new-pending",
        effectiveAssetId: "   ",
        network: "spark",
      }),
    );
    expect(out).toBeNull();
    expect(getOnchainBalanceMock).not.toHaveBeenCalled();
    expect(getAssetBalanceMock).not.toHaveBeenCalled();
  });

  it("does NOT bail out for BTC (BTC keeps an empty effectiveAssetId)", async () => {
    getOnchainBalanceMock.mockResolvedValueOnce({
      confirmed: 100,
      unconfirmed: 0,
      total: 100,
    });
    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: BTC_ASSET_ID,
        effectiveAssetId: "",
        network: "onchain",
      }),
    );
    expect(out).toBe(100);
  });
});

describe("readDepositDetectionMetric — BTC routing", () => {
  it("queries SPARK on-chain balance when btcSelectedAccount=SPARK", async () => {
    getOnchainBalanceMock.mockResolvedValueOnce({
      confirmed: 50_000,
      unconfirmed: 5_000,
      total: 55_000,
    });

    const out = await readDepositDetectionMetric(baseArgs({ btcSelectedAccount: "SPARK" }));
    expect(out).toBe(55_000);
    expect(getOnchainBalanceMock).toHaveBeenCalledWith("SPARK");
  });

  it("returns the total VTXO value when btcSelectedAccount=ARKADE", async () => {
    getArkVtxosMock.mockResolvedValueOnce([
      { value: 1_000 },
      { amount: "2000" },
      { value: 3_000n },
    ]);

    const out = await readDepositDetectionMetric(baseArgs({ btcSelectedAccount: "ARKADE" }));
    expect(out).toBe(6_000);
    expect(getArkVtxosMock).toHaveBeenCalled();
  });

  it("counts unconfirmed boarding UTXOs for an Arkade on-chain deposit", async () => {
    getArkVtxosMock.mockResolvedValueOnce([{ value: 1_000 }]);
    getArkBoardingUtxosMock.mockResolvedValueOnce([{ value: 5_000, confirmed: false }]);

    const out = await readDepositDetectionMetric(baseArgs({ btcSelectedAccount: "ARKADE" }));
    expect(out).toBe(6_000);
  });

  it("queries RGB-scoped on-chain balance when RGB is connected and account is RGB", async () => {
    getOnchainBalanceMock.mockResolvedValueOnce({
      confirmed: 12,
      unconfirmed: 0,
      total: 12,
    });

    const out = await readDepositDetectionMetric(
      baseArgs({ btcSelectedAccount: "RGB", isRgbConnected: true }),
    );
    expect(out).toBe(12);
    expect(getOnchainBalanceMock).toHaveBeenCalledWith("RGB_LN");
  });

  it("queries the default adapter when RGB is NOT connected", async () => {
    getOnchainBalanceMock.mockResolvedValueOnce({
      confirmed: 7,
      unconfirmed: 0,
      total: 7,
    });

    const out = await readDepositDetectionMetric(
      baseArgs({ btcSelectedAccount: "RGB", isRgbConnected: false }),
    );
    expect(out).toBe(7);
    expect(getOnchainBalanceMock).toHaveBeenCalledWith(undefined);
  });

  it("falls past the BTC fast-path into the on-chain branch when accountReceiveResult is missing", async () => {
    // The BTC branch is gated on `accountReceiveResult` being truthy.
    // When the address hasn't been issued yet, the function falls through
    // to the on-chain RGB branch (network=onchain default), which calls
    // getAssetBalance with the BTC asset id.
    getAssetBalanceMock.mockResolvedValueOnce({
      future: 0,
      total: 0,
    } as unknown as Awaited<ReturnType<typeof backgroundApi.getAssetBalance>>);

    const out = await readDepositDetectionMetric(baseArgs({ accountReceiveResult: null }));
    expect(out).toBe(0);
    // Document the fall-through: getAssetBalance is what got called, not
    // getOnchainBalance — locks in the routing.
    expect(getAssetBalanceMock).toHaveBeenCalledWith(BTC_ASSET_ID, "RGB_LN");
    expect(getOnchainBalanceMock).not.toHaveBeenCalled();
  });
});

describe("readDepositDetectionMetric — Spark network", () => {
  it("queries Spark asset balance for a non-BTC token", async () => {
    getAssetBalanceMock.mockResolvedValueOnce({
      available: 500,
      total: 500,
    } as unknown as Awaited<ReturnType<typeof backgroundApi.getAssetBalance>>);

    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "btkn1usdb",
        effectiveAssetId: "btkn1usdb",
        network: "spark",
      }),
    );
    expect(out).toBe(500);
    expect(getAssetBalanceMock).toHaveBeenCalledWith("btkn1usdb", "SPARK");
  });

  it("keeps the baseline unset when the token listing is unavailable", async () => {
    getAssetBalanceMock.mockRejectedValueOnce(
      Object.assign(new Error("Asset not found: btkn1logi"), { code: "ASSET_NOT_FOUND" }),
    );

    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "btkn1logi",
        effectiveAssetId: "btkn1logi",
        network: "spark",
        accountReceiveResult: null,
        newSparkAssetId: "new:SPARK",
      }),
    );
    expect(out).toBeNull();
  });

  it("still surfaces other Spark balance errors", async () => {
    getAssetBalanceMock.mockRejectedValueOnce(
      Object.assign(new Error("Failed to list assets"), { code: "LIST_ASSETS_ERROR" }),
    );

    await expect(
      readDepositDetectionMetric(
        baseArgs({
          selectedAssetId: "btkn1logi",
          effectiveAssetId: "btkn1logi",
          network: "spark",
          accountReceiveResult: null,
        }),
      ),
    ).rejects.toThrow("Failed to list assets");
  });

  it("falls back to `total` when `available` is missing", async () => {
    getAssetBalanceMock.mockResolvedValueOnce({
      available: undefined,
      total: 200,
    } as unknown as Awaited<ReturnType<typeof backgroundApi.getAssetBalance>>);

    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "btkn1usdb",
        effectiveAssetId: "btkn1usdb",
        network: "spark",
      }),
    );
    expect(out).toBe(200);
  });

  it("uses Spark on-chain balance for BTC on the Spark network", async () => {
    getOnchainBalanceMock.mockResolvedValueOnce({
      confirmed: 1000,
      unconfirmed: 100,
      total: 1100,
    });

    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "rgb:foo",
        effectiveAssetId: BTC_ASSET_ID,
        network: "spark",
        accountReceiveResult: null,
      }),
    );
    expect(out).toBe(1100);
    expect(getOnchainBalanceMock).toHaveBeenCalledWith("SPARK");
  });

  it("does not use BTC balance for the new-Spark-asset placeholder", async () => {
    // When the user is in the middle of issuing a new Spark token, the
    // effective ID matches `newSparkAssetId` and the SDK doesn't yet
    // know about it — fall back to the on-chain BTC balance.
    getOnchainBalanceMock.mockResolvedValueOnce({
      confirmed: 42,
      unconfirmed: 0,
      total: 42,
    });

    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "issuing-new",
        effectiveAssetId: "placeholder-id",
        network: "spark",
        accountReceiveResult: null,
        newSparkAssetId: "placeholder-id",
      }),
    );
    expect(out).toBeNull();
    expect(getOnchainBalanceMock).not.toHaveBeenCalled();
  });
});

describe("readDepositDetectionMetric — Arkade network", () => {
  it("returns the selected Arkade asset total", async () => {
    getArkVtxosMock.mockResolvedValueOnce([
      {
        assets: [
          { assetId: "rgb:something", amount: 2 },
          { assetId: "other", amount: 100 },
        ],
      },
      { assets: [{ assetId: "rgb:something", amount: "3" }] },
    ]);

    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "rgb:something",
        effectiveAssetId: "rgb:something",
        network: "arkade",
        accountReceiveResult: null,
      }),
    );
    expect(out).toBe(5);
    expect(getArkVtxosMock).toHaveBeenCalled();
  });

  it("does not report lifecycle reshaping as a deposit when total Arkade value is unchanged", async () => {
    getArkVtxosMock
      .mockResolvedValueOnce([{ value: 6_000 }, { value: 4_000 }])
      .mockResolvedValueOnce([{ value: 10_000 }]);

    const args = baseArgs({
      selectedAssetId: BTC_ASSET_ID,
      effectiveAssetId: BTC_ASSET_ID,
      network: "arkade",
      btcSelectedAccount: "ARKADE",
    });
    const beforeLifecycleRun = await readDepositDetectionMetric(args);
    const afterLifecycleRun = await readDepositDetectionMetric(args);

    expect(beforeLifecycleRun).toBe(10_000);
    expect(afterLifecycleRun).toBe(10_000);
  });
});

describe("readDepositDetectionMetric — On-chain RGB", () => {
  it("queries RGB asset balance via the RGB adapter, not the active one", async () => {
    // The active adapter may be SPARK/ARKADE but RGB asset IDs are only
    // known to the RGB adapter — explicit protocol passthrough.
    getAssetBalanceMock.mockResolvedValueOnce({
      future: 75,
      total: 100,
    } as unknown as Awaited<ReturnType<typeof backgroundApi.getAssetBalance>>);

    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "rgb:asset-1",
        effectiveAssetId: "rgb:asset-1",
        network: "onchain",
        accountReceiveResult: null,
      }),
    );
    expect(out).toBe(75);
    expect(getAssetBalanceMock).toHaveBeenCalledWith("rgb:asset-1", "RGB_LN");
  });

  it("falls back to total when future is missing", async () => {
    getAssetBalanceMock.mockResolvedValueOnce({
      future: undefined,
      total: 250,
    } as unknown as Awaited<ReturnType<typeof backgroundApi.getAssetBalance>>);

    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "rgb:asset-1",
        effectiveAssetId: "rgb:asset-1",
        network: "onchain",
        accountReceiveResult: null,
      }),
    );
    expect(out).toBe(250);
  });
});

describe("readDepositDetectionMetric — lightning network", () => {
  it("watches total + offchain_outbound for an RGB asset received over LN", async () => {
    // RGB over LN settles into the channel balance, reported as
    // offchain_outbound; the on-chain total does not move. Watch both so an
    // LN settle (or on-chain fallback) is detected.
    getAssetBalanceMock.mockResolvedValueOnce({
      total: 40,
      offchain_outbound: 60,
    } as unknown as Awaited<ReturnType<typeof backgroundApi.getAssetBalance>>);

    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "rgb:asset-1",
        effectiveAssetId: "rgb:asset-1",
        network: "lightning",
        accountReceiveResult: null,
      }),
    );
    expect(out).toBe(100);
    expect(getAssetBalanceMock).toHaveBeenCalledWith("rgb:asset-1", "RGB_LN");
  });

  it("returns null for BTC over LN (handled by the BTC branch, not here)", async () => {
    const out = await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: BTC_ASSET_ID,
        effectiveAssetId: BTC_ASSET_ID,
        network: "lightning",
        accountReceiveResult: null,
      }),
    );
    expect(out).toBeNull();
    expect(getOnchainBalanceMock).not.toHaveBeenCalled();
    expect(getAssetBalanceMock).not.toHaveBeenCalled();
    expect(getArkVtxosMock).not.toHaveBeenCalled();
  });
});

describe("Spark token arrival detection", () => {
  const sparkArgs = {
    selectedAssetId: BTC_ASSET_ID,
    effectiveAssetId: BTC_ASSET_ID,
    network: "spark" as const,
    btcSelectedAccount: "SPARK" as const,
    accountReceiveResult: null,
    newSparkAssetId: "new:SPARK",
  };

  it("watches tokens only for the explicit new-Spark-asset receive", () => {
    expect(shouldWatchSparkTokens(sparkArgs)).toBe(false);
    expect(
      shouldWatchSparkTokens({
        ...sparkArgs,
        selectedAssetId: "new:SPARK",
        effectiveAssetId: "new:SPARK",
      }),
    ).toBe(true);
    expect(
      shouldWatchSparkTokens({
        ...sparkArgs,
        network: "lightning",
        accountReceiveResult: DUMMY_RECEIVE_RESULT,
      }),
    ).toBe(false);
  });

  it("does not watch tokens for a selected token or a non-Spark receive", () => {
    expect(
      shouldWatchSparkTokens({
        ...sparkArgs,
        selectedAssetId: "btkn1usdb",
        effectiveAssetId: "btkn1usdb",
      }),
    ).toBe(false);
    expect(
      shouldWatchSparkTokens({
        ...sparkArgs,
        network: "onchain",
        btcSelectedAccount: "RGB",
        accountReceiveResult: DUMMY_RECEIVE_RESULT,
      }),
    ).toBe(false);
  });

  it("snapshots exact Spark token balances from the Spark wallet read", async () => {
    getSparkTokenBalancesMock.mockResolvedValueOnce([
      { id: "btkn1logi", ticker: "LOGI", name: "Logi", amount: "9007199254740993" },
      { id: "btkn1bad", ticker: "BAD", name: "Bad", amount: "not-a-number" },
    ]);

    const snapshot = await readSparkTokenSnapshot();
    expect(getSparkTokenBalancesMock).toHaveBeenCalledOnce();
    expect([...snapshot.values()]).toEqual([
      { id: "btkn1logi", ticker: "LOGI", name: "Logi", amount: 9007199254740993n },
      { id: "btkn1bad", ticker: "BAD", name: "Bad", amount: 0n },
    ]);
  });

  it("detects a one-unit arrival on a balance beyond 2^53", async () => {
    getSparkTokenBalancesMock
      .mockResolvedValueOnce([
        { id: "btkn1logi", ticker: "LOGI", name: "Logi", amount: "9007199254740992" },
      ])
      .mockResolvedValueOnce([
        { id: "btkn1logi", ticker: "LOGI", name: "Logi", amount: "9007199254740993" },
      ]);

    const baseline = await readSparkTokenSnapshot();
    const current = await readSparkTokenSnapshot();
    expect(findSparkTokenArrival(baseline, current)?.id).toBe("btkn1logi");
  });

  function snapshotOf(...entries: [string, number][]): SparkTokenSnapshot {
    return new Map(
      entries.map(([id, amount]) => [
        id,
        { id, ticker: id.toUpperCase(), name: id, amount: BigInt(amount) },
      ]),
    );
  }

  it("reports a token that was not held before", () => {
    expect(
      findSparkTokenArrival(snapshotOf(["usdb", 5]), snapshotOf(["usdb", 5], ["logi", 1])),
    ).toEqual({
      id: "logi",
      ticker: "LOGI",
      name: "logi",
    });
  });

  it("reports a token whose balance grew", () => {
    expect(findSparkTokenArrival(snapshotOf(["usdb", 5]), snapshotOf(["usdb", 6]))?.id).toBe(
      "usdb",
    );
  });

  it("ignores unchanged or decreased balances", () => {
    expect(findSparkTokenArrival(snapshotOf(["usdb", 5]), snapshotOf(["usdb", 5]))).toBeNull();
    expect(findSparkTokenArrival(snapshotOf(["usdb", 5]), snapshotOf(["usdb", 2]))).toBeNull();
    expect(findSparkTokenArrival(snapshotOf(["usdb", 5]), snapshotOf())).toBeNull();
  });
});

it("does not treat BTC growth as completion of a new token receive", async () => {
  getOnchainBalanceMock.mockResolvedValue({ confirmed: 50000, unconfirmed: 0, total: 50000 });
  expect(
    await readDepositDetectionMetric(
      baseArgs({
        selectedAssetId: "new:SPARK",
        effectiveAssetId: "new:SPARK",
        newSparkAssetId: "new:SPARK",
        network: "spark",
        accountReceiveResult: null,
      }),
    ),
  ).toBeNull();
  expect(getOnchainBalanceMock).not.toHaveBeenCalled();
});
