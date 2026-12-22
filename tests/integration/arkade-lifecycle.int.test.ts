/**
 * Arkade signet — lifecycle & read-only surface (integration)
 *
 * Exercises the read-only portion of {@link ArkadeAdapter} against live
 * Arkade signet (mutinynet) infrastructure using a funded BIP39 mnemonic
 * supplied via env. Sends no transactions; only connects, queries, and
 * disconnects.
 *
 * Environment variables:
 *  - `ARKADE_INTEGRATION`  — must be `"true"` to enable this suite. When not
 *                            set, every test is skipped via `describe.skipIf`.
 *  - `ARKADE_NETWORK`      — `"signet"` (default) or `"mainnet"`.
 *  - `ARKADE_MNEMONIC`     — REQUIRED (or `TEST_MNEMONIC`). BIP39 mnemonic to
 *                            use for the wallet. There is no default — the
 *                            suite refuses to run without one.
 *                            See tests/integration/README.md.
 *  - `TEST_MNEMONIC`       — REQUIRED if `ARKADE_MNEMONIC` is unset. Shared
 *                            mnemonic used across the integration test batch.
 *  - `ARKADE_SERVER_URL`   — Ark server URL (default: signet ARKADE_SERVER_URLS entry).
 *  - `ARKADE_ESPLORA_URL`  — optional Esplora API URL; defaults to SDK default.
 *
 * The suite intentionally does not require a funded wallet — balances may be
 * zero and VTXOs/boarding UTXOs/transactions may all be empty arrays.
 */

import { afterAll, describe, expect, it } from "vitest";
import { ArkadeAdapter } from "@/protocols/arkade/adapter";
import { ARKADE_SERVER_URLS } from "@/lib/config";
import type { ArkadeConfig } from "@/protocols/types/arkade";

import { resolveArkadeNetwork, resolveMnemonic } from "./_helpers";

const integrationEnabled = process.env.ARKADE_INTEGRATION === "true";

describe.skipIf(!integrationEnabled)("arkade lifecycle (integration)", () => {
  const network = resolveArkadeNetwork();
  const mnemonic = resolveMnemonic("ARKADE_MNEMONIC", "arkade");
  const arkServerUrl = process.env.ARKADE_SERVER_URL ?? ARKADE_SERVER_URLS.signet;
  const esploraUrl = process.env.ARKADE_ESPLORA_URL;

  console.log("[arkade-lifecycle] [config]", {
    network,
    arkServerUrl,
    esploraUrl: esploraUrl ?? "(sdk default)",
  });

  let adapter: ArkadeAdapter | null = null;

  afterAll(async () => {
    await adapter?.disconnect();
  });

  it(
    "connects, reads node/balance/assets/vtxos/txs, then disconnects",
    { timeout: 5 * 60 * 1000 },
    async () => {
      adapter = new ArkadeAdapter();

      const config: ArkadeConfig = {
        protocol: "ARKADE",
        mnemonic,
        arkServerUrl,
        network,
        ...(esploraUrl ? { esploraUrl } : {}),
      };

      console.log("[arkade-lifecycle] connecting…");
      await adapter.connect(config);

      expect(adapter.isConnected()).toBe(true);

      const info = await adapter.getConnectionInfo();
      expect(info.protocol).toBe("ARKADE");
      expect(info.network).toBe(network);
      expect(info.connected).toBe(true);

      const nodeInfo = await adapter.getNodeInfo();
      expect(nodeInfo).toBeTruthy();
      expect(typeof nodeInfo).toBe("object");

      const address = await adapter.getReceiveAddress();
      expect(typeof address.address).toBe("string");
      expect(address.address.length).toBeGreaterThan(0);
      expect(address.format).toBe("ARKADE_ADDRESS");
      // Signet/mutinynet Ark addresses use the `tark1` prefix; mainnet uses `ark1`.
      const expectedPrefix = network === "mainnet" ? "ark1" : "tark1";
      expect(address.address.toLowerCase().startsWith(expectedPrefix)).toBe(true);

      const balance = await adapter.getBtcBalance();
      expect(typeof balance.confirmed).toBe("number");
      expect(typeof balance.unconfirmed).toBe("number");
      expect(typeof balance.total).toBe("number");
      expect(Number.isFinite(balance.confirmed)).toBe(true);
      expect(Number.isFinite(balance.unconfirmed)).toBe(true);
      expect(Number.isFinite(balance.total)).toBe(true);

      const assets = await adapter.listAssets();
      expect(Array.isArray(assets)).toBe(true);
      const btcAsset = assets.find((a) => a.id === "BTC");
      expect(btcAsset).toBeDefined();
      expect(btcAsset?.protocol).toBe("ARKADE");

      const vtxos = await adapter.getVtxos();
      expect(Array.isArray(vtxos)).toBe(true);

      const boardingUtxos = await adapter.getBoardingUtxos();
      expect(Array.isArray(boardingUtxos)).toBe(true);

      const txs = await adapter.listTransactions();
      expect(Array.isArray(txs)).toBe(true);

      console.log("[arkade-lifecycle] [result]", {
        address: address.address,
        balance,
        assetCount: assets.length,
        vtxoCount: vtxos.length,
        boardingUtxoCount: boardingUtxos.length,
        txCount: txs.length,
      });
    },
  );
});
