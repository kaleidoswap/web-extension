import "dotenv/config";

/**
 * Arkade payments-surface integration test (signet / mutinynet).
 *
 * Exercises invoice creation, decode roundtrip, payment-status lookup, and an
 * optional small self-send against a live Arkade signet ark server using a
 * caller-supplied funded test mnemonic.
 *
 * Gated behind `ARKADE_INTEGRATION=true` — skipped by default so it never runs
 * in CI unless the operator explicitly opts in.
 *
 * Environment variables:
 *  - ARKADE_INTEGRATION       Required. Set to "true" to enable this suite.
 *  - ARKADE_NETWORK           Optional. "signet" (default) or "mainnet".
 *  - ARKADE_MNEMONIC          REQUIRED. BIP39 mnemonic to drive the wallet.
 *                             Falls back to TEST_MNEMONIC if unset. The suite
 *                             throws if neither is provided — there is no
 *                             default mnemonic checked into the repo.
 *  - TEST_MNEMONIC            Optional secondary fallback for ARKADE_MNEMONIC.
 *  - ARKADE_SERVER_URL        Optional. Defaults to https://mutinynet.arkade.sh.
 *  - ARKADE_ESPLORA_URL       Optional. Defaults to SDK built-in.
 *  - ARKADE_SEND_AMOUNT_SATS  Optional. Default 100. Amount of the optional
 *                             self-send.
 *  - ARKADE_MIN_BALANCE_SATS  Optional. Default 500. Skip the self-send portion
 *                             if wallet total balance is below this.
 */

import { afterAll, describe, expect, it } from "vitest";
import { ArkadeAdapter } from "@/protocols/arkade/adapter";
import type { ArkadeConfig } from "@/protocols/types/arkade";

import { parsePositiveInt, resolveArkadeNetwork, resolveMnemonic } from "./_helpers";

const integrationEnabled = process.env.ARKADE_INTEGRATION === "true";

const DEFAULT_SERVER_URL = "https://mutinynet.arkade.sh";
const DEFAULT_SEND_AMOUNT_SATS = 100;
const DEFAULT_MIN_BALANCE_SATS = 500;

const LOG_PREFIX = "[arkade-payments]";

let adapter: ArkadeAdapter | null = null;

afterAll(async () => {
  if (adapter && adapter.isConnected()) {
    try {
      await adapter.disconnect();
      console.log(`${LOG_PREFIX} disconnected`);
    } catch (err) {
      console.warn(`${LOG_PREFIX} disconnect failed:`, err);
    }
  }
});

describe.skipIf(!integrationEnabled)("arkade payments (integration)", () => {
  it(
    "creates an invoice, decodes it, fetches status, and optionally self-sends",
    { timeout: 10 * 60 * 1000 },
    async () => {
      const network = resolveArkadeNetwork();
      const mnemonic = resolveMnemonic("ARKADE_MNEMONIC", "arkade");
      const arkServerUrl = process.env.ARKADE_SERVER_URL?.trim() || DEFAULT_SERVER_URL;
      const esploraUrl = process.env.ARKADE_ESPLORA_URL?.trim() || undefined;
      const sendAmountSats = parsePositiveInt(
        process.env.ARKADE_SEND_AMOUNT_SATS,
        DEFAULT_SEND_AMOUNT_SATS,
      );
      const minBalanceSats = parsePositiveInt(
        process.env.ARKADE_MIN_BALANCE_SATS,
        DEFAULT_MIN_BALANCE_SATS,
      );

      console.log(`${LOG_PREFIX} starting: network=${network} server=${arkServerUrl}`);

      adapter = new ArkadeAdapter();
      const config: ArkadeConfig = {
        protocol: "ARKADE",
        mnemonic,
        arkServerUrl,
        network,
        ...(esploraUrl ? { esploraUrl } : {}),
      };

      await adapter.connect(config);
      expect(adapter.isConnected()).toBe(true);
      console.log(`${LOG_PREFIX} connected`);

      // --- Step 2: create invoice ---
      const invoice = await adapter.createInvoice({
        amount: 500,
        description: "arkade-integration-test",
      });
      console.log(`${LOG_PREFIX} invoice:`, invoice);
      expect(typeof invoice.invoice).toBe("string");
      expect(invoice.invoice.length).toBeGreaterThan(0);
      expect(invoice.amount).toBe(500);
      expect(invoice.description).toBe("arkade-integration-test");

      // --- Step 3: decode roundtrip ---
      const decoded = await adapter.decodeInvoice(invoice.invoice);
      console.log(`${LOG_PREFIX} decoded:`, decoded);
      expect(decoded.destination).toBe(invoice.invoice);
      // Arkade invoices are really addresses; decode may not echo the
      // amount/description. We only assert when the adapter surfaces them.
      if (decoded.amount !== undefined) {
        expect(decoded.amount).toBe(500);
      }
      if (decoded.description !== undefined) {
        expect(decoded.description).toBe("arkade-integration-test");
      }

      // --- Step 4: payment status lookup ---
      const status = await adapter.getPaymentStatus(invoice.paymentHash);
      console.log(`${LOG_PREFIX} payment status:`, status);
      expect(status.paymentHash).toBe(invoice.paymentHash);
      expect(typeof status.status).toBe("string");

      // --- Step 5: optional small self-send (gated by balance) ---
      const balance = await adapter.getBtcBalance();
      console.log(`${LOG_PREFIX} balance before send:`, balance);

      if (balance.total < minBalanceSats) {
        console.warn(
          `${LOG_PREFIX} balance ${balance.total} sats < min ${minBalanceSats} sats; skipping self-send.`,
        );
        return;
      }

      const ownAddress = await adapter.getReceiveAddress("BTC");
      expect(ownAddress.address.length).toBeGreaterThan(0);
      console.log(`${LOG_PREFIX} own address: ${ownAddress.address}`);

      const sendResult = await adapter.sendAsset({
        assetId: "BTC",
        amount: sendAmountSats,
        recipientId: ownAddress.address,
      });
      console.log(`${LOG_PREFIX} send result:`, sendResult);
      const resultShape = sendResult as { txid?: unknown; id?: unknown };
      expect(resultShape.txid ?? resultShape.id).toBeTruthy();

      const balanceAfter = await adapter.getBtcBalance();
      console.log(`${LOG_PREFIX} balance after send:`, balanceAfter);
    },
  );
});
