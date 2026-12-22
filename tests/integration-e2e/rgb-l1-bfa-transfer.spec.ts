/**
 * Live RGB-L1 (mutinynet) BFA round-trip, driven through the real extension
 * popup. See tests/integration-e2e/README.md.
 *
 * Same flow as rgb-l1-asset-transfer.spec.ts, with a BFA (bridged fungible
 * asset): the faucet mints units straight to Alice's popup invoice instead of
 * sending them, and both wallets check the mint against an EVM chain. That
 * chain is a local anvil whose bridge reports every lock (helpers/faucet.ts),
 * so the build under test is a development build (`pnpm run build:dev`; a
 * production build takes https chains only) with that chain for mutinynet:
 *
 *   VITE_RGB_L1_EVM_CHAINS='{"mutinynet":{"31337":{"rpcUrl":"http://127.0.0.1:8545","minMintLockBlocks":2,"maxMintLockBlocks":1000}}}'
 *
 * Without Docker, tools/evm-stub.mjs answers on the same port in place of anvil.
 */

import { test, expect, openPopup } from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import { DepositPage } from "../helpers/page-objects/deposit";
import { WithdrawPage } from "../helpers/page-objects/withdraw";
import {
  connectRgbL1,
  generateFreshMnemonic,
  fundAddress,
  waitForBalance,
  safeDisconnect,
  returnLeftoverBtc,
  ensureBfaAsset,
  mintBfaToInvoice,
  prepareEvmBridge,
  rgbL1EvmChains,
  setEvmLocksRecorded,
  waitForAssetBalance,
  decodeRgbInvoice,
  waitForRgbWalletSettled,
} from "./helpers/faucet";
import { isIntegrationEnabled, resolveFaucetMnemonic, TEST_PASSWORD } from "./helpers/_helpers";

const integrationEnabled =
  isIntegrationEnabled("RGB_L1_INTEGRATION") && isIntegrationEnabled("RGB_L1_BFA_INTEGRATION");

test.describe("RGB-L1 (mutinynet) — BFA transfer", () => {
  test.skip(
    !integrationEnabled,
    "RGB_L1_INTEGRATION and RGB_L1_BFA_INTEGRATION are not both true — see tests/integration-e2e/README.md",
  );

  // BTC for Alice: colorable UTXOs (modal default 3 × 3000 sats) + tx fees.
  const FUND_AMOUNT_SATS = 25_000;
  // Asset units: faucet → Alice, then a smaller slice back.
  const SEND_TO_ALICE_UNITS = 100;
  const SEND_BACK_UNITS = 40;
  // Plain BTC Alice returns at the end. See the sweep-back step for why this
  // is well below FUND_AMOUNT_SATS: 9,000 stays locked in colorable UTXOs.
  const SWEEP_TO_FAUCET_SATS = 10_000;

  test("faucet mints BFA → Alice receives via popup invoice → Alice sends back via Withdraw", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(25 * 60_000);

    const faucetMnemonic = resolveFaucetMnemonic("rgb-l1");
    await prepareEvmBridge();
    const faucet = await connectRgbL1(faucetMnemonic, "faucet", { evmChains: rgbL1EvmChains() });
    let aliceReader: Awaited<ReturnType<typeof connectRgbL1>> | undefined;
    let aliceMnemonic: string | undefined;

    try {
      await waitForRgbWalletSettled(faucet);
      const faucetBalanceBefore = await faucet.getBtcBalance();
      expect(
        faucetBalanceBefore.total,
        "RGB_L1 faucet wallet needs a confirmed mutinynet balance — see tests/integration-e2e/README.md",
      ).toBeGreaterThan(FUND_AMOUNT_SATS * 2);

      // A BFA starts with no units: every unit comes from a mint.
      const { assetId, ticker } = await ensureBfaAsset(faucet);
      console.log(`[spec] using asset ${ticker} ${assetId}`);

      aliceMnemonic = generateFreshMnemonic();

      // --- Alice: import, get BTC (needed for colorable UTXOs) ---
      const alicePage = await openPopup(context, extensionId);
      await new OnboardingPage(alicePage).completeImportOnboarding(aliceMnemonic, TEST_PASSWORD);
      const aliceDashboard = new DashboardPage(alicePage);
      await aliceDashboard.waitForDashboard(60000);

      await aliceDashboard.clickDeposit();
      const aliceDeposit = new DepositPage(alicePage);
      await aliceDeposit.waitForDeposit();
      await aliceDeposit.selectBitcoin();
      // A fresh import connects RGB on-chain on first use: until then the
      // route picker can only offer the other accounts, so pick it again.
      let aliceBtcAddress: string | null = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        await aliceDeposit.chooseAccountIfVisible("rgb");
        await aliceDeposit.waitForGeneratedAddress(60000);
        if ((await aliceDeposit.getGeneratedAddressLabel())?.includes("Bitcoin")) {
          aliceBtcAddress = await aliceDeposit.getGeneratedAddress();
          break;
        }
        await alicePage.waitForTimeout(10_000);
      }
      expect(aliceBtcAddress, "Alice should have a BTC receive address").toBeTruthy();

      await fundAddress(faucet, aliceBtcAddress!, FUND_AMOUNT_SATS);

      // Colorable-UTXO creation spends Alice's own CONFIRMED (spendable)
      // balance — wait for the deposit to confirm SDK-side, not just appear.
      aliceReader = await connectRgbL1(aliceMnemonic, "alice-reader", {
        evmChains: rgbL1EvmChains(),
      });
      await waitForBalance(
        async () => {
          await aliceReader!.refreshBalances();
          return (await aliceReader!.getBtcBalance()).confirmed;
        },
        FUND_AMOUNT_SATS,
        { timeoutMs: 480_000 },
      );

      // --- Alice: request the NEW RGB asset → colorable UTXOs → invoice ---
      // The popup's own balance sync is independent of the reader above.
      await aliceDashboard.returnToDashboard(4, 30000, TEST_PASSWORD);
      for (let i = 0; i < 4; i++) {
        await aliceDashboard.clickRefresh(5000);
      }
      await aliceDashboard.clickDeposit();
      await aliceDeposit.waitForDeposit();
      await aliceDeposit.selectNewRgbAsset();

      // Use the BLINDED (private) receive path: it spends one of Alice's own
      // colorable UTXOs as the receiving slot, so the faucet sends to a
      // `utxob:` recipient with no witness data — the mature RGB flow. (The
      // default Witness receive makes the SENDER create the output and
      // currently trips a rgb-lib-wasm serde bug on the witness amount_sat;
      // tracked separately.) Blinded therefore always needs a colorable UTXO,
      // so the CreateRgbUtxos modal is expected to appear below.
      const blinded = await aliceDeposit.enableBlindedReceive();
      expect(blinded, "RGB on-chain receive should expose the blinded-receive toggle").toBe(true);
      const created = await aliceDeposit.createColorableUtxosIfPrompted();
      console.log(`[spec] colorable-UTXO modal driven: ${created}`);
      await aliceDeposit.clickGenerateIfVisible();

      // UTXO creation broadcasts a tx; blinded receive can use it once the
      // wallet sees it — generous timeout for the auto-generate to land.
      const aliceInvoice = await aliceDeposit.waitForRgbInvoice(240_000);
      expect(aliceInvoice, "Alice should have a generated RGB invoice").toBeTruthy();
      // Sanity: it must be a parseable RGB invoice, not a BTC address.
      const decoded = decodeRgbInvoice(aliceInvoice!);
      expect(decoded.recipientId, "invoice should carry a recipient id").toBeTruthy();

      // --- Faucet mints the asset to Alice's invoice ---
      // With the EVM stub, hold the bridge lock back until Alice's popup shows
      // the mint waiting for it (anvil has no such switch: skip that check).
      const holdLock = await setEvmLocksRecorded(false).then(
        () => true,
        () => false,
      );
      await mintBfaToInvoice(faucet, {
        assetId,
        invoice: aliceInvoice!,
        amount: SEND_TO_ALICE_UNITS,
        beforeEnd: async () => {
          if (!holdLock) return;
          const waiting = alicePage.getByText("Verifying on the bridge").first();
          const refresh = alicePage.getByRole("button", { name: "Refresh status" }).first();
          const deadline = Date.now() + 240_000;
          while (!(await waiting.isVisible().catch(() => false)) && Date.now() < deadline) {
            await refresh.click({ timeout: 5_000 }).catch(() => undefined);
            await alicePage.waitForTimeout(5_000);
          }
          await expect(waiting, "Alice's request should wait for the bridge lock").toBeVisible();
          console.log("[spec] Alice's request shows the mint waiting for its bridge lock");
          await setEvmLocksRecorded(true);
        },
      });

      // Settle needs the consignment exchange + 1 confirmation (~30s blocks),
      // and it has to be observed through ALICE'S POPUP — not `aliceReader`.
      // The popup generated the blinded invoice, so the pending transfer and
      // the blinding secret live in the popup's own rgb-lib DB; a second
      // instance built from the same mnemonic has no such row, never fetches
      // the consignment, and reports 0 forever. (That is also what actually
      // has to work for a user: the wallet that asked for the funds is the
      // wallet that must show them.) The refresh loop inside is what drives
      // the consignment fetch.
      // The card appears while the transfer is still Pending; Withdraw needs
      // the units settled.
      const assetCard = await aliceDashboard.waitForAssetVisible(ticker, {
        timeoutMs: 600_000,
        password: TEST_PASSWORD,
        settled: true,
      });
      console.log(`[spec] Alice's popup lists the asset: ${assetCard.replace(/\s+/g, " ").trim()}`);
      expect(assetCard, "Alice's asset card should show the received units").toContain(
        String(SEND_TO_ALICE_UNITS),
      );

      // Baseline for the final assertion — captured NOW, after the outbound
      // settled but before the return leg exists, so the target below can't
      // race a transfer that already landed.
      await faucet.refreshBalances().catch(() => undefined);
      const faucetAssetBaseline = Number(
        ((await faucet.getAssetBalance(assetId).catch(() => null)) as any)?.spendable ?? 0,
      );

      // --- Alice sends units back to a faucet invoice via the real Withdraw ---
      const faucetInvoice = await faucet.createRgbInvoice({
        assetId,
        amount: SEND_BACK_UNITS,
      });
      const faucetInvoiceString = (faucetInvoice?.invoice ??
        faucetInvoice?.invoice_string ??
        faucetInvoice) as string;
      expect(
        typeof faucetInvoiceString === "string" && faucetInvoiceString.length > 0,
        "faucet should produce an RGB receive invoice",
      ).toBe(true);

      // The popup must see the settled asset before Withdraw enables.
      await aliceDashboard.returnToDashboard(4, 30000, TEST_PASSWORD);
      for (let i = 0; i < 6; i++) {
        await aliceDashboard.clickRefresh(5000);
      }
      await aliceDashboard.clickWithdraw();
      const aliceWithdraw = new WithdrawPage(alicePage);
      await aliceWithdraw.waitForWithdraw();
      await aliceWithdraw.enterDestination(faucetInvoiceString);
      // The invoice pins asset + amount, so the withdraw form should
      // auto-resolve both; Review enables once decoding lands.
      await aliceWithdraw.clickReviewPayment(60_000);
      await aliceWithdraw.clickConfirmAndSend();
      await aliceWithdraw.waitForSendSettled();

      // --- Faucet: confirm the units came back ---
      await waitForAssetBalance(faucet, assetId, faucetAssetBaseline + SEND_BACK_UNITS, {
        timeoutMs: 600_000,
      });

      // --- Alice sweeps her leftover BTC back (fund recovery) ---
      // Without this the whole FUND_AMOUNT_SATS is stranded in a discarded
      // single-use mnemonic every run, and the faucet drains at ~25k/run —
      // it went 128k → 27k in four runs before this existed. The other three
      // faucet suites all end with a sweep-back; this one used to not.
      //
      // Only Alice's PLAIN BTC comes back. The colorable UTXOs the modal
      // created (3 × 3,000 sats) carry RGB allocations — one still holds her
      // remaining units — so those sats cannot move without also moving the
      // asset. 10,000 is what is reliably left of the 25,000 as uncolored
      // BTC after UTXO creation and two on-chain fees; a fixed amount keeps
      // this deterministic, and Max is unusable anyway (it fills 100% of the
      // balance and the tx then needs balance+fee, so it always fails).
      const faucetBtcBaseline = (await faucet.getBtcBalance()).total;
      const faucetAddress = (await faucet.getReceiveAddress()).address;

      await aliceDashboard.returnToDashboard(4, 30000, TEST_PASSWORD);
      for (let i = 0; i < 6; i++) {
        await aliceDashboard.clickRefresh(5000);
      }
      await aliceDashboard.clickWithdraw();
      await aliceWithdraw.waitForWithdraw();
      await aliceWithdraw.enterDestination(faucetAddress);
      await aliceWithdraw.fillAmount(SWEEP_TO_FAUCET_SATS);
      await aliceWithdraw.clickReviewPayment(60_000);
      await aliceWithdraw.clickConfirmAndSend();
      await aliceWithdraw.waitForSendSettled();

      // Assert the recovery actually landed rather than trusting the UI's
      // "sent" state — a silently broken sweep is exactly how the faucet
      // drained unnoticed in the first place. Allow 2,000 sats of fee slack.
      await waitForBalance(
        async () => {
          await faucet.refreshBalances();
          return (await faucet.getBtcBalance()).total;
        },
        faucetBtcBaseline + SWEEP_TO_FAUCET_SATS - 2_000,
        { timeoutMs: 480_000 },
      );
    } finally {
      await safeDisconnect(aliceReader);
      await returnLeftoverBtc(aliceMnemonic, "alice", faucet);
      await safeDisconnect(faucet);
    }
  });
});
