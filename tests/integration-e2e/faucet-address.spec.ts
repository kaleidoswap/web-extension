/**
 * Utility spec: print a faucet wallet's receive address and balance so it can
 * be topped up. Not a test of the product — it asserts nothing about the
 * wallet, it just reports where to send funds.
 *
 * Runs only when FAUCET_ADDRESS_ONLY=true, so it never fires in a normal suite:
 *
 *   FAUCET_ADDRESS_ONLY=true FAUCET_MNEMONIC_B64="…" \
 *     pnpm exec playwright test -c tests/integration-e2e/playwright.config.ts faucet-address
 *
 * Derived through each suite's own adapter and network, so the address is
 * exactly the wallet those specs check the balance of — a hand-rolled
 * derivation could print an address the tests never look at.
 *
 * It prints addresses and balances only. Never the mnemonic.
 */
import { test } from "../fixtures/extension";
import { connectLiquid, connectRgbL1, safeDisconnect } from "./helpers/faucet";
import { resolveFaucetMnemonic } from "./helpers/_helpers";

const enabled = process.env.FAUCET_ADDRESS_ONLY === "true";

test.describe("faucet RGB-L1 address", () => {
  test.skip(!enabled, "set FAUCET_ADDRESS_ONLY=true to print the faucet address");

  test("print the RGB-L1 receive address and balance", async () => {
    test.setTimeout(5 * 60_000);

    const faucet = await connectRgbL1(resolveFaucetMnemonic("rgb-l1"), "faucet-address");
    try {
      const address = await faucet.getReceiveAddress();
      const balance = await faucet.getBtcBalance();
      const value =
        typeof address === "string" ? address : (address as { address?: string })?.address;

      console.log("\n──────────────────────────────────────────────");
      console.log("RGB-L1 (mutinynet) faucet receive address:");
      console.log(`  ${value}`);
      console.log(`Balance: ${balance?.total ?? 0} sats (confirmed ${balance?.confirmed ?? 0})`);
      console.log("Top up at https://faucet.mutinynet.com");
      console.log(
        "Both RGB-L1 suites require > 50000 confirmed. Each colored-asset run " +
          "costs ~15000 sats net (25000 funded, ~10000 swept back).",
      );
      console.log("──────────────────────────────────────────────\n");
    } finally {
      await safeDisconnect(faucet).catch(() => undefined);
    }
  });
});

test.describe("faucet Liquid address", () => {
  test.skip(!enabled, "set FAUCET_ADDRESS_ONLY=true to print the faucet address");

  test("print the Liquid receive address and balance", async () => {
    test.setTimeout(5 * 60_000);

    const faucet = await connectLiquid(resolveFaucetMnemonic("liquid"));
    try {
      const address = await faucet.getReceiveAddress();
      const balance = await faucet.getBtcBalance();
      const value =
        typeof address === "string" ? address : (address as { address?: string })?.address;

      console.log("\n──────────────────────────────────────────────");
      console.log("Liquid faucet receive address:");
      console.log(`  ${value}`);
      console.log(`Balance: ${balance?.total ?? 0} sats (confirmed ${balance?.confirmed ?? 0})`);
      console.log("Suite requires > 30000 confirmed; ~6000 is spent per successful run.");
      console.log("──────────────────────────────────────────────\n");
    } finally {
      await safeDisconnect(faucet).catch(() => undefined);
    }
  });
});
