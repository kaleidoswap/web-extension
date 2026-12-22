import { describe, expect, it } from "vitest";
import {
  findUsdtCounterparts,
  rescaleAmount,
  usdtBackingBalance,
  usdtBackingSpendable,
} from "@/lib/assets/usdt-backings";
import type { UnifiedAssetView } from "@/types/wallet";
import { USDT_RGB_CONTRACT_IDS } from "@/lib/assets/known-assets";

const RGB_USDT = USDT_RGB_CONTRACT_IDS.mainnet;
const LIQUID_USDT = "ce091c998b83c78bb71a632313ba3760f1763d9cfcffae02258ffa9865a37bd2";

function view(
  accountId: "RGB" | "RGB_L1" | "LIQUID",
  assetId: string,
  balance: Partial<UnifiedAssetView["balance"]> = {},
): UnifiedAssetView {
  return {
    accountNetwork: "mainnet",
    key: `${accountId}-${assetId}`,
    asset_id: assetId,
    ticker: accountId === "LIQUID" ? "USDt" : "USDT",
    name: "Tether",
    accountId,
    protocol: accountId === "LIQUID" ? "LIQUID" : "RGB_LN",
    layer: accountId === "LIQUID" ? "LIQUID_ASSET" : "RGB_L1",
    assetFamily: accountId === "LIQUID" ? "LIQUID" : "RGB",
    precision: accountId === "LIQUID" ? 8 : 6,
    isNativeBtc: false,
    balance: {
      total: 0,
      available: 0,
      pending: 0,
      locked: 0,
      settled: 0,
      future: 0,
      spendable: 0,
      offchain_outbound: 0,
      offchain_inbound: 0,
      ...balance,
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

const options = {
  rgbAccountId: "RGB_L1" as const,
  liquidConnected: true,
  hiddenAssetIds: new Set<string>(),
};

describe("findUsdtCounterparts", () => {
  const rgb = view("RGB_L1", RGB_USDT);
  const liquid = view("LIQUID", LIQUID_USDT);
  const fakeLiquid = view("LIQUID", "f".repeat(64));
  const inventory = [rgb, liquid, fakeLiquid];

  it("lists the Liquid backing for RGB USDT and the RGB backing for Liquid USDt", () => {
    expect(
      findUsdtCounterparts(
        inventory,
        { assetId: RGB_USDT, accountId: "RGB_L1", network: "mainnet" },
        options,
      ),
    ).toEqual([liquid]);
    expect(
      findUsdtCounterparts(
        inventory,
        { assetId: LIQUID_USDT, accountId: "LIQUID", network: "mainnet" },
        options,
      ),
    ).toEqual([rgb]);
  });

  it("ignores tokens that are not known Tether ids", () => {
    expect(
      findUsdtCounterparts(
        inventory,
        { assetId: fakeLiquid.asset_id, accountId: "LIQUID", network: "mainnet" },
        options,
      ),
    ).toEqual([]);
  });

  it("skips hidden backings, a disconnected Liquid wallet and the inactive RGB account", () => {
    expect(
      findUsdtCounterparts(
        inventory,
        { assetId: RGB_USDT, accountId: "RGB_L1", network: "mainnet" },
        { ...options, hiddenAssetIds: new Set([LIQUID_USDT]) },
      ),
    ).toEqual([]);
    expect(
      findUsdtCounterparts(
        inventory,
        { assetId: RGB_USDT, accountId: "RGB_L1", network: "mainnet" },
        { ...options, liquidConnected: false },
      ),
    ).toEqual([]);
    expect(
      findUsdtCounterparts(
        inventory,
        { assetId: LIQUID_USDT, accountId: "LIQUID", network: "mainnet" },
        { ...options, rgbAccountId: "RGB" },
      ),
    ).toEqual([]);
  });
});

describe("usdtBackingBalance", () => {
  it("adds the RGB on-chain and Lightning parts", () => {
    expect(
      usdtBackingBalance(
        view("RGB", RGB_USDT, {
          future: 3_000_000,
          spendable: 2_000_000,
          offchain_outbound: 500_000,
        }),
      ),
    ).toBe(3_500_000);
  });

  it("uses the confirmed balance for node-less RGB-L1", () => {
    expect(usdtBackingBalance(view("RGB_L1", RGB_USDT, { spendable: 1_000_000 }))).toBe(1_000_000);
  });

  it("uses the spendable Liquid balance", () => {
    expect(usdtBackingBalance(view("LIQUID", LIQUID_USDT, { spendable: 250_000_000 }))).toBe(
      250_000_000,
    );
  });
});

describe("usdtBackingSpendable", () => {
  it("counts no Liquid funds as spendable when only the total is set", () => {
    expect(
      usdtBackingSpendable(
        view("LIQUID", LIQUID_USDT, { spendable: 0, available: 0, total: 500_000_000 }),
      ),
    ).toBe(0);
  });

  it("adds the RGB spendable on-chain and Lightning outbound parts, not pending ones", () => {
    expect(
      usdtBackingSpendable(
        view("RGB", RGB_USDT, {
          future: 3_000_000,
          spendable: 2_000_000,
          offchain_outbound: 500_000,
        }),
      ),
    ).toBe(2_500_000);
  });
});

describe("rescaleAmount", () => {
  it("moves an amount between precisions", () => {
    expect(rescaleAmount(250_000_000, 8, 6)).toBe(2_500_000);
    expect(rescaleAmount(1_500_000, 6, 8)).toBe(150_000_000);
  });
});
