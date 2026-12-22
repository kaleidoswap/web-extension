import { beforeEach, expect, it, vi } from "vitest";
import { createAssetsSlice, resetAssetsCacheLatch } from "@/store/slices/assets.slice";
import { deriveWalletAccounts } from "@/lib/wallet/accounts";
import type { UnifiedAsset } from "@/protocols/types/base";
import type { WalletStore } from "@/store/slices/types";

const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/runtime/background-api-protocol", () => ({ listAssets: list }));

const ACCOUNTS = deriveWalletAccounts({
  protocols: { rgb: "unconfigured", spark: "unconfigured", arkade: "unconfigured" },
});

function btcOn(protocol: "SPARK" | "ARKADE"): UnifiedAsset {
  return {
    id: "BTC",
    ticker: "BTC",
    name: "Bitcoin",
    protocol,
    layer: protocol === "SPARK" ? "BTC_SPARK" : "BTC_ARKADE",
    precision: 8,
    balance: { total: 1, available: 1, pending: 0, locked: 0 },
    capabilities: {},
  } as UnifiedAsset;
}

beforeEach(() => {
  resetAssetsCacheLatch();
  list.mockReset();
});

it("loads an account that connected while an earlier load was still running", async () => {
  const state = {
    accounts: { ...ACCOUNTS, SPARK: { ...ACCOUNTS.SPARK, connected: true } },
  } as WalletStore;
  const set = (patch: unknown) =>
    Object.assign(state, typeof patch === "function" ? patch(state) : patch);
  Object.assign(
    state,
    createAssetsSlice(
      set as Parameters<typeof createAssetsSlice>[0],
      () => state,
      {} as Parameters<typeof createAssetsSlice>[2],
    ),
  );

  let releaseSpark!: (assets: UnifiedAsset[]) => void;
  list.mockImplementation((protocol: "SPARK" | "ARKADE") => Promise.resolve([btcOn(protocol)]));
  list.mockImplementationOnce(
    () =>
      new Promise<UnifiedAsset[]>((resolve) => {
        releaseSpark = resolve;
      }),
  );

  const first = state.loadAssets();
  state.accounts = { ...state.accounts, ARKADE: { ...state.accounts.ARKADE, connected: true } };
  const second = state.loadAssets();
  releaseSpark([btcOn("SPARK")]);
  await Promise.all([first, second]);

  expect(list).toHaveBeenCalledWith("ARKADE");
  expect(state.assetInventoryLoadedProtocols).toEqual(expect.arrayContaining(["SPARK", "ARKADE"]));
  expect(state.assetInventory.map((asset) => asset.accountId).sort()).toEqual(["ARKADE", "SPARK"]);
});
