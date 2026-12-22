/**
 * Liquid send failures are judged by where lwk raises them and by what the
 * wallet history shows afterwards — not by the RGB transfer ledger, which
 * Liquid does not have.
 */
import { describe, expect, it } from "vitest";

import {
  assessLiquidSendOutcome,
  classifyLiquidSendError,
  liquidHistoryTxids,
  liquidSentTxid,
} from "@/lib/transfers/liquid-send-outcome";

const USDT = "ce091c998b83c78bb71a632313ba3760f1763d9cfcffae02258ffa9865a37bd2";
const LBTC = "144c654344aa716d6f3abcc1ca90e5641e4e2a7f633bc09fe3baf64585819a49";

const row = (txid: string, type: string, balance: Array<[string, number]>) => ({
  txid,
  type,
  fee: "40",
  height: null,
  timestamp: null,
  balance: balance.map(([asset_id, value]) => ({ asset_id, value: String(value) })),
});

describe("classifyLiquidSendError", () => {
  it("reads lwk's pre-broadcast failures as safe to retry", () => {
    for (const message of [
      "LiquidAccount.transfer: Insufficient funds",
      "LiquidAccount.transfer: cannot send the whole L-BTC balance to an unconfidential address",
      "Expected a blinded address but got a non-blinded one",
      "address is on Liquid mainnet, this wallet is on Liquid testnet",
    ]) {
      expect(classifyLiquidSendError(new Error(message)).retryability, message).toBe("safe");
    }
  });

  it("reads anything at or after broadcast as unsafe", () => {
    expect(
      classifyLiquidSendError(new Error("Liquid asset send did not return a transaction ID")),
    ).toMatchObject({ category: "broadcast-failed", retryability: "unsafe" });
    expect(
      classifyLiquidSendError(new Error("broadcast failed: txn-mempool-conflict")),
    ).toMatchObject({ retryability: "unsafe" });
  });

  it("leaves a sync or connection failure, and anything unrecognised, to the evidence", () => {
    expect(classifyLiquidSendError(new Error("Esplora returned status 502"))).toMatchObject({
      category: "connection",
      retryability: "unknown",
    });
    expect(classifyLiquidSendError(new Error("null pointer passed to rust"))).toMatchObject({
      category: "unknown",
      retryability: "unknown",
    });
  });
});

describe("assessLiquidSendOutcome", () => {
  const before = { txids: liquidHistoryTxids([row("aa", "incoming", [[USDT, 1000]])]) };

  it("finds the send when a new transaction spends the asset", () => {
    const after = [
      row("aa", "incoming", [[USDT, 1000]]),
      row("bb", "outgoing", [
        [USDT, -250],
        [LBTC, -40],
      ]),
    ];
    expect(assessLiquidSendOutcome({ before, after, assetId: USDT })).toMatchObject({
      state: "submitted",
      txid: "bb",
      observedStatus: "outgoing",
    });
  });

  it("does not mistake a receive, or another asset's spend, for the send", () => {
    const after = [
      row("aa", "incoming", [[USDT, 1000]]),
      row("cc", "incoming", [[USDT, 5]]),
      row("dd", "outgoing", [
        ["ffff".padEnd(64, "0"), -1],
        [LBTC, -40],
      ]),
    ];
    expect(assessLiquidSendOutcome({ before, after, assetId: USDT })).toEqual({
      state: "not-submitted",
      requiresCleanup: false,
    });
  });

  it("only takes a row for the send when its amount matches", () => {
    const after = [
      row("fee-only", "outgoing", [[LBTC, -40]]),
      row("other-amount", "outgoing", [
        [USDT, -999],
        [LBTC, -40],
      ]),
      row("match", "outgoing", [
        [USDT, -250],
        [LBTC, -40],
      ]),
    ];
    expect(assessLiquidSendOutcome({ before, after, assetId: USDT, amount: 250 })).toMatchObject({
      state: "submitted",
      txid: "match",
    });
    expect(assessLiquidSendOutcome({ before, after, assetId: USDT, amount: 100 })).toMatchObject({
      state: "not-submitted",
    });
    // L-BTC: the amount plus a fee, never an asset send's fee alone.
    const lbtc = [
      row("asset-fee", "outgoing", [
        [USDT, -6_000],
        [LBTC, -40],
      ]),
      row("send", "outgoing", [[LBTC, -5_040]]),
    ];
    expect(
      assessLiquidSendOutcome({ before, after: lbtc, assetId: undefined, amount: 5_000 }),
    ).toMatchObject({
      state: "submitted",
      txid: "send",
    });
    expect(
      assessLiquidSendOutcome({ before, after: lbtc, assetId: undefined, amount: 50_000 }),
    ).toMatchObject({
      state: "not-submitted",
    });
  });

  it("does not treat a transfer without any L-BTC debit as an L-BTC send", () => {
    const after = [row("asset-only", "outgoing", [[USDT, -6_000]])];
    expect(assessLiquidSendOutcome({ before, after, assetId: undefined })).toMatchObject({
      state: "not-submitted",
    });
  });

  it("takes an L-BTC send that paid a large fee for the send all the same", () => {
    // A blinded Liquid transaction at an urgent fee rate can cost far more
    // than a few hundred sats; the debit is still the amount plus that fee.
    const after = [row("urgent", "outgoing", [[LBTC, -70_000]])];
    expect(
      assessLiquidSendOutcome({ before, after, assetId: undefined, amount: 50_000 }),
    ).toMatchObject({
      state: "submitted",
      txid: "urgent",
    });
  });

  it("reads the transaction id from whatever shape a Liquid send returned", () => {
    expect(liquidSentTxid({ txid: "aa" })).toBe("aa");
    expect(liquidSentTxid({ paymentHash: "bb", fee: 40 })).toBe("bb");
    expect(liquidSentTxid("cc")).toBe("cc");
    expect(liquidSentTxid({ fee: 40 })).toBeNull();
    expect(liquidSentTxid(null)).toBeNull();
    expect(liquidSentTxid("")).toBeNull();
  });

  it("never takes a transaction the wallet broadcast through another flow", () => {
    const after = [row("lockup", "outgoing", [[USDT, -250]])];
    expect(
      assessLiquidSendOutcome({
        before,
        after,
        assetId: USDT,
        amount: 250,
        ownTxids: new Set(["lockup"]),
      }),
    ).toMatchObject({ state: "not-submitted" });
  });

  it("is not evidence at all when the history could not be read", () => {
    expect(assessLiquidSendOutcome({ before, after: null, assetId: USDT })).toMatchObject({
      state: "unknown",
    });
  });

  it("matches asset ids regardless of case", () => {
    const after = [row("ee", "outgoing", [[USDT.toUpperCase(), -1]])];
    expect(assessLiquidSendOutcome({ before, after, assetId: USDT })).toMatchObject({
      state: "submitted",
    });
  });
});
