/**
 * Max on an L-BTC send to a confidential Liquid address is an explicit drain:
 * the whole balance is the amount, the fee comes out of it, and the result
 * says what the recipient received. Everything else keeps the fee reserve.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { handleRouteMessage } from "@/background/routes";
import type { MiddlewareDeps } from "@/background/middleware";
import { mapLiquidHistoryActivityItem } from "@/components/activity/use-activity-data";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import {
  buildWithdrawExecutionPlan,
  executeWithdrawPlan,
  validateWithdrawReview,
} from "@/lib/transfers/withdraw-execution";
import { isLiquidConfidentialAddress } from "@/lib/wallet/networks";
import type { UnifiedTransaction } from "@/protocols/types/base";
import { BTC_ASSET_ID } from "@/types/wallet";

const CONFIDENTIAL = "tlq1qqexampleliquidtestnetconfidential";
const EXPLICIT = "tex1qqexampleliquidtestnetexplicit";
const MAINNET_BASE58 =
  "VJLJhGf8kRQE7Did6zYA2JuBjkDG1d5v1D5cJwVMcujGE1YGJckXijtmTiLrLNEYUyGj24SZupiAXRVP";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isLiquidConfidentialAddress", () => {
  it("tells confidential recipients from explicit ones, bech32 and base58 alike", () => {
    expect(isLiquidConfidentialAddress(CONFIDENTIAL)).toBe(true);
    expect(isLiquidConfidentialAddress(`liquidtestnet:${CONFIDENTIAL}?amount=1`)).toBe(true);
    expect(isLiquidConfidentialAddress(MAINNET_BASE58)).toBe(true);
    expect(isLiquidConfidentialAddress(EXPLICIT)).toBe(false);
    expect(isLiquidConfidentialAddress("ert1qqregtestexplicit")).toBe(false);
    expect(isLiquidConfidentialAddress("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq")).toBe(false);
  });
});

describe("the execution plan", () => {
  const base = {
    addressType: "liquid" as const,
    destination: CONFIDENTIAL,
    feeRate: 1,
    witnessAmountSat: 0,
    donation: false,
    enteredAssetAmountRaw: 0,
  };

  it("drains only an L-BTC send the user chose Max for", () => {
    expect(
      buildWithdrawExecutionPlan({
        ...base,
        selectedAssetId: BTC_ASSET_ID,
        enteredBtcAmountSats: 10_000,
        liquidSendMax: true,
      }),
    ).toMatchObject({ kind: "liquid-transfer", amount: 10_000, sendMax: true });
    expect(
      buildWithdrawExecutionPlan({
        ...base,
        selectedAssetId: BTC_ASSET_ID,
        enteredBtcAmountSats: 10_000,
      }),
    ).not.toHaveProperty("sendMax");
    // An asset send never drains: its fee is L-BTC, paid on top.
    expect(
      buildWithdrawExecutionPlan({
        ...base,
        selectedAssetId: "ce09".padEnd(64, "0"),
        enteredBtcAmountSats: 0,
        enteredAssetAmountRaw: 250,
        liquidSendMax: true,
      }),
    ).not.toHaveProperty("sendMax");
  });
});

describe("the review", () => {
  const base = {
    validationError: null,
    addressType: "liquid" as const,
    selectedAssetId: BTC_ASSET_ID,
    assetBalance: 10_000,
    route: { account: "LIQUID" as const },
    decodedLnInvoice: null,
    maxRgbLightningCapacityMsat: 0,
    liquidFee: { spendableLbtcSat: 10_000, feeSat: 200 },
    formatAvailableBalance: (rawAmount: number) => `${rawAmount} sats`,
    t: (key: string) => key,
  };

  it("lets a drain send the whole balance, since the fee comes out of it", () => {
    expect(
      validateWithdrawReview({ ...base, enteredAssetAmountRaw: 10_000, liquidSendMax: true }),
    ).toBeNull();
    // Without Max the same amount cannot pay the fee on top.
    expect(validateWithdrawReview({ ...base, enteredAssetAmountRaw: 10_000 })).toMatchObject({
      title: "Insufficient funds",
    });
    // And a drain still cannot exceed the balance.
    expect(
      validateWithdrawReview({ ...base, enteredAssetAmountRaw: 10_001, liquidSendMax: true }),
    ).toMatchObject({ title: "Insufficient funds" });
  });
});

describe("executing a drain", () => {
  it("asks the background for an explicit drain and reports what the recipient got", async () => {
    const send = vi
      .spyOn(backgroundApi, "sendOnchainBtc")
      .mockResolvedValue({ txid: "ab".repeat(32), fee: 40, amount: 9_960 });
    const result = await executeWithdrawPlan({
      kind: "liquid-transfer",
      assetId: BTC_ASSET_ID,
      address: CONFIDENTIAL,
      amount: 10_000,
      sendMax: true,
    });
    expect(send).toHaveBeenCalledWith(CONFIDENTIAL, 10_000, undefined, "LIQUID", { sendMax: true });
    expect(result).toMatchObject({
      successDescription: expect.stringMatching(/9,960 sats reached the recipient/),
    });
  });
});

describe("the SEND_BTC route", () => {
  function makeLiquid(lbtcTotal: number) {
    const sendBtcOnchain = vi.fn(async () => ({ txid: "cd".repeat(32), fee: 40, amount: 9_960 }));
    const adapter = {
      protocolName: "LIQUID",
      isConnected: () => true,
      listTransfers: vi.fn(async () => []),
      refreshBalances: vi.fn(async () => undefined),
      listAssets: vi.fn(async () => [
        { id: "lbtc", protocol: "LIQUID", layer: "BTC_LIQUID", balance: { total: lbtcTotal } },
      ]),
      sendBtcOnchain,
    };
    const protocolManager = {
      getAdapter: () => adapter,
      getActiveAdapter: () => adapter,
      getActiveProtocol: () => "LIQUID",
      getSupportedProtocols: () => ["LIQUID"],
    } as unknown as MiddlewareDeps["protocolManager"];
    const deps: MiddlewareDeps = { protocolManager, ensureAdapterConnected: vi.fn(async () => {}) };
    const send = (data: Record<string, unknown>) =>
      handleRouteMessage({
        action: "SEND_BTC",
        data: { protocol: "LIQUID", ...data },
        deps,
      });
    return { adapter, sendBtcOnchain, send };
  }

  it("refuses a drain whose reviewed amount is no longer the whole balance", async () => {
    // A deposit confirmed while the confirmation screen sat open: the drain
    // would sweep more than the user approved.
    const { sendBtcOnchain, send } = makeLiquid(60_000);
    await expect(
      send({ address: CONFIDENTIAL, amountSat: 10_000, sendMax: true }),
    ).rejects.toThrow(/balance changed since you reviewed/);
    expect(sendBtcOnchain).not.toHaveBeenCalled();
  });

  it("refuses a drain to an explicit address, and one whose balance cannot be read", async () => {
    const explicit = makeLiquid(10_000);
    await expect(
      explicit.send({ address: EXPLICIT, amountSat: 10_000, sendMax: true }),
    ).rejects.toThrow(/confidential Liquid address/);
    expect(explicit.sendBtcOnchain).not.toHaveBeenCalled();
    const unreadable = makeLiquid(10_000);
    unreadable.adapter.listAssets.mockRejectedValueOnce(new Error("esplora 503"));
    await expect(
      unreadable.send({ address: CONFIDENTIAL, amountSat: 10_000, sendMax: true }),
    ).rejects.toThrow(/Could not read the L-BTC balance/);
    expect(unreadable.sendBtcOnchain).not.toHaveBeenCalled();
  });

  it("passes the drain through to the Liquid adapter, and nothing else", async () => {
    const { adapter, sendBtcOnchain, send } = makeLiquid(10_000);
    await send({ address: CONFIDENTIAL, amountSat: 10_000, sendMax: true });
    expect(sendBtcOnchain).toHaveBeenCalledWith({
      address: CONFIDENTIAL,
      amount: 10_000,
      feeRate: undefined,
      sendMax: true,
    });
    // A fixed amount never consults the balance for a drain check.
    adapter.listAssets.mockClear();
    await send({ address: CONFIDENTIAL, amountSat: 5_000 });
    expect(sendBtcOnchain).toHaveBeenLastCalledWith({
      address: CONFIDENTIAL,
      amount: 5_000,
      feeRate: undefined,
    });
    expect(adapter.listAssets).not.toHaveBeenCalled();
  });
});

describe("Activity", () => {
  it("lists a Liquid self transfer as a labelled outgoing row of its fee", () => {
    const tx = {
      id: "ef".repeat(32),
      type: "self",
      status: "confirmed",
      timestamp: 1_700_000_000_000,
      amount: 40,
      amountDisplay: "",
      asset: {
        id: "6f0279e9ed041c3d710a9f57d0c02928416460c4b722ae3457a11eec381c526d",
        ticker: "L-BTC",
        precision: 8,
      },
    } as unknown as UnifiedTransaction;
    expect(mapLiquidHistoryActivityItem(tx)).toMatchObject({
      type: "send",
      label: "Self-transfer",
      rawSats: 40,
      layer: "Liquid",
    });
  });
});
