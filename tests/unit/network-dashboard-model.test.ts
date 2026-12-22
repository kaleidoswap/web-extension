import { describe, expect, it } from "vitest";

import {
  parseIssueAssetInput,
  shortOutpoint,
  summarizeRgbUnspents,
  summarizeVtxos,
} from "@/components/dashboard/network-dashboard-model";
import { normalizeVtxos } from "@/protocols/arkade/vtxos";

const TXID = "a".repeat(64);

describe("summarizeRgbUnspents", () => {
  it("classifies colored, colorable and vanilla UTXOs and sorts colored first", () => {
    const summary = summarizeRgbUnspents([
      {
        utxo: { outpoint: `${TXID}:0`, btc_amount: 50_000, colorable: false },
        rgb_allocations: [],
      },
      { utxo: { outpoint: `${TXID}:1`, btc_amount: 32_500, colorable: true }, rgb_allocations: [] },
      {
        utxo: { outpoint: `${TXID}:2`, btc_amount: 32_500, colorable: true },
        rgb_allocations: [
          { asset_id: "rgb:usdt", assignment: { type: "Fungible", value: "1500" }, settled: true },
        ],
      },
    ]);

    expect(summary.rows.map((r) => r.kind)).toEqual(["colored", "colorable", "vanilla"]);
    expect(summary.counts).toEqual({ colored: 1, colorable: 1, vanilla: 1 });
    expect(summary.sats).toEqual({ colored: 32_500, colorable: 32_500, vanilla: 50_000 });
    expect(summary.rows[0].allocations).toEqual([
      { assetId: "rgb:usdt", amount: 1500, settled: true },
    ]);
  });

  it("ignores allocations without an asset id when classifying", () => {
    const summary = summarizeRgbUnspents([
      {
        utxo: { outpoint: `${TXID}:0`, btc_amount: 1000, colorable: true },
        rgb_allocations: [{ asset_id: null, assignment: {}, settled: false }],
      },
    ]);
    expect(summary.rows[0].kind).toBe("colorable");
  });
});

describe("summarizeVtxos", () => {
  it("drops spent VTXOs, totals the rest and finds the earliest live expiry", () => {
    const summary = summarizeVtxos([
      { txid: "a", vout: 0, value: 1000, state: "settled", batchExpiry: 1_800_000_000 },
      { txid: "b", vout: 0, value: 4000, state: "preconfirmed", batchExpiry: 1_700_000_000_000 },
      { txid: "c", vout: 0, value: 9000, state: "spent" },
      { txid: "d", vout: 0, value: 500, state: "swept", batchExpiry: 1_600_000_000 },
    ]);

    expect(summary.rows.map((r) => r.txid)).toEqual(["b", "a", "d"]);
    expect(summary.totalSats).toBe(5500);
    expect(summary.byState).toEqual({ settled: 1, preconfirmed: 1, swept: 1 });
    expect(summary.nextExpiryMs).toBe(1_700_000_000_000);
  });

  it("reports no expiry when nothing live carries one", () => {
    expect(summarizeVtxos([]).nextExpiryMs).toBeNull();
  });
});

describe("shortOutpoint", () => {
  it("shortens the txid and keeps the vout", () => {
    expect(shortOutpoint(`${"0123456789".repeat(6)}abcd:3`)).toBe("01234567…abcd:3");
  });

  it("leaves short strings untouched", () => {
    expect(shortOutpoint("abc:1")).toBe("abc:1");
  });
});

describe("parseIssueAssetInput", () => {
  const valid = { ticker: "usdk", name: " Kaleido Dollar ", precision: "2", supply: "1,000.5" };

  it("normalises the ticker and converts the supply to base units", () => {
    expect(parseIssueAssetInput(valid)).toEqual({
      ok: true,
      ticker: "USDK",
      name: "Kaleido Dollar",
      precision: 2,
      amount: 100_050,
    });
  });

  it.each([
    [{ ticker: "1ABC" }, "ticker"],
    [{ ticker: "TOOLONGTICKER" }, "ticker"],
    [{ name: "  " }, "name"],
    [{ precision: "19" }, "precision"],
    [{ precision: "-1" }, "precision"],
    [{ supply: "0" }, "supply"],
    [{ supply: "1.234" }, "supply"],
    [{ supply: "abc" }, "supply"],
    [{ supply: "99999999999999999", precision: "0" }, "supply"],
  ] as const)("rejects %o as %s", (override, error) => {
    expect(parseIssueAssetInput({ ...valid, ...override })).toEqual({ ok: false, error });
  });
});

describe("parseIssueAssetInput on Liquid", () => {
  const valid = {
    ticker: "usd-k.1",
    name: "Kaleido Dollar",
    precision: "8",
    supply: "21",
    domain: " KaleidoSwap.com ",
  };

  it("keeps the ticker's case and requires a domain", () => {
    expect(parseIssueAssetInput(valid, "liquid")).toEqual({
      ok: true,
      ticker: "usd-k.1",
      name: "Kaleido Dollar",
      precision: 8,
      amount: 2_100_000_000,
      domain: "kaleidoswap.com",
    });
  });

  it.each([
    [{ ticker: "AB" }, "liquidTicker"],
    [{ ticker: "AB_C" }, "liquidTicker"],
    [{ name: "Tèst" }, "nameAscii"],
    [{ precision: "9" }, "liquidPrecision"],
    [{ domain: "" }, "domain"],
    [{ domain: "localhost" }, "domain"],
    [{ domain: "not a domain" }, "domain"],
  ] as const)("rejects %o as %s", (override, error) => {
    expect(parseIssueAssetInput({ ...valid, ...override }, "liquid")).toEqual({ ok: false, error });
  });
});

describe("normalizeVtxos", () => {
  it("keeps state, batch and expiry when run on its own output", () => {
    const once = normalizeVtxos([
      {
        txid: "aa",
        vout: 1,
        value: 1_000,
        virtualStatus: { state: "preconfirmed", batchTxID: "bb", batchExpiry: 1_900_000_000 },
      },
    ]);
    expect(once[0]).toMatchObject({
      state: "preconfirmed",
      batchTxid: "bb",
      batchExpiry: 1_900_000_000,
    });
    expect(normalizeVtxos(once)).toEqual(once);
  });
});
