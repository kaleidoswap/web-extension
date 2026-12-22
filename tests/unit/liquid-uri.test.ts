/**
 * A Liquid payment URI resolves to one asset, one unit and one chain, or not
 * at all. The cases here are the ones where guessing used to be possible:
 * the policy asset named before the inventory had loaded, an asset the
 * wallet does not hold, a scheme that contradicts its address, and amounts
 * that only a float parser would accept.
 */
import { describe, expect, it } from "vitest";

import { decodeLiquidUri } from "@/lib/transfers/bip21";
import { resolveLiquidUriPayment } from "@/lib/transfers/liquid-uri";
import { buildWithdrawExecutionPlan } from "@/lib/transfers/withdraw-execution";
import { liquidPolicyAssetId } from "@/lib/wallet/liquid-assets";
import { BTC_ASSET_ID } from "@/types/wallet";

const TESTNET_ADDRESS = "tlq1qqexampleliquidtestnetaddress";
const MAINNET_ADDRESS = "lq1qqexampleliquidmainnetaddress";
const LBTC_TESTNET = liquidPolicyAssetId("testnet");
const USDT = "ce091c998b83c78bb71a632313ba3760f1763d9cfcffae02258ffa9865a37bd2";

const inventory = [
  { asset_id: BTC_ASSET_ID, precision: 0 },
  { asset_id: USDT, precision: 8, protocol: "LIQUID", layer: "LIQUID" },
];

function uri(text: string) {
  const decoded = decodeLiquidUri(text);
  if (!decoded) throw new Error(`not a Liquid URI: ${text}`);
  return decoded;
}

describe("resolveLiquidUriPayment", () => {
  it("resolves the policy asset to L-BTC before the inventory has loaded", () => {
    const resolved = resolveLiquidUriPayment({
      uri: uri(`liquidtestnet:${TESTNET_ADDRESS}?amount=2&assetid=${LBTC_TESTNET}`),
      liquidNetwork: "testnet",
      assets: [{ asset_id: BTC_ASSET_ID, precision: 0 }],
    });
    // 2 L-BTC is 200,000,000 sats — never "2" at an unknown precision.
    expect(resolved).toEqual({ ok: true, assetId: BTC_ASSET_ID, amountDisplay: "200000000" });
  });

  it("recognises the policy asset in upper case and with no assetid at all", () => {
    expect(
      resolveLiquidUriPayment({
        uri: uri(`liquidtestnet:${TESTNET_ADDRESS}?assetid=${LBTC_TESTNET.toUpperCase()}`),
        liquidNetwork: "testnet",
        assets: [],
      }),
    ).toEqual({ ok: true, assetId: BTC_ASSET_ID });
    expect(
      resolveLiquidUriPayment({
        uri: uri(`liquidtestnet:${TESTNET_ADDRESS}?amount=0.5`),
        liquidNetwork: "testnet",
        assets: [],
      }),
    ).toEqual({ ok: true, assetId: BTC_ASSET_ID, amountDisplay: "50000000" });
  });

  it("refuses the L-BTC of another Liquid chain", () => {
    const resolved = resolveLiquidUriPayment({
      uri: uri(`liquidtestnet:${TESTNET_ADDRESS}?assetid=${liquidPolicyAssetId("mainnet")}`),
      liquidNetwork: "testnet",
      assets: [],
    });
    expect(resolved).toMatchObject({ ok: false, error: expect.stringMatching(/another Liquid/) });
  });

  it("sends a held asset in its own unit, keeping the amount text", () => {
    const resolved = resolveLiquidUriPayment({
      uri: uri(`liquidtestnet:${TESTNET_ADDRESS}?amount=2.50&assetid=${USDT}`),
      liquidNetwork: "testnet",
      assets: inventory,
    });
    expect(resolved).toEqual({ ok: true, assetId: USDT, amountDisplay: "2.50" });
  });

  it("fails closed on an asset the wallet does not know the precision of", () => {
    const resolved = resolveLiquidUriPayment({
      uri: uri(`liquidtestnet:${TESTNET_ADDRESS}?amount=2&assetid=${USDT}`),
      liquidNetwork: "testnet",
      assets: [{ asset_id: BTC_ASSET_ID, precision: 0 }],
    });
    expect(resolved).toMatchObject({
      ok: false,
      error: expect.stringMatching(/not in your wallet/),
    });
  });

  it("refuses an amount with more decimals than the asset has", () => {
    expect(
      resolveLiquidUriPayment({
        uri: uri(`liquidtestnet:${TESTNET_ADDRESS}?amount=0.00000001`),
        liquidNetwork: "testnet",
        assets: [],
      }),
    ).toEqual({ ok: true, assetId: BTC_ASSET_ID, amountDisplay: "1" });
    const twoDecimals = [{ asset_id: USDT, precision: 2, protocol: "LIQUID", layer: "LIQUID" }];
    expect(
      resolveLiquidUriPayment({
        uri: uri(`liquidtestnet:${TESTNET_ADDRESS}?amount=1.234&assetid=${USDT}`),
        liquidNetwork: "testnet",
        assets: twoDecimals,
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/more decimals/) });
  });

  it("refuses a scheme that contradicts its address", () => {
    expect(
      resolveLiquidUriPayment({
        uri: uri(`liquidnetwork:${TESTNET_ADDRESS}`),
        liquidNetwork: "testnet",
        assets: [],
      }),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/liquidnetwork: URI carries a test/),
    });
    expect(
      resolveLiquidUriPayment({
        uri: uri(`liquidtestnet:${MAINNET_ADDRESS}`),
        liquidNetwork: "mainnet",
        assets: [],
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/carries a mainnet/) });
  });

  it("refuses an address on another chain than the Liquid account, testnet versus regtest included", () => {
    expect(
      resolveLiquidUriPayment({
        uri: uri(`liquidtestnet:ert1qqexampleliquidregtest`),
        liquidNetwork: "testnet",
        assets: [],
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/regtest/) });
    expect(
      resolveLiquidUriPayment({
        uri: uri(`liquidnetwork:${MAINNET_ADDRESS}`),
        liquidNetwork: "testnet",
        assets: [],
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/mainnet/) });
  });

  it("still resolves the asset while Liquid is not connected, leaving the chain check to connect", () => {
    expect(
      resolveLiquidUriPayment({
        uri: uri(`liquidtestnet:${TESTNET_ADDRESS}?amount=1`),
        liquidNetwork: undefined,
        assets: [],
      }),
    ).toEqual({ ok: true, assetId: BTC_ASSET_ID, amountDisplay: "100000000" });
  });
});

describe("buildWithdrawExecutionPlan amounts", () => {
  const base = {
    addressType: "liquid" as const,
    destination: TESTNET_ADDRESS,
    selectedAssetId: BTC_ASSET_ID,
    feeRate: 1,
    witnessAmountSat: 0,
    donation: false,
  };

  it("signs only a whole number of base units", () => {
    expect(() =>
      buildWithdrawExecutionPlan({ ...base, enteredBtcAmountSats: 1.5, enteredAssetAmountRaw: 0 }),
    ).toThrow(/whole number/);
    expect(() =>
      buildWithdrawExecutionPlan({ ...base, enteredBtcAmountSats: 0, enteredAssetAmountRaw: 2.5 }),
    ).toThrow(/whole number/);
    expect(
      buildWithdrawExecutionPlan({ ...base, enteredBtcAmountSats: 1500, enteredAssetAmountRaw: 0 }),
    ).toMatchObject({ kind: "liquid-transfer", amount: 1500 });
  });
});
