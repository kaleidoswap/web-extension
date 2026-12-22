/**
 * The background checks for the USDT-RGB → Lightning, L-USDT → Lightning and
 * Lightning → L-USDT maker routes: pair readers on the signet maker's own
 * tables, the lockup bound, the create-response checks, and the amount the
 * user approved against what the maker would lock.
 */

import { describe, expect, it } from "vitest";

import {
  assertApprovedReceive,
  assertAssetLockupWithinBound,
  assertLiquidUsdtCreate,
  assertLiquidUsdtReverseLock,
  expectedAssetLockupUnits,
  isAssetSubmarineFrom,
  L_USDT_ASSETS,
  lbtcAssetIdFor,
  MAKER_PAIR_IDS,
  maxAssetLockupUnits,
  readAssetSubmarinePair,
  readLiquidUsdtReversePair,
  rgbSubmarineLockFromCreate,
  RGB_SUBMARINE_MAX_HTLC_SAT,
} from "@/background/maker-v2-assets";
import { liquidAddressScriptPubkey } from "@/background/liquid-address";
import { USDT_RGB_CONTRACTS } from "@/background/maker-v2";

import { SIGNET_REVERSE_PAIRS, SIGNET_SUBMARINE_PAIRS } from "./fixtures/maker-v2-signet-pairs";

const CONTRACT = USDT_RGB_CONTRACTS.signet!;
const LUSDT = L_USDT_ASSETS.signet!;
const LBTC = lbtcAssetIdFor("signet");

describe("pair readers", () => {
  it("reads the published asset submarine pairs with id, hash and limits", () => {
    const rgb = readAssetSubmarinePair(SIGNET_SUBMARINE_PAIRS, "USDT-RGB")!;
    expect(rgb.pairId).toBe(MAKER_PAIR_IDS.usdtRgbToLightning);
    expect(rgb.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rgb).toMatchObject({ minimal: 10_000_000, feePercent: 0.5, minerFeeSat: 1000 });
    const liquid = readAssetSubmarinePair(SIGNET_SUBMARINE_PAIRS, "L-USDT")!;
    expect(liquid).toMatchObject({
      pairId: MAKER_PAIR_IDS.liquidUsdtToLightning,
      assetId: LUSDT,
      feeAssetId: LBTC,
    });
  });

  it("reads the Lightning → L-USDT pair, summing its object miner fees", () => {
    const pair = readLiquidUsdtReversePair(SIGNET_REVERSE_PAIRS)!;
    expect(pair).toMatchObject({
      pairId: MAKER_PAIR_IDS.lightningToLiquidUsdt,
      minimal: 50_000,
      minerFeeSat: 1000,
      assetId: LUSDT,
      feeAssetId: LBTC,
    });
  });

  it("refuses a pair without a usable rate or limits", () => {
    expect(readAssetSubmarinePair({ "USDT-RGB": { BTC: { rate: 0 } } }, "USDT-RGB")).toBeNull();
    expect(readAssetSubmarinePair({}, "L-USDT")).toBeNull();
    expect(readLiquidUsdtReversePair(undefined)).toBeNull();
    expect(isAssetSubmarineFrom("USDT-RGB")).toBe(true);
    expect(isAssetSubmarineFrom("BTC")).toBe(false);
  });
});

describe("the asset lockup bound", () => {
  const terms = readAssetSubmarinePair(SIGNET_SUBMARINE_PAIRS, "USDT-RGB")!;

  it("accepts the maker's expected ask and refuses more than the fee headroom", () => {
    const invoiceSat = 50_000;
    const expected = expectedAssetLockupUnits(invoiceSat, terms);
    expect(() =>
      assertAssetLockupWithinBound({
        expectedUnits: expected,
        invoiceSat,
        satPerUnit: terms.rate,
        ticker: "USDT-RGB",
      }),
    ).not.toThrow();
    const ceiling = maxAssetLockupUnits(invoiceSat, terms.rate);
    expect(ceiling).toBeGreaterThan(expected);
    expect(() =>
      assertAssetLockupWithinBound({
        expectedUnits: ceiling + 1,
        invoiceSat,
        satPerUnit: terms.rate,
        ticker: "USDT-RGB",
      }),
    ).toThrow(/Refusing/);
  });

  it("refuses an amountless invoice, the per-swap cap and an unusable rate", () => {
    const base = { expectedUnits: 1, satPerUnit: terms.rate, ticker: "USDT-RGB" };
    expect(() => assertAssetLockupWithinBound({ ...base, invoiceSat: 0 })).toThrow(/no amount/);
    expect(() => assertAssetLockupWithinBound({ ...base, invoiceSat: 1_000_001 })).toThrow(
      /capped/,
    );
    expect(() =>
      assertAssetLockupWithinBound({ ...base, invoiceSat: 10_000, satPerUnit: 0 }),
    ).toThrow(/rate/);
  });
});

describe("USDT-RGB submarine create: the RGB lock", () => {
  const created = (over: Record<string, unknown> = {}) => ({
    rgb: {
      assetId: CONTRACT,
      amount: 42_000_000n,
      recipientId: "tb:wvout:maker",
      blinding: "18446744073709551615",
      htlcSat: 600n,
      transportEndpoints: ["rpcs://proxy.example/0.2/json-rpc"],
      minConfirmations: 1,
      scriptPubkey: "5120" + "ab".repeat(32),
      cooperativeRefund: "rgb-coop-refund-v1",
      ...over,
    },
  });

  it("narrows a lock that matches the quote, keeping the u64 blinding as a string", () => {
    const lock = rgbSubmarineLockFromCreate({
      created: created(),
      contractId: CONTRACT,
      expectedAmount: 42_000_000,
    });
    expect(lock).toMatchObject({
      amount: 42_000_000,
      blinding: "18446744073709551615",
      htlcSat: 600,
      cooperativeRefund: "rgb-coop-refund-v1",
    });
  });

  it.each([
    ["another asset", { assetId: "rgb:other" }, /not USDT/],
    ["a blinding past u64", { blinding: "18446744073709551616" }, /blinding/],
    ["a non-decimal blinding", { blinding: "0x10" }, /blinding/],
    ["no recipient", { recipientId: "" }, /recipient/],
    ["another amount", { amount: 42_000_001n }, /does not match/],
    ["too many sats on the HTLC", { htlcSat: BigInt(RGB_SUBMARINE_MAX_HTLC_SAT + 1) }, /Refusing/],
  ])("refuses %s", (_name, over, message) => {
    expect(() =>
      rgbSubmarineLockFromCreate({
        created: created(over),
        contractId: CONTRACT,
        expectedAmount: 42_000_000,
      }),
    ).toThrow(message);
  });

  it("refuses a create with no RGB lock", () => {
    expect(() =>
      rgbSubmarineLockFromCreate({ created: {}, contractId: CONTRACT, expectedAmount: 1 }),
    ).toThrow(/no RGB lock/);
  });
});

describe("L-USDT create: pinned asset, fees in L-BTC", () => {
  it("accepts Tether's asset with L-BTC fees", () => {
    expect(
      assertLiquidUsdtCreate({ created: { assetId: LUSDT, feeAssetId: LBTC }, network: "signet" }),
    ).toEqual({
      assetId: LUSDT,
      feeAssetId: LBTC,
    });
  });

  it("refuses another asset, another fee asset, and mainnet until pinned", () => {
    expect(() =>
      assertLiquidUsdtCreate({ created: { assetId: "ff".repeat(32) }, network: "signet" }),
    ).toThrow(/not L-USDT/);
    expect(() =>
      assertLiquidUsdtCreate({ created: { assetId: LUSDT, feeAssetId: LUSDT }, network: "signet" }),
    ).toThrow(/not L-BTC/);
    expect(() =>
      assertLiquidUsdtCreate({ created: { assetId: LUSDT }, network: "mainnet" }),
    ).toThrow(/not offered/);
  });
});

describe("Lightning → L-USDT: the maker's lock against the rate and the approved amount", () => {
  const rate = readLiquidUsdtReversePair(SIGNET_REVERSE_PAIRS)!.rate;
  const amountSats = 100_000;
  // What the signet maker locked in a measured create: the rate less 0.5%.
  const quoted = Math.floor(amountSats * rate * 0.995);

  it("accepts the maker's measured lock and the user's own minimum", () => {
    expect(() =>
      assertLiquidUsdtReverseLock({
        onchainAmount: quoted,
        amountSats,
        unitsPerSat: rate,
        minReceive: Math.floor(quoted * 0.99),
      }),
    ).not.toThrow();
  });

  it("refuses a lock below what the review approved", () => {
    expect(() =>
      assertLiquidUsdtReverseLock({
        onchainAmount: quoted,
        amountSats,
        unitsPerSat: rate,
        minReceive: quoted + 1,
      }),
    ).toThrow(/less than the .* you approved/);
  });

  it("refuses a lock outside the rate's headroom either way", () => {
    expect(() =>
      assertLiquidUsdtReverseLock({
        onchainAmount: Math.floor(quoted * 0.9),
        amountSats,
        unitsPerSat: rate,
      }),
    ).toThrow(/Refusing/);
    expect(() =>
      assertLiquidUsdtReverseLock({
        onchainAmount: Math.ceil(amountSats * rate * 1.02),
        amountSats,
        unitsPerSat: rate,
      }),
    ).toThrow(/Refusing/);
    expect(() =>
      assertLiquidUsdtReverseLock({ onchainAmount: 0, amountSats, unitsPerSat: rate }),
    ).toThrow(/unusable/);
  });

  it("checks the approved amount on its own, as the pay step does", () => {
    expect(() => assertApprovedReceive(100, undefined, "units")).not.toThrow();
    expect(() => assertApprovedReceive(100, 100, "units")).not.toThrow();
    expect(() => assertApprovedReceive(99, 100, "units")).toThrow(/nothing was paid/);
    expect(() => assertApprovedReceive(100, -1, "units")).toThrow(/not usable/);
  });
});

describe("Liquid address scripts", () => {
  it("matches what lwk derives for confidential and unconfidential addresses", () => {
    // Vectors from lwk 0.19 (Address.scriptPubkey()), testnet.
    expect(
      liquidAddressScriptPubkey(
        "tlq1qq2xvpcvfup5j8zscjq05u2wxxjcyewk7979f3mmz5l7uw5pqmx6xf5xy50hsn6vhkm5euwt72x878eq6zxx2z58hd7zrsg9qn",
      ),
    ).toBe("0014d0c4a3ef09e997b6e99e397e518fe3e41a118ca1");
    expect(liquidAddressScriptPubkey("tex1q6rz28mcfaxtmd6v789l9rrlrusdprr9p634wu8")).toBe(
      "0014d0c4a3ef09e997b6e99e397e518fe3e41a118ca1",
    );
    // The signet maker's own L-USDT lockup address (taproot, unconfidential).
    expect(
      liquidAddressScriptPubkey("tex1p73w2rp8evxr6y52g964cca2skufnaq4n5q6lufzcwecdtcxvkj4qyc7c2k"),
    ).toBe("5120f45ca184f96187a251482eab8c7550b7133e82b3a035fe24587670d5e0ccb4aa");
  });

  it("refuses a bad checksum or a non-Liquid address", () => {
    expect(liquidAddressScriptPubkey("tex1q6rz28mcfaxtmd6v789l9rrlrusdprr9p634wu9")).toBeNull();
    expect(liquidAddressScriptPubkey("tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx")).toBeNull();
    expect(liquidAddressScriptPubkey("")).toBeNull();
  });
});
