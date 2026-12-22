import { describe, expect, it } from "vitest";

import { ANY_RGB_ASSET_ID, buildDepositPickerAssets } from "@/components/deposit/picker-assets";
import { mapUnifiedToAssetView } from "@/lib/assets/utils";
import { RGB_GENERIC_LOGO, USDT_RGB_CONTRACT_IDS } from "@/lib/assets/known-assets";
import type { ConnectionMap } from "@/lib/wallet/accounts";
import type { UnifiedAsset } from "@/protocols/types/base";

const USDT_ID = "rgb:usdt-contract";

function unified(
  protocol: UnifiedAsset["protocol"],
  layer: UnifiedAsset["layer"],
  id: string,
  ticker: string,
  spendable = 100,
): UnifiedAsset {
  return {
    id,
    name: ticker,
    ticker,
    precision: 6,
    protocol,
    layer,
    balance: {
      total: spendable,
      available: spendable,
      pending: 0,
      spendable,
      totalDisplay: String(spendable),
      availableDisplay: String(spendable),
    } as UnifiedAsset["balance"],
    capabilities: {
      canSend: true,
      canReceive: true,
      canSwap: false,
      supportsLightning: protocol === "RGB_LN",
      supportsOnchain: true,
    },
  };
}

// Same mapping the assets slice applies to adapter output.
const rgbLn = (spendable?: number) =>
  mapUnifiedToAssetView(unified("RGB_LN", "RGB_LN", USDT_ID, "USDT", spendable));
const rgbL1 = (spendable?: number) =>
  mapUnifiedToAssetView(unified("RGB_L1", "RGB_L1", USDT_ID, "USDT", spendable));
const btcL1 = () => mapUnifiedToAssetView(unified("RGB_L1", "BTC_L1", "BTC", "BTC"));

const connected = (
  overrides: Partial<ConnectionMap>,
): Pick<ConnectionMap, "RGB" | "RGB_L1" | "SPARK" | "ARKADE" | "LIQUID"> => ({
  RGB: false,
  RGB_L1: false,
  SPARK: false,
  ARKADE: false,
  LIQUID: false,
  ...overrides,
});

describe("buildDepositPickerAssets", () => {
  it("offers RGB assets held on an RLN node", () => {
    const assets = buildDepositPickerAssets([rgbLn()], connected({ RGB: true }));
    expect(assets.filter((a) => a.asset_id !== ANY_RGB_ASSET_ID)).toMatchObject([
      {
        asset_id: USDT_ID,
        ticker: "USDT",
        name: "USDT",
        icon: RGB_GENERIC_LOGO,
        precision: 6,
        accountId: "RGB",
        artworkAccount: "RGB",
        balance: 100,
      },
    ]);
  });

  it("offers RGB assets held on-chain with no RLN node (RGB_L1 only)", () => {
    const inventory = [rgbL1(), btcL1()];
    expect(inventory[0].accountId).toBe("RGB_L1");

    const assets = buildDepositPickerAssets(inventory, connected({ RGB_L1: true }));
    expect(assets.filter((a) => a.asset_id !== ANY_RGB_ASSET_ID)).toMatchObject([
      {
        asset_id: USDT_ID,
        ticker: "USDT",
        name: "USDT",
        icon: RGB_GENERIC_LOGO,
        precision: 6,
        accountId: "RGB",
        artworkAccount: "RGB_L1",
        balance: 100,
      },
    ]);
  });

  it("lists an asset reported by both RGB backings once, keeping the RLN row", () => {
    const assets = buildDepositPickerAssets(
      [rgbL1(40), rgbLn(70)],
      connected({ RGB: true, RGB_L1: true }),
    );
    expect(assets.filter((a) => a.asset_id !== ANY_RGB_ASSET_ID)).toHaveLength(1);
    expect(assets.find((a) => a.asset_id === USDT_ID)).toMatchObject({
      asset_id: USDT_ID,
      accountId: "RGB",
      balance: 70,
    });
  });

  it("hides RGB assets when neither RGB backing is connected", () => {
    expect(buildDepositPickerAssets([rgbLn(), rgbL1()], connected({ SPARK: true }))).toEqual([]);
  });
});

it("offers any RGB asset before the wallet owns its first contract, only when L1 is connected", () => {
  expect(buildDepositPickerAssets([], connected({ RGB_L1: true }))).toEqual([
    expect.objectContaining({ asset_id: ANY_RGB_ASSET_ID, name: "New RGB asset" }),
  ]);
  expect(buildDepositPickerAssets([], connected({ RGB: true }))).toEqual([]);
});

it("gives known RGB stablecoins canonical labels and artwork on the correct network", () => {
  const assetId = USDT_RGB_CONTRACT_IDS.mainnet;
  const known = mapUnifiedToAssetView(
    unified("RGB_L1", "RGB_L1", assetId, "issuer ticker"),
    "mainnet",
  );
  const spoof = mapUnifiedToAssetView(
    {
      ...unified("RGB_L1", "RGB_L1", USDT_ID, "USDT"),
      icon: "https://assets.example.test/usdt.png",
    },
    "mainnet",
  );
  const rows = buildDepositPickerAssets([known, spoof], connected({ RGB_L1: true }));
  expect(rows.find((row) => row.asset_id === assetId)).toMatchObject({
    ticker: "USDT",
    name: "Tether USD",
    icon: "/icons/crypto/usdt.png",
    knownStablecoin: true,
  });
  const unverified = rows.find((row) => row.asset_id === USDT_ID);
  expect(unverified?.icon).toBe(RGB_GENERIC_LOGO);
  expect(unverified?.knownStablecoin).toBeUndefined();
});
