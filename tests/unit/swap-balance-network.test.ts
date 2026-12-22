import { beforeEach, expect, it, vi } from "vitest";
import { createAssetsSlice, resetAssetsCacheLatch } from "@/store/slices/assets.slice";
import { deriveWalletAccounts } from "@/lib/wallet/accounts";
import type { UnifiedAsset } from "@/protocols/types/base";
import type { WalletStore } from "@/store/slices/types";
const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/runtime/background-api-protocol", () => ({ listAssets: list }));
const DEFAULT_ACCOUNTS = deriveWalletAccounts({
  protocols: { rgb: "unconfigured", spark: "unconfigured", arkade: "unconfigured" },
});
const btc = {
  id: "BTC",
  ticker: "BTC",
  name: "Bitcoin",
  protocol: "SPARK",
  layer: "BTC_SPARK",
  precision: 8,
  balance: { total: 123, available: 123, pending: 0, locked: 0 },
  capabilities: {},
} as UnifiedAsset;
beforeEach(() => {
  resetAssetsCacheLatch();
  list.mockReset();
});
it("never relabels a balance returned after a network switch as the new network", async () => {
  let state = {
    accounts: {
      ...DEFAULT_ACCOUNTS,
      SPARK: { ...DEFAULT_ACCOUNTS.SPARK, connected: true, network: "mainnet" },
    },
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
  let resolve!: (assets: UnifiedAsset[]) => void;
  list.mockImplementationOnce(
    () =>
      new Promise<UnifiedAsset[]>((done) => {
        resolve = done;
      }),
  );
  const pending = state.loadAssets({ force: true });
  state = {
    ...state,
    accounts: {
      ...state.accounts,
      SPARK: { ...state.accounts.SPARK, network: "regtest", networkChangedAt: 1 },
    },
  };
  resolve([btc]);
  await pending;
  expect(state.assetInventory).toEqual([]);
  list.mockResolvedValue([btc]);
  await state.loadAssets({ force: true });
  expect(state.assetInventory[0]).toMatchObject({
    accountNetwork: "regtest",
    accountNetworkChangedAt: 1,
    balance: { available: 123 },
  });
});
