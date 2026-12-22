import { describe, expect, it } from "vitest";
import { bech32m } from "@scure/base";
import { assertPayableBolt11, bolt11HrpsForNetwork, decodeBolt11Locally, decodeInvoiceWithFallback } from "@/lib/transfers/invoice-decode";
import {
  decodeSparkAddressNetwork,
  isValidSparkAddress,
  looksLikeSparkAddress,
} from "@/lib/transfers/spark-address";
import { classifyWithdrawDestination, normalizeWithdrawDecodedLnInvoice } from "@/lib/transfers/withdraw-execution";
import { validateDestinationNetworkCompatibility } from "@/lib/wallet/networks";
import { makeBolt11 } from "../helpers/bolt11-fixture";
import { sparkAddress } from "../helpers/spark-address";

function corrupt(value: string): string {
  const last = value.at(-1) === "q" ? "p" : "q";
  return value.slice(0, -1) + last;
}

describe("assertPayableBolt11", () => {
  it("accepts a valid unexpired invoice on the wallet network", () => {
    expect(() =>
      assertPayableBolt11(makeBolt11({ amount: "1u" }), { network: "mainnet" }),
    ).not.toThrow();
    expect(() =>
      assertPayableBolt11(`lightning:${makeBolt11({ hrp: "bcrt", amount: "1u" })}`, {
        network: "regtest",
      }),
    ).not.toThrow();
    expect(() => assertPayableBolt11(makeBolt11().toUpperCase())).not.toThrow();
  });

  it("rejects a prefix that only looks like an invoice", () => {
    expect(() => assertPayableBolt11("lnbc1u1pgarbage")).toThrow("Invalid Lightning invoice");
  });

  it("rejects a corrupted checksum", () => {
    expect(() => assertPayableBolt11(corrupt(makeBolt11({ amount: "1u" })))).toThrow(
      "Invalid Lightning invoice",
    );
  });

  it("rejects an invoice for another network", () => {
    expect(() => assertPayableBolt11(makeBolt11({ amount: "1u" }), { network: "regtest" })).toThrow(
      /different network/,
    );
  });

  it("rejects an expired invoice", () => {
    const invoice = makeBolt11({ timestamp: 1_700_000_000, expirySeconds: 60 });
    expect(() => assertPayableBolt11(invoice, { nowUnixSeconds: 1_700_000_061 })).toThrow(
      "Lightning invoice has expired",
    );
  });

  it("leaves non-BOLT11 strings and unknown networks alone", () => {
    expect(() =>
      assertPayableBolt11("lno1qgsqvgnwgcg35z6ee2h3yczraddm72xrfua9uve2rlrm9deu7xyfzr"),
    ).not.toThrow();
    expect(() => assertPayableBolt11("lnurl1dp68gurn8ghj7")).not.toThrow();
    expect(bolt11HrpsForNetwork("something-else")).toBeUndefined();
    expect(() => assertPayableBolt11(makeBolt11(), { network: "something-else" })).not.toThrow();
  });

  it("maps every adapter's network vocabulary", () => {
    expect(bolt11HrpsForNetwork("mainnet")).toEqual(["bc"]);
    expect(bolt11HrpsForNetwork("bitcoin")).toEqual(["bc"]);
    expect(bolt11HrpsForNetwork("Bitcoin")).toEqual(["bc"]);
    expect(bolt11HrpsForNetwork("MAINNET")).toEqual(["bc"]);
    expect(bolt11HrpsForNetwork("Testnet")).toEqual(["tb"]);
    expect(bolt11HrpsForNetwork("testnet4")).toEqual(["tb"]);
    expect(bolt11HrpsForNetwork("Signet")).toEqual(["tb", "tbs", "sb"]);
    expect(bolt11HrpsForNetwork("mutinynet")).toEqual(["tb", "tbs", "sb"]);
    expect(bolt11HrpsForNetwork("Regtest")).toEqual(["bcrt"]);
    expect(bolt11HrpsForNetwork("REGTEST")).toEqual(["bcrt"]);
    expect(bolt11HrpsForNetwork("LOCAL")).toEqual(["bcrt"]);
    expect(bolt11HrpsForNetwork("liquid")).toBeUndefined();
    expect(bolt11HrpsForNetwork(undefined)).toBeUndefined();
  });

  it("fails closed on a missing or unknown network when one is required", () => {
    const invoice = makeBolt11({ amount: "1u" });
    expect(() => assertPayableBolt11(invoice, { requireNetwork: true })).toThrow(
      "Could not determine the paying wallet's network",
    );
    expect(() =>
      assertPayableBolt11(invoice, { network: "liquidtestnet", requireNetwork: true }),
    ).toThrow(/not supported on wallet network liquidtestnet/);
    expect(() =>
      assertPayableBolt11(invoice, { network: "Bitcoin", requireNetwork: true }),
    ).not.toThrow();
    expect(() =>
      assertPayableBolt11("lno1qgsqvgnwgcg35z6ee2h3yczra", { requireNetwork: true }),
    ).not.toThrow();
  });

  it("maps signet to every signet HRP", () => {
    expect(bolt11HrpsForNetwork("signet")).toEqual(["tb", "tbs", "sb"]);
    expect(() =>
      assertPayableBolt11(makeBolt11({ hrp: "sb" }), { network: "signet" }),
    ).not.toThrow();
  });
});

describe("Spark address validation", () => {
  it("decodes the network from a checksum-valid address", () => {
    expect(decodeSparkAddressNetwork(sparkAddress("spark"))).toBe("mainnet");
    expect(decodeSparkAddressNetwork(sparkAddress("sp"))).toBe("mainnet");
    expect(decodeSparkAddressNetwork(sparkAddress("sparkrt"))).toBe("regtest");
    expect(decodeSparkAddressNetwork(sparkAddress("sparkl"))).toBe("regtest");
    expect(decodeSparkAddressNetwork(sparkAddress("sparkt"))).toBe("testchain");
  });

  it("rejects a corrupted or extended address", () => {
    const valid = sparkAddress("spark");
    expect(isValidSparkAddress(corrupt(valid))).toBe(false);
    expect(isValidSparkAddress(`${valid}q`)).toBe(false);
    expect(isValidSparkAddress(bech32m.encode("bc", [0, 1, 2, 3]))).toBe(false);
    expect(looksLikeSparkAddress(`${valid}q`)).toBe(true);
  });

  it("classifies only structurally valid Spark addresses as spark", () => {
    const valid = sparkAddress("sparkrt");
    expect(classifyWithdrawDestination(valid)).toBe("spark");
    expect(classifyWithdrawDestination(`${valid}q`)).toBe("invalid");
    expect(classifyWithdrawDestination("spark1qxyzexampleaddr")).toBe("invalid");
    const invalidPayload = bech32m.encode("sparkrt", bech32m.toWords(new Uint8Array(40).fill(9)), 1024);
    expect(classifyWithdrawDestination(invalidPayload)).toBe("invalid");
  });

  it("flags a Spark address on a different network than the account", () => {
    expect(
      validateDestinationNetworkCompatibility({
        destination: sparkAddress("spark"),
        addressType: "spark",
        accountNetwork: "regtest",
      }),
    ).toMatch(/mainnet/);
    expect(
      validateDestinationNetworkCompatibility({
        destination: sparkAddress("sparkrt"),
        addressType: "spark",
        accountNetwork: "mainnet",
      }),
    ).toMatch(/regtest/);
    expect(
      validateDestinationNetworkCompatibility({
        destination: sparkAddress("sparkrt"),
        addressType: "spark",
        accountNetwork: "regtest",
      }),
    ).toBeNull();
  });
});

describe("BOLT11 metadata shared by the wallet and its adapters", () => {
  const timestamp = 1_700_000_000;
  const paymentHash = "01".repeat(32);
  const stub = { decodeInvoice: async () => ({}) };

  it.each([
    { expirySeconds: null, duration: 3600 },
    { expirySeconds: 0, duration: 0 },
    { expirySeconds: 17, duration: 17 },
  ])("honors an expiry tag of $expirySeconds on an amountless invoice", async ({
    expirySeconds,
    duration,
  }) => {
    const rawInvoice = makeBolt11({ timestamp, expirySeconds });
    const expected = { paymentHash, expiresAt: timestamp + duration, description: "test" };
    expect(await decodeInvoiceWithFallback(stub, rawInvoice)).toMatchObject(expected);
    expect(normalizeWithdrawDecodedLnInvoice({}, { rawInvoice })).toMatchObject(expected);
    expect(decodeBolt11Locally(rawInvoice).amountMsat).toBeUndefined();
    expect(() => assertPayableBolt11(rawInvoice, {
      nowUnixSeconds: timestamp + duration,
    })).toThrow("Lightning invoice has expired");
  });

  it("fills a missing expiry even when the adapter returns a hash and amount", async () => {
    const rawInvoice = makeBolt11({ timestamp, amount: "1u", expirySeconds: null });
    const adapterFields = { paymentHash, amountMsat: 100000, description: "adapter memo" };
    const expected = { ...adapterFields, expiresAt: timestamp + 3600 };
    expect(await decodeInvoiceWithFallback({ decodeInvoice: async () => adapterFields }, rawInvoice))
      .toMatchObject(expected);
    expect(normalizeWithdrawDecodedLnInvoice(adapterFields, { rawInvoice })).toMatchObject(expected);
  });

  it("leaves adapter metadata available when the local decoder cannot read the invoice", async () => {
    const adapterFields = { amount: 12, paymentHash: "adapter-hash", description: "memo" };
    for (const rawInvoice of ["", "unsupported", makeBolt11({ amount: "1p", timestamp })]) {
      expect(decodeBolt11Locally(rawInvoice)).toEqual({});
      expect(await decodeInvoiceWithFallback({ decodeInvoice: async () => adapterFields }, rawInvoice))
        .toMatchObject(adapterFields);
      expect(normalizeWithdrawDecodedLnInvoice(adapterFields, { rawInvoice })).toMatchObject(adapterFields);
    }
  });

  it("preserves the display amount but never treats an oversized fixed invoice as amountless", async () => {
    // 100,000 BTC fits the monetary range but 10^16 msat exceeds MAX_SAFE_INTEGER.
    const invoice = makeBolt11({ amount: "100000", timestamp });
    const metadata = await decodeInvoiceWithFallback(stub, invoice);
    expect(metadata.paymentHash).toBe(paymentHash);
    expect(metadata.amountMsat).toBeUndefined();
    expect(metadata.amount).toBe(10_000_000_000_000);
    expect(() => normalizeWithdrawDecodedLnInvoice({}, { rawInvoice: invoice })).toThrow(/millisatoshi range/);
    expect(() => assertPayableBolt11(invoice, { nowUnixSeconds: timestamp })).toThrow(/millisatoshi range/);
  });

  it("preserves generated integer millisatoshi amounts across invoice readers", async () => {
    for (let i = 0; i < 64; i++) {
      const amountMsat = 1001 + i * 7919;
      const invoice = makeBolt11({ amount: String(amountMsat * 10) + "p", timestamp });
      expect(normalizeWithdrawDecodedLnInvoice({ amount_msat: amountMsat }).amount).toBe(amountMsat / 1000);
      expect(decodeBolt11Locally(invoice).amountMsat).toBe(amountMsat);
      expect((await decodeInvoiceWithFallback(stub, invoice)).amountMsat).toBe(amountMsat);
      expect(normalizeWithdrawDecodedLnInvoice({}, { rawInvoice: invoice }).amountMsat)
        .toBe(amountMsat);
    }
  });
});
