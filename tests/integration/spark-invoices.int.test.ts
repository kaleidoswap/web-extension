/**
 * Spark regtest invoices — integration test
 *
 * Exercises the invoice surface of `SparkAdapter` against a real Spark
 * REGTEST connection using a funded test mnemonic supplied via env.
 *
 * This test is skipped by default — it only runs when
 * `SPARK_INTEGRATION=true` is set in the environment.
 *
 * Environment variables:
 *   SPARK_INTEGRATION   "true" → run this suite (otherwise skipped)
 *   SPARK_NETWORK       "regtest" (default) | "mainnet" | "testnet" | "signet"
 *   SPARK_MNEMONIC      REQUIRED — mnemonic for the Spark wallet. Falls back
 *                       to TEST_MNEMONIC if unset. The suite refuses to run
 *                       without one of these set.
 *   TEST_MNEMONIC       REQUIRED (if SPARK_MNEMONIC is unset) — shared
 *                       mnemonic used across protocol integration suites
 *                       (Arkade signet + Spark regtest).
 *
 * Typical invocation:
 *   SPARK_INTEGRATION=true pnpm test:integration
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SparkAdapter } from "@/protocols/spark/adapter";

import { resolveMnemonic, resolveSparkNetwork } from "./_helpers";

const integrationEnabled = process.env.SPARK_INTEGRATION === "true";

describe.skipIf(!integrationEnabled)("spark invoices (integration)", () => {
  const network = integrationEnabled ? resolveSparkNetwork() : "regtest";
  const adapter = new SparkAdapter();

  beforeAll(
    async () => {
      const mnemonic = resolveMnemonic("SPARK_MNEMONIC", "spark");
      console.log(`[spark-invoices] [config] network=${network}`);
      await adapter.connect({
        protocol: "SPARK",
        mnemonic,
        network,
      });
      console.log("[spark-invoices] [config] connected to Spark");
    },
    5 * 60 * 1000,
  );

  afterAll(async () => {
    await adapter.disconnect();
  });

  it(
    "creates, decodes, and queries invoices on Spark regtest",
    { timeout: 5 * 60 * 1000 },
    async () => {
      // 1. Lightning BOLT11 invoice
      const lightningAmount = 1000;
      const lightningDescription = "spark-integration-test";
      const lightningInvoice = await adapter.createInvoice({
        amount: lightningAmount,
        description: lightningDescription,
      });
      console.log(
        `[spark-invoices] [result] createInvoice → paymentHash=${lightningInvoice.paymentHash} ` +
          `invoice=${lightningInvoice.invoice.slice(0, 24)}...`,
      );

      expect(lightningInvoice.invoice).toBeTypeOf("string");
      expect(lightningInvoice.invoice.length).toBeGreaterThan(20);

      const prefix = lightningInvoice.invoice.toLowerCase();
      if (network === "regtest") {
        expect(prefix.startsWith("lnbcrt")).toBe(true);
      } else {
        expect(
          prefix.startsWith("lnbc") || prefix.startsWith("lntb") || prefix.startsWith("lnbs"),
        ).toBe(true);
      }
      // BOLT11 amount encoding: digits + optional {m,u,n,p} multiplier after the HRP.
      expect(
        /^ln(?:bc|tb|bs|bcrt)\d+[munp]?/.test(prefix),
        `invoice missing amount encoding: ${prefix.slice(0, 32)}`,
      ).toBe(true);

      expect(lightningInvoice.amount).toBe(lightningAmount);
      expect(lightningInvoice.description).toBe(lightningDescription);
      expect(lightningInvoice.paymentHash).toBeTypeOf("string");

      // 2. Spark-native invoice
      const sparkAmount = 500;
      const sparkInvoice = await adapter.createSparkInvoice({
        amount: sparkAmount,
        description: "spark-native-test",
      });
      console.log(
        `[spark-invoices] [result] createSparkInvoice → ${String(sparkInvoice.invoice).slice(0, 32)}...`,
      );
      expect(sparkInvoice.invoice).toBeTypeOf("string");
      expect(String(sparkInvoice.invoice).length).toBeGreaterThan(0);

      // 3. Roundtrip decode of the Lightning invoice
      const decoded = await adapter.decodeInvoice(lightningInvoice.invoice);
      console.log(
        `[spark-invoices] [result] decodeInvoice → destination=${decoded.destination.slice(0, 24)}...`,
      );
      // SparkAdapter.decodeInvoice is intentionally minimal — it echoes the
      // raw invoice as `destination` rather than parsing BOLT11 fields.
      expect(decoded.destination).toBe(lightningInvoice.invoice);
      expect(decoded.paymentHash).toBeTypeOf("string");
      expect(decoded.expiresAt).toBeTypeOf("number");

      // The invoice is unpaid, so the adapter may either resolve (e.g.
      // "pending") or throw PAYMENT_STATUS_ERROR because no Spark transfer
      // exists for the Lightning payment hash yet. Accept either.
      try {
        const status = await adapter.getPaymentStatus(lightningInvoice.paymentHash);
        console.log(`[spark-invoices] [result] getPaymentStatus → status=${status.status}`);
        expect(status).toMatchObject({
          paymentHash: expect.any(String),
          status: expect.any(String),
        });
        expect(["pending", "confirmed", "failed"]).toContain(status.status);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.log(
          `[spark-invoices] [result] getPaymentStatus threw (expected for unpaid): ${message}`,
        );
        expect(message).toMatch(/payment|transfer|not[_ -]?found|PAYMENT_STATUS_ERROR/i);
      }
    },
  );
});
