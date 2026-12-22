/**
 * Spark regtest lifecycle integration test.
 *
 * Exercises the read-only surface of {@link SparkAdapter} against a real
 * Spark REGTEST connection using a funded BIP39 mnemonic supplied via env.
 * The suite is skipped unless the `SPARK_INTEGRATION` environment variable
 * is set to `"true"`, so it is safe to include in the default test run.
 *
 * Environment variables:
 *  - `SPARK_INTEGRATION`  Must be `"true"` to enable the suite. Default off.
 *  - `SPARK_NETWORK`      Optional. Target network (`regtest` | `signet` |
 *                         `testnet` | `mainnet`). Defaults to `regtest`.
 *  - `SPARK_MNEMONIC`     REQUIRED (or `TEST_MNEMONIC`). Explicit BIP39
 *                         mnemonic. There is no default — the suite refuses
 *                         to run without one. See tests/integration/README.md.
 *  - `TEST_MNEMONIC`      REQUIRED if `SPARK_MNEMONIC` is unset. Shared
 *                         mnemonic used across the integration test batch.
 *
 * Run (from repo root):
 *   SPARK_INTEGRATION=true SPARK_MNEMONIC="..." pnpm test:integration
 *
 * Without `SPARK_INTEGRATION=true` the suite is collected but skipped.
 */

import { afterAll, describe, expect, it } from "vitest";

import { SparkAdapter } from "@/protocols/spark/adapter";
import type { SparkConfig } from "@/protocols/types/spark";

import { resolveMnemonic, resolveSparkNetwork } from "./_helpers";

const integrationEnabled = process.env.SPARK_INTEGRATION === "true";

describe.skipIf(!integrationEnabled)("spark lifecycle (integration)", () => {
  const network = resolveSparkNetwork();
  const explicitMnemonic = process.env.SPARK_MNEMONIC?.trim();
  const mnemonic = resolveMnemonic("SPARK_MNEMONIC", "spark");

  const adapter = new SparkAdapter();

  afterAll(async () => {
    try {
      await adapter.disconnect();
      console.log("[spark-lifecycle] [result] disconnected cleanly");
    } catch (err) {
      console.warn("[spark-lifecycle] [result] disconnect failed:", err);
    }
  });

  it(
    "connects, reads node info, addresses, balances, assets, and transactions",
    { timeout: 5 * 60 * 1000 },
    async () => {
      console.log(`[spark-lifecycle] [config] network=${network}`);
      console.log(
        `[spark-lifecycle] [config] mnemonic source=${
          explicitMnemonic ? "SPARK_MNEMONIC" : "TEST_MNEMONIC"
        }`,
      );

      // 1. connect
      console.log("[spark-lifecycle] connecting...");
      await adapter.connect({
        protocol: "SPARK",
        mnemonic,
        network,
      } satisfies SparkConfig);
      console.log("[spark-lifecycle] [result] connect OK");

      // 2. isConnected
      expect(adapter.isConnected()).toBe(true);

      // 3. getConnectionInfo
      const info = await adapter.getConnectionInfo();
      console.log("[spark-lifecycle] [result] connection info:", info);
      expect(info.protocol).toBe("SPARK");
      expect(info.connected).toBe(true);
      // Network may come back lowercase (`regtest`) from the adapter config,
      // or uppercase from an SDK-native equivalent (`REGTEST`). Accept either.
      if (info.network) {
        expect(info.network.toLowerCase()).toContain(network);
      }

      // 4. getNodeInfo
      const node = await adapter.getNodeInfo();
      console.log("[spark-lifecycle] [result] node info:", node);
      expect(node).toBeTruthy();
      expect(typeof node).toBe("object");

      // 5. getReceiveAddress — BTC on-chain + native Spark
      const btcAddr = await adapter.getReceiveAddress("BTC");
      const sparkAddr = await adapter.getReceiveAddress("SPARK");
      console.log("[spark-lifecycle] [result] addresses:", {
        btc: btcAddr.address,
        spark: sparkAddr.address,
      });
      expect(btcAddr.address).toBeTruthy();
      expect(btcAddr.address.length).toBeGreaterThan(0);
      expect(sparkAddr.address).toBeTruthy();
      expect(sparkAddr.address.startsWith("sp1")).toBe(true);

      // 6. getBtcBalance
      const balance = await adapter.getBtcBalance();
      console.log("[spark-lifecycle] [result] btc balance:", balance);
      expect(balance).toEqual(
        expect.objectContaining({
          confirmed: expect.any(Number),
          unconfirmed: expect.any(Number),
          total: expect.any(Number),
        }),
      );

      // 7. listAssets — expect a BTC entry (canonical id `"BTC"` per adapter)
      const assets = await adapter.listAssets();
      console.log(`[spark-lifecycle] [result] listAssets: ${assets.length} asset(s)`);
      const btcAsset = assets.find((a) => a.id === "BTC" || a.ticker === "BTC");
      expect(btcAsset).toBeTruthy();
      expect(btcAsset?.protocol).toBe("SPARK");

      // 8. listTransactions — must resolve to an array (may be empty)
      const txs = await adapter.listTransactions();
      console.log(`[spark-lifecycle] [result] listTransactions: ${txs.length} tx(s)`);
      expect(Array.isArray(txs)).toBe(true);
    },
  );
});
