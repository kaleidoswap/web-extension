/**
 * Spark regtest self-transfer integration test
 *
 * Exercises mutating Spark operations by sending a small self-transfer and
 * confirming the outgoing transaction surfaces via `listTransactions()`.
 *
 * The test is OPT-IN — it only runs when `SPARK_INTEGRATION=true`. Without the
 * flag the suite is skipped (never fails) so CI without regtest access stays
 * green.
 *
 * Even with the flag enabled, if the test wallet's balance is below
 * `SPARK_MIN_BALANCE_SATS` (default 1000) the test short-circuits with a
 * warning log and passes — it will never fail on an unfunded wallet.
 *
 * Environment variables:
 *  - SPARK_INTEGRATION          Must be "true" to opt in (required).
 *  - SPARK_NETWORK              Spark network name. Default "regtest".
 *  - SPARK_MNEMONIC             REQUIRED. BIP39 mnemonic for the Spark test
 *                               wallet. Falls back to TEST_MNEMONIC. No
 *                               default — the suite throws if neither is set.
 *  - TEST_MNEMONIC              REQUIRED fallback (shared with Arkade suite)
 *                               when SPARK_MNEMONIC is unset.
 *  - SPARK_TRANSFER_AMOUNT_SATS Sats to self-transfer. Default 100.
 *  - SPARK_MIN_BALANCE_SATS     Skip threshold for balance.total. Default 1000.
 *  - SPARK_POLL_INTERVAL_MS     Polling cadence while waiting for settle.
 *                               Default 3000.
 *  - SPARK_POLL_TIMEOUT_MS      Max polling window in ms. Default 120000.
 *
 * Run with: SPARK_INTEGRATION=true pnpm test:integration
 */

import { afterAll, describe, expect, it } from "vitest";

import { SparkAdapter } from "@/protocols/spark/adapter";
import type { SparkConfig } from "@/protocols/types/spark";
import type { UnifiedTransaction } from "@/protocols/types/base";

import { parsePositiveInt, resolveMnemonic, resolveSparkNetwork, sleep } from "./_helpers";

const integrationEnabled = process.env.SPARK_INTEGRATION === "true";

describe.skipIf(!integrationEnabled)("spark self-transfer (integration)", () => {
  const network = resolveSparkNetwork();
  const transferAmountSats = parsePositiveInt(process.env.SPARK_TRANSFER_AMOUNT_SATS, 100);
  const minBalanceSats = parsePositiveInt(process.env.SPARK_MIN_BALANCE_SATS, 1000);
  const pollIntervalMs = parsePositiveInt(process.env.SPARK_POLL_INTERVAL_MS, 3000);
  const pollTimeoutMs = parsePositiveInt(process.env.SPARK_POLL_TIMEOUT_MS, 120_000);

  const mnemonic = resolveMnemonic("SPARK_MNEMONIC", "spark");

  const adapter = new SparkAdapter();

  afterAll(async () => {
    try {
      await adapter.disconnect();
    } catch (err) {
      console.warn("[spark-self-transfer] disconnect failed:", err);
    }
  });

  it(
    "self-transfers a small amount and observes the transaction via listTransactions()",
    { timeout: 10 * 60 * 1000 },
    async () => {
      console.log(
        `[spark-self-transfer] connecting network=${network} amount=${transferAmountSats}sats ` +
          `minBalance=${minBalanceSats}sats pollInterval=${pollIntervalMs}ms ` +
          `pollTimeout=${pollTimeoutMs}ms`,
      );

      const config: SparkConfig = {
        protocol: "SPARK",
        mnemonic,
        network,
      };
      await adapter.connect(config);
      expect(adapter.isConnected()).toBe(true);

      // 1. Own Spark address -------------------------------------------------
      const receiveAddress = await adapter.getReceiveAddress("SPARK");
      expect(receiveAddress.format).toBe("SPARK_ADDRESS");
      expect(typeof receiveAddress.address).toBe("string");
      expect(receiveAddress.address.length).toBeGreaterThan(0);
      const ownSparkAddress = receiveAddress.address;
      console.log(`[spark-self-transfer] own spark address: ${ownSparkAddress}`);

      // 2. Balance check + skip-if-unfunded ---------------------------------
      const balanceBefore = await adapter.getBtcBalance();
      console.log(
        `[spark-self-transfer] balance before: confirmed=${balanceBefore.confirmed} ` +
          `unconfirmed=${balanceBefore.unconfirmed} total=${balanceBefore.total}`,
      );

      if (balanceBefore.total < minBalanceSats) {
        console.warn(
          `[spark-self-transfer] balance.total (${balanceBefore.total}) below threshold ` +
            `(${minBalanceSats}) — skipping mutating test. Fund the wallet at ${ownSparkAddress} ` +
            `to exercise the send path.`,
        );
        return;
      }

      // 3. Send the self-transfer -------------------------------------------
      // SparkAdapter.PaymentRequest routes a Spark address through
      // wallet.transfer() when the `invoice` field is a valid Spark address.
      const sendResult = await adapter.sendPayment({
        invoice: ownSparkAddress,
        amount: transferAmountSats,
      });

      console.log(
        `[spark-self-transfer] sendPayment result: paymentHash=${sendResult.paymentHash} ` +
          `amount=${sendResult.amount} fee=${sendResult.fee} status=${sendResult.status}`,
      );

      expect(sendResult.paymentHash).toBeTruthy();
      expect(typeof sendResult.paymentHash).toBe("string");
      // Self-transfers via wallet.transfer() return the transfer id synchronously;
      // the status is usually already 'confirmed' but may be 'pending' briefly.
      expect(["pending", "confirmed"]).toContain(sendResult.status);

      const transferId = sendResult.paymentHash;

      // 4. Poll listTransactions() for the new tx ---------------------------
      const deadline = Date.now() + pollTimeoutMs;
      let matched: UnifiedTransaction | undefined;

      while (Date.now() < deadline) {
        const txs = await adapter.listTransactions({ asset: "BTC", limit: 50 });
        matched = txs.find((tx) => tx.id === transferId);
        if (matched && matched.status === "confirmed") {
          break;
        }
        await sleep(pollIntervalMs);
      }

      if (!matched) {
        throw new Error(
          `[spark-self-transfer] transfer ${transferId} did not appear in ` +
            `listTransactions() within ${pollTimeoutMs}ms`,
        );
      }

      console.log(
        `[spark-self-transfer] matched tx: id=${matched.id} type=${matched.type} ` +
          `status=${matched.status} amount=${matched.amount}`,
      );

      // 5. Assertions -------------------------------------------------------
      expect(matched.id).toBe(transferId);
      expect(matched.status).toBe("confirmed");
      // Self-sends surface as either 'send' or 'receive' depending on which
      // side of the transfer the SDK reports first — accept both.
      expect(["send", "receive"]).toContain(matched.type);
      expect(matched.asset.id).toBe("BTC");

      // 6. Balance is substantially unchanged (self-transfers are free) -----
      const balanceAfter = await adapter.getBtcBalance();
      console.log(
        `[spark-self-transfer] balance after: confirmed=${balanceAfter.confirmed} ` +
          `unconfirmed=${balanceAfter.unconfirmed} total=${balanceAfter.total}`,
      );

      const delta = Math.abs(balanceBefore.total - balanceAfter.total);
      // Self-transfers on Spark are free; allow up to 10 sats for any rounding
      // or fee-reserve drift the SDK may apply.
      expect(delta).toBeLessThan(10);
    },
  );
});
