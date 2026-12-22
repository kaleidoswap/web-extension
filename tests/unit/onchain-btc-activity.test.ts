/**
 * Every BTC movement the balance reflects must appear in Activity: rgb-lib's
 * wallet-internal CreateUtxos / RgbSend transactions included, and Arkade
 * sends as outbound history rather than a change VTXO posing as a receive.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { removeArkadeIntentsCoveredLegs } from "@/components/activity/arkade-intents-activity";
import type { ActivityItem } from "@/components/activity/types";
import {
  mapArkadeHistoryActivityItem,
  mapOnchainMovementActivityItem,
} from "@/components/activity/use-activity-data";
import { countVanillaInputs, estimateCreateUtxosFeeSats } from "@/components/rgb/create-utxos-fee";
import type { ArkadeIntentsSwapView, NodeTransaction } from "@/lib/runtime/background-api-protocol";
import {
  colorableSatsByTxid,
  mapNodeTransactionMovement,
} from "@/lib/transfers/onchain-btc-movement";
import type { UnifiedTransaction } from "@/protocols/types/base";

const root = resolve(__dirname, "../..");

function nodeTx(over: Partial<NodeTransaction> = {}): NodeTransaction {
  return {
    transaction_type: "User",
    txid: "aa".repeat(32),
    received: 0,
    sent: 0,
    confirmation_time: { height: 100, timestamp: 1_760_000_000 },
    ...over,
  };
}

function arkTx(over: Partial<UnifiedTransaction> = {}): UnifiedTransaction {
  return {
    id: "ark1",
    type: "send",
    status: "confirmed",
    timestamp: 1_760_000_000_000,
    amount: 5_000,
    amountDisplay: "",
    asset: { id: "BTC", ticker: "BTC" } as UnifiedTransaction["asset"],
    protocolData: { key: { arkTxid: "ark1", commitmentTxid: "", boardingTxid: "" } },
    ...over,
  };
}

describe("on-chain BTC movements", () => {
  it("maps a plain deposit and withdrawal by net amount", () => {
    expect(mapNodeTransactionMovement(nodeTx({ received: 20_000 }), 0)).toMatchObject({
      direction: "inbound",
      amountSat: 20_000,
      kind: "user",
      status: "confirmed",
      timestamp: 1_760_000_000_000,
      label: undefined,
    });
    expect(
      mapNodeTransactionMovement(nodeTx({ received: 4_000, sent: 15_000, fee: 200 }), 0),
    ).toMatchObject({ direction: "outbound", amountSat: 11_000, feeSat: 200 });
  });

  it("drops a user transaction that moved nothing", () => {
    expect(mapNodeTransactionMovement(nodeTx({ received: 5_000, sent: 5_000 }), 0)).toBeNull();
  });

  it("counts the sats moved into colorable UTXOs, not just the fee", () => {
    const movement = mapNodeTransactionMovement(
      nodeTx({
        transaction_type: "CreateUtxos",
        received: 90_759,
        sent: 91_000,
        fee: 241,
        colorable_sats: 9_000,
      }),
      0,
    );
    expect(movement).toMatchObject({
      kind: "rgb_utxos",
      direction: "outbound",
      amountSat: 9_241,
      feeSat: 241,
      label: "Prepared RGB UTXOs",
    });
  });

  it("still shows a CreateUtxos row when the colorable outputs are unknown", () => {
    const movement = mapNodeTransactionMovement(
      nodeTx({ transaction_type: "CreateUtxos", received: 0, sent: 241, fee: 241 }),
      0,
    );
    expect(movement).toMatchObject({ amountSat: 241, label: "Prepared RGB UTXOs" });
  });

  it("shows an RGB send's BTC cost, falling back to the fee when it nets to zero", () => {
    expect(
      mapNodeTransactionMovement(
        nodeTx({ transaction_type: "RgbSend", received: 2_700, sent: 3_000, fee: 300 }),
        0,
      ),
    ).toMatchObject({
      kind: "rgb_send",
      direction: "outbound",
      amountSat: 300,
      label: "RGB send (BTC)",
    });
    expect(
      mapNodeTransactionMovement(
        nodeTx({ transaction_type: "RgbSend", received: 3_000, sent: 3_000, fee: 180 }),
        0,
      ),
    ).toMatchObject({ amountSat: 180 });
  });

  it("shows the witness sats that came with a received RGB asset as a receive", () => {
    expect(
      mapNodeTransactionMovement(
        nodeTx({
          transaction_type: "RgbSend",
          received: 1_200,
          sent: 0,
          fee: 210,
          confirmation_time: undefined,
        }),
        0,
      ),
    ).toMatchObject({
      kind: "rgb_receive",
      direction: "inbound",
      amountSat: 1_200,
      feeSat: undefined,
      status: "pending",
      label: "RGB receive (BTC)",
    });
  });

  it("gives a txid-less row an id that survives a reload", () => {
    const tx = nodeTx({ txid: undefined, received: 1_000, confirmation_time: undefined });
    const first = mapNodeTransactionMovement(tx, 2);
    const second = mapNodeTransactionMovement({ ...tx }, 2);
    expect(first?.id).toBe(second?.id);
    expect(first?.status).toBe("pending");
    expect(first?.timestamp).toBeUndefined();
  });

  it("sums colorable outputs per creating txid", () => {
    const byTxid = colorableSatsByTxid({
      unspents: [
        { utxo: { outpoint: "tx1:0", btc_amount: 3_000, colorable: true } },
        { utxo: { outpoint: "tx1:1", btc_amount: 3_000, colorable: true } },
        { utxo: { outpoint: "tx1:2", btc_amount: 80_000, colorable: false } },
        { utxo: { outpoint: "tx2:0", btc_amount: 3_000, colorable: true } },
      ],
    });
    expect(byTxid.get("tx1")).toBe(6_000);
    expect(byTxid.get("tx2")).toBe(3_000);
    expect(colorableSatsByTxid(null).size).toBe(0);
  });

  it("carries the label into the Activity item", () => {
    const movement = mapNodeTransactionMovement(
      nodeTx({ transaction_type: "CreateUtxos", sent: 241, fee: 241, colorable_sats: 9_000 }),
      0,
    )!;
    const item = mapOnchainMovementActivityItem(movement);
    expect(item).toMatchObject({
      type: "send",
      source: "onchain",
      layer: "L1",
      rawSats: 9_241,
      fee: 241,
      label: "Prepared RGB UTXOs",
    });
  });
});

describe("Arkade history activity", () => {
  it("does not assume transactions with missing token metadata are BTC", () => {
    for (const asset of [undefined, {}, { ticker: "" }]) {
      expect(
        mapArkadeHistoryActivityItem(arkTx({ asset: asset as UnifiedTransaction["asset"] })),
      ).toBeNull();
    }
  });
  it("maps a send as outbound with its real timestamp", () => {
    expect(mapArkadeHistoryActivityItem(arkTx())).toMatchObject({
      type: "send",
      layer: "Arkade",
      rawSats: 5_000,
      timestamp: 1_760_000_000_000,
      label: undefined,
    });
  });

  it("labels boarding and never invents a timestamp", () => {
    const item = mapArkadeHistoryActivityItem(
      arkTx({
        id: "board1",
        type: "receive",
        status: "pending",
        timestamp: 0,
        protocolData: { key: { arkTxid: "", commitmentTxid: "", boardingTxid: "board1" } },
      }),
    );
    expect(item).toMatchObject({ type: "receive", source: "onchain", label: "Boarding" });
    expect(item?.timestamp).toBeUndefined();
  });

  it("labels an offboard and keeps it pending until its commitment confirms", () => {
    const exit = arkTx({
      id: "c".repeat(64),
      status: "confirmed",
      protocolData: { key: { arkTxid: "", commitmentTxid: "c".repeat(64), boardingTxid: "" } },
    });
    expect(mapArkadeHistoryActivityItem(exit, { ["c".repeat(64)]: false })).toMatchObject({
      type: "send",
      source: "onchain",
      label: "Offboard",
      status: "pending",
    });
    expect(mapArkadeHistoryActivityItem(exit, { ["c".repeat(64)]: true })?.status).toBe(
      "confirmed",
    );
    // An Ark transfer is not an exit, whatever the lookup says.
    expect(
      mapArkadeHistoryActivityItem(arkTx({ id: "ark1" }), { ark1: false })?.label,
    ).toBeUndefined();
  });

  it("ignores non-BTC and non-transfer entries", () => {
    expect(
      mapArkadeHistoryActivityItem(
        arkTx({ asset: { ticker: "USDT" } as UnifiedTransaction["asset"] }),
      ),
    ).toBeNull();
    expect(mapArkadeHistoryActivityItem(arkTx({ type: "swap" }))).toBeNull();
  });

  it("ignores an Arkade asset whose issuer named it BTC", () => {
    expect(
      mapArkadeHistoryActivityItem(
        arkTx({ asset: { id: "ab".repeat(34), ticker: "BTC" } as UnifiedTransaction["asset"] }),
      ),
    ).toBeNull();
  });

  it("drops the history legs an Intents swap row already covers", () => {
    const items = [
      mapArkadeHistoryActivityItem(arkTx({ id: "fund" }))!,
      mapArkadeHistoryActivityItem(arkTx({ id: "other" }))!,
      { ...mapArkadeHistoryActivityItem(arkTx({ id: "fund" }))!, type: "swap" } as ActivityItem,
    ];
    removeArkadeIntentsCoveredLegs(items, [
      { id: "rfq", fundingTxid: "fund" } as ArkadeIntentsSwapView,
    ]);
    expect(items.map((i) => `${i.type}:${i.txid}`)).toEqual(["send:other", "swap:fund"]);
  });
});

describe("colorable UTXO creation", () => {
  it("accounts for fragmented vanilla funds and excludes colored outputs", () => {
    const unspents = Array.from({ length: 10 }, (_, i) => ({
      utxo: { outpoint: `tx:${i}`, btc_amount: 1450, colorable: false },
      rgb_allocations: [],
    }));
    unspents.push({
      utxo: { outpoint: "colored:0", btc_amount: 3000, colorable: true },
      rgb_allocations: [],
    });
    const count = countVanillaInputs([...unspents, unspents[0]]);
    expect(count).toBe(10);
    const fee = estimateCreateUtxosFeeSats(3, 20, count);
    expect(fee).toBe(15150);
    expect(9000 + fee).toBeGreaterThan(14500);
    expect(estimateCreateUtxosFeeSats(3, 1, 253)).toBe(Math.ceil(10.5 + 2 + 57.5 * 253 + 43 * 4));
  });
  it("estimates the fee for one input, the new outputs and change", () => {
    expect(estimateCreateUtxosFeeSats(3, 1, 1)).toBe(240);
    expect(estimateCreateUtxosFeeSats(1, 2.5, 1)).toBe(385);
  });

  it("returns the send flow to review instead of re-sending", () => {
    const withdraw = readFileSync(resolve(root, "src/components/Withdraw.tsx"), "utf8");
    const modal = withdraw.slice(withdraw.indexOf("<CreateRgbUtxosModal"));
    const block = modal.slice(0, modal.indexOf("/>"));
    expect(block).toContain('purpose="send"');
    expect(block).not.toContain("handleConfirmSend");
  });
});
