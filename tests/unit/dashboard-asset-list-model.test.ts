import { expect, it, vi } from "vitest";
import {
  buildDashboardAssetItems,
  calculateTokenValueSats,
} from "@/components/dashboard/asset-list-model";
import { mapAssetViewToWalletAsset } from "@/lib/assets/utils";
import { LIQUID_TESTNET_USDT_ASSET_ID, USDT_RGB_CONTRACT_IDS } from "@/lib/assets/known-assets";
import { USDB_TOKEN_ADDRESS } from "@/protocols/types/flashnet";
import type { UnifiedAssetView } from "@/types/wallet";

const RGB_USDT = USDT_RGB_CONTRACT_IDS.mainnet;
const LIQUID_USDT = "ce091c998b83c78bb71a632313ba3760f1763d9cfcffae02258ffa9865a37bd2";

function asset(accountId: "RGB_L1" | "LIQUID", amount: number, precision = 2): UnifiedAssetView {
  return {
    key: accountId,
    accountNetwork: "mainnet",
    asset_id: accountId === "RGB_L1" ? RGB_USDT : LIQUID_USDT,
    ticker: "USDT",
    name: "Tether",
    accountId,
    protocol: accountId === "RGB_L1" ? "RGB_L1" : "LIQUID",
    layer: accountId === "RGB_L1" ? "RGB_L1" : "LIQUID_ASSET",
    assetFamily: accountId === "RGB_L1" ? "RGB" : "LIQUID",
    precision,
    isNativeBtc: false,
    balance: {
      total: amount,
      available: amount,
      pending: 0,
      locked: 0,
      settled: amount,
      future: amount,
      spendable: amount,
      offchain_outbound: 0,
      offchain_inbound: 0,
    },
    capabilities: {
      canSend: true,
      canReceive: true,
      canSwap: false,
      supportsLightning: false,
      supportsOnchain: true,
    },
  };
}
function args(): Parameters<typeof buildDashboardAssetItems>[0] {
  return {
    networkFilter: "all",
    protocolFilter: "all",
    btcTotal: 100,
    btcOnchain: 100,
    btcLightning: 0,
    btcSpark: 0,
    btcArkade: 0,
    btcLiquid: 0,
    isRgbOnchainPending: false,
    isExternalLightningPending: false,
    isSparkBtcPending: false,
    isArkadeBtcPending: false,
    isLiquidBtcPending: false,
    isBtcLoading: false,
    hasFreshExternalLightningBalance: false,
    isAssetsLoading: false,
    balanceVisible: true,
    rgbAssets: [mapAssetViewToWalletAsset(asset("RGB_L1", 100))],
    accountNativeAssets: [],
    liquidAssets: [asset("LIQUID", 250)],
    hiddenAssetIdSet: new Set(),
    rlnAssetStatusById: new Map(),
    rgbAccountId: "RGB_L1",
    rgbNetwork: "mainnet",
    formatBtcAmountOnly: String,
    formatDisplayAssetAmount: (raw, precision) => (raw / 10 ** precision).toFixed(precision),
    setSelectedAsset: vi.fn(),
    setCurrentView: vi.fn(),
  };
}
it("combines backing balances and opens the dominant backing", () => {
  const input = args();
  const rows = buildDashboardAssetItems(input);
  const token = rows.find((row) => row.ticker === "USDT")!;
  expect(token.displayBalance).toBe("3.50");
  expect(token.networks).toEqual(["RGB-L1", "Liquid"]);
  token.onClick?.();
  expect(input.setSelectedAsset).toHaveBeenCalledWith(
    expect.objectContaining({ asset_id: LIQUID_USDT }),
  );
});
it("excludes hidden backings before combining balances", () => {
  const rows = buildDashboardAssetItems({ ...args(), hiddenAssetIdSet: new Set([LIQUID_USDT]) });
  expect(rows.find((row) => row.ticker === "USDT")?.displayBalance).toBe("1.00");
});
it("shows a loading state instead of a numeric balance for a pending selected rail", () => {
  const rows = buildDashboardAssetItems({
    ...args(),
    networkFilter: "spark",
    isSparkBtcPending: true,
  });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    ticker: "BTC",
    displayBalance: "Loading...",
    balanceVisible: false,
  });
});
it("values legitimate mainnet assets by id even when their metadata ticker varies", () => {
  const rgb = { ...asset("RGB_L1", 100), ticker: "USDt0" };
  const liquid = { ...asset("LIQUID", 200), ticker: "Tether" };
  const usdb: UnifiedAssetView = {
    ...asset("LIQUID", 300),
    key: "spark-usdb",
    protocol: "SPARK",
    accountId: "SPARK",
    assetFamily: "SPARK",
    layer: "SPARK_SPARK",
    asset_id: USDB_TOKEN_ADDRESS.mainnet,
    ticker: "USD Bitcoin",
  };
  const mainnet = () => "mainnet" as const;
  expect(calculateTokenValueSats([rgb, liquid, usdb], "RGB_L1", 100_000, mainnet)).toBe(6000);
  expect(calculateTokenValueSats([rgb, liquid], "RGB", 100_000, mainnet)).toBe(2000);
  expect(
    calculateTokenValueSats([{ ...liquid, isNativeBtc: true }], "RGB_L1", 100_000, mainnet),
  ).toBe(0);
});

it("rejects issuer-chosen dollar tickers, network mismatches and testnet tokens", () => {
  const liquid = asset("LIQUID", 200);
  const fakeStablecoins = ["USDT", "USDB", "USDC", "DAI", "BUSD", "USD"].map((ticker) => ({
    ...liquid,
    asset_id: "ff".repeat(32),
    ticker,
  }));
  const wrongNetwork = { ...liquid, accountNetwork: "testnet" };
  const testnet = { ...liquid, asset_id: LIQUID_TESTNET_USDT_ASSET_ID };
  const mainnet = () => "mainnet" as const;
  expect(
    calculateTokenValueSats(
      [...fakeStablecoins, wrongNetwork, testnet],
      "RGB_L1",
      100_000,
      mainnet,
    ),
  ).toBe(0);
  expect(calculateTokenValueSats([wrongNetwork], "RGB_L1", 100_000, () => "testnet")).toBe(0);
});

it("does not combine test-network and mainnet backings", () => {
  const testnet = {
    ...asset("LIQUID", 899),
    asset_id: LIQUID_TESTNET_USDT_ASSET_ID,
    accountNetwork: "testnet",
  };
  const rows = buildDashboardAssetItems({ ...args(), liquidAssets: [testnet] });
  expect(rows.find((row) => row.id === RGB_USDT)?.displayBalance).toBe("1.00");
  expect(rows.find((row) => row.id === "liquid-" + testnet.asset_id)?.displayBalance).toBe("8.99");
});

it("opens an issuer's USDB look-alike as a regular Spark asset", () => {
  const input = args();
  const spoof: UnifiedAssetView = {
    ...asset("LIQUID", 300),
    key: "spark-lookalike",
    protocol: "SPARK",
    accountId: "SPARK",
    assetFamily: "SPARK",
    layer: "SPARK_SPARK",
    asset_id: "unknown-spark-token",
    ticker: "USDB",
  };
  const [row] = buildDashboardAssetItems({ ...input, accountNativeAssets: [spoof] }).filter(
    (row) => row.id === "spark-unknown-spark-token",
  );
  row.onClick?.();
  expect(input.setCurrentView).toHaveBeenCalledWith("asset-detail");
  expect(input.setSelectedAsset).toHaveBeenCalledWith(
    expect.objectContaining({ asset_id: spoof.asset_id }),
  );
});

it("merges Liquid USDt into the RGB USDT card despite the ticker casing", () => {
  const liquid = { ...asset("LIQUID", 250), ticker: "USDt" };
  const rows = buildDashboardAssetItems({ ...args(), liquidAssets: [liquid] });
  const tokens = rows.filter((row) => row.ticker.toUpperCase() === "USDT");
  expect(tokens).toHaveLength(1);
  expect(tokens[0].displayBalance).toBe("3.50");
  expect(tokens[0].networks).toEqual(["RGB-L1", "Liquid"]);
});
it("keeps an unknown asset calling itself USDT on its own card", () => {
  const spoof = { ...asset("LIQUID", 900), asset_id: "ab".repeat(32), ticker: "usdt" };
  const rows = buildDashboardAssetItems({ ...args(), liquidAssets: [spoof] });
  const rgbCard = rows.find((row) => row.networks?.includes("RGB-L1"));
  expect(rgbCard?.displayBalance).toBe("1.00");
  expect(rgbCard?.networks).toEqual(["RGB-L1"]);
  expect(rows.find((row) => row.id === `liquid-${spoof.asset_id}`)?.displayBalance).toBe("9.00");
});
it("does not merge Liquid USDt into an unknown RGB asset calling itself USDT", () => {
  const spoofRgb = { ...asset("RGB_L1", 100), asset_id: "rgb:spoofed-usdt" };
  const rows = buildDashboardAssetItems({
    ...args(),
    rgbAssets: [mapAssetViewToWalletAsset(spoofRgb)],
    liquidAssets: [asset("LIQUID", 250)],
  });
  expect(rows.filter((row) => row.ticker.toUpperCase() === "USDT")).toHaveLength(2);
});

it("marks the BTC card as pending when unconfirmed BTC is present", () => {
  const pendingRows = buildDashboardAssetItems({ ...args(), hasPendingBtc: true });
  const settledRows = buildDashboardAssetItems({ ...args(), hasPendingBtc: false });
  expect(pendingRows.find((row) => row.id === "btc")?.status).toBe("pending");
  expect(settledRows.find((row) => row.id === "btc")?.status).toBeUndefined();
});
