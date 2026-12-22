import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getBalance: vi.fn() }));
vi.mock("@/protocols/spark/client-manager", () => ({
  sparkClientManager: { getWallet: () => ({ getBalance: mocks.getBalance }) },
}));

import { handleAssetMessage } from "@/background/assets";
import type { MiddlewareDeps } from "@/background/middleware";

function makeSparkDeps(adapter: Record<string, unknown>): MiddlewareDeps {
  return {
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
    protocolManager: {
      getActiveProtocol: () => "SPARK",
      getAdapter: (protocol: string) => {
        if (protocol !== "SPARK") throw new Error(`Unexpected protocol ${protocol}`);
        return adapter;
      },
    } as unknown as MiddlewareDeps["protocolManager"],
  };
}

function send(action: string, data: Record<string, unknown>, deps: MiddlewareDeps) {
  const ensureSparkConnected = vi.fn().mockResolvedValue(undefined);
  const result = handleAssetMessage({
    action,
    data,
    deps,
    ensureArkadeConnected: vi.fn().mockResolvedValue(undefined),
    ensureSparkConnected,
  });
  return { result, ensureSparkConnected };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SPARK_GET_TOKEN_BALANCES", () => {
  it("returns exact base-unit strings from the Spark wallet, without the Flashnet merge", async () => {
    mocks.getBalance.mockResolvedValueOnce({
      balance: 0n,
      tokenBalances: new Map([
        [
          "btkn1logi",
          {
            ownedBalance: 2n ** 64n + 1n,
            availableToSendBalance: 0n,
            tokenMetadata: { tokenTicker: "LOGI", tokenName: "Logi" },
          },
        ],
      ]),
    });
    const deps = makeSparkDeps({ protocolName: "SPARK", isConnected: () => true });

    const { result, ensureSparkConnected } = send("SPARK_GET_TOKEN_BALANCES", {}, deps);
    await expect(result).resolves.toEqual([
      { id: "btkn1logi", ticker: "LOGI", name: "Logi", amount: "18446744073709551617" },
    ]);
    expect(ensureSparkConnected).not.toHaveBeenCalled();
  });

  it("returns an empty list when the wallet holds no tokens", async () => {
    mocks.getBalance.mockResolvedValueOnce({ balance: 5n, tokenBalances: new Map() });
    const deps = makeSparkDeps({ protocolName: "SPARK", isConnected: () => true });

    await expect(send("SPARK_GET_TOKEN_BALANCES", {}, deps).result).resolves.toEqual([]);
  });
});

describe("GET_ASSET_BALANCE on Spark", () => {
  it("still reads the balance when dropping the balance cache fails", async () => {
    const balance = { total: 10, available: 10 };
    const adapter = {
      protocolName: "SPARK",
      isConnected: () => true,
      refreshBalances: vi.fn().mockRejectedValue(new Error("refresh failed")),
      getAssetBalance: vi.fn().mockResolvedValue(balance),
    };

    const { result } = send(
      "GET_ASSET_BALANCE",
      { assetId: "btkn1logi", protocol: "SPARK" },
      makeSparkDeps(adapter),
    );
    await expect(result).resolves.toEqual(balance);
    expect(adapter.refreshBalances).toHaveBeenCalledOnce();
    expect(adapter.getAssetBalance).toHaveBeenCalledWith("btkn1logi");
  });
});
