/**
 * Live Liquid (testnet, L-BTC) deposit → withdraw → history flow, driven
 * through the real extension popup. See tests/integration-e2e/README.md.
 *
 * Same faucet-wallet model as rgb-l1-deposit-withdraw.spec.ts: a persistent,
 * pre-funded faucet wallet (FAUCET_MNEMONIC_B64) funds a fresh, single-use
 * Alice mnemonic; Alice deposits (via the real Deposit screen, selecting the
 * Liquid destination chip), withdraws to a fresh Bob (P2P, via the real
 * Withdraw screen), and Bob withdraws everything back to the faucet's own
 * address — the final withdraw IS the fund-recovery step.
 */

import { test, expect, openPopup, launchSecondaryExtensionContext } from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import { DepositPage } from "../helpers/page-objects/deposit";
import { WithdrawPage } from "../helpers/page-objects/withdraw";
import {
  connectLiquid,
  generateFreshMnemonic,
  fundAddress,
  waitForBalance,
  safeDisconnect,
} from "./helpers/faucet";
import { isIntegrationEnabled, resolveFaucetMnemonic, TEST_PASSWORD } from "./helpers/_helpers";

const integrationEnabled = isIntegrationEnabled("LIQUID_INTEGRATION");

test.describe("Liquid (testnet) — deposit / withdraw / history", () => {
  test.skip(
    !integrationEnabled,
    "LIQUID_INTEGRATION is not set to true — see tests/integration-e2e/README.md",
  );

  // "Max" fills 100% of the available balance, but the tx then needs
  // balance+fee — it always fails "Insufficient bitcoin funds" by exactly
  // the fee amount (observed on RGB-L1; treated as a general precaution
  // here too), regardless of how much is funded. Send specific amounts with
  // headroom instead of using Max.
  //
  // Kept deliberately small: a run that dies between funding Alice and the
  // final sweep-back permanently leaks the funded amount (fresh mnemonics are
  // discarded), so smaller amounts cap the faucet drain per failed run.
  // Liquid fees are tiny (~0.1 sat/vB, tens of sats per tx) — the 2-3k
  // per-hop headroom is already generous.
  const FUND_AMOUNT_SATS = 15_000;
  const SEND_TO_BOB_SATS = 12_000;
  const SEND_TO_FAUCET_SATS = 9_000;

  test("faucet funds Alice → Alice deposits & withdraws to Bob → Bob withdraws back to faucet", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(20 * 60_000);

    const faucetMnemonic = resolveFaucetMnemonic("liquid");
    const faucet = await connectLiquid(faucetMnemonic);
    let bobContext:
      | Awaited<ReturnType<typeof launchSecondaryExtensionContext>>["context"]
      | undefined;

    try {
      const faucetBalanceBefore = await faucet.getBtcBalance();
      expect(
        faucetBalanceBefore.total,
        "Liquid faucet wallet needs a confirmed testnet L-BTC balance — see tests/integration-e2e/README.md",
      ).toBeGreaterThan(FUND_AMOUNT_SATS * 2);

      const aliceMnemonic = generateFreshMnemonic();
      const bobMnemonic = generateFreshMnemonic();

      // --- Alice: import, deposit via the Liquid destination chip ---
      const alicePage = await openPopup(context, extensionId);
      await new OnboardingPage(alicePage).completeImportOnboarding(aliceMnemonic, TEST_PASSWORD);

      const aliceDashboard = new DashboardPage(alicePage);
      await aliceDashboard.waitForDashboard(60000);
      await aliceDashboard.clickDeposit();

      // Liquid's own auto-connect (background, on unlock) can still be in
      // flight when the popup first renders — the destination chip only
      // shows once `isConnected.LIQUID` flips true. Give it a moment before
      // opening Deposit rather than racing it.
      await alicePage.waitForTimeout(5000);

      const aliceDeposit = new DepositPage(alicePage);
      await aliceDeposit.waitForDeposit();
      await aliceDeposit.selectBitcoin();
      let pickedLiquid = await aliceDeposit.chooseAccountIfVisible("liquid");
      if (!pickedLiquid) {
        // Same race, worst case — Liquid still connecting. Back out to the
        // dashboard, wait longer, and retry once.
        await aliceDashboard.returnToDashboard(4, 30000, TEST_PASSWORD);
        await alicePage.waitForTimeout(15000);
        await aliceDashboard.clickDeposit();
        await aliceDeposit.waitForDeposit();
        await aliceDeposit.selectBitcoin();
        pickedLiquid = await aliceDeposit.chooseAccountIfVisible("liquid");
      }
      expect(
        pickedLiquid,
        "Liquid destination chip should be selectable on the BTC receive screen",
      ).toBe(true);
      // Generous timeout: switching to Liquid establishes that connection for
      // the first time for this wallet (lwk_wasm cold-start + a network sync
      // against the configured esplora/waterfalls endpoint) — noticeably
      // slower than an already-connected account.
      await aliceDeposit.waitForGeneratedAddress(60000);
      const aliceAddress = await aliceDeposit.getGeneratedAddress();
      expect(aliceAddress, "Alice should have a generated Liquid receive address").toBeTruthy();
      // Both RGB-L1 and Liquid addresses render under the same "onchain"
      // network category (deposit-execution.ts's own comment), so the
      // address VALUE/prefix can't tell them apart — only the row's label
      // ("BTC Address" vs "Liquid Address") can. Regression guard for a real
      // bug that was here: switching to the Liquid chip didn't reset
      // addressRef (use-deposit-generation.ts's reset effect only depended
      // on `network`, but Liquid reuses the "onchain" network key, so it
      // never actually changed) — the previous account's address stayed
      // displayed. Fixed by adding `btcSelectedAccount` to that effect's
      // dependency array.
      const addressLabel = await aliceDeposit.getGeneratedAddressLabel();
      expect(
        addressLabel,
        `Expected the Liquid receive address ("Liquid Address" label), got "${addressLabel}"`,
      ).toContain("Liquid");

      await fundAddress(faucet, aliceAddress!, FUND_AMOUNT_SATS);

      const aliceReader = await connectLiquid(aliceMnemonic);
      await waitForBalance(async () => {
        await aliceReader.refreshBalances();
        return (await aliceReader.getBtcBalance()).total;
      }, FUND_AMOUNT_SATS);
      await safeDisconnect(aliceReader);

      // History: the Activity tab should be reachable. Navigate back rather
      // than reload() — a reload resumes whatever view was open (nav state
      // persists), it does not reset to the dashboard. The password enables
      // dead-popup recovery: the balance-wait above can idle the popup long
      // enough for Chrome to terminate the MV3 service worker (blank popup).
      await aliceDashboard.returnToDashboard(4, 30000, TEST_PASSWORD);
      await aliceDashboard.goToActivityTab();
      await alicePage.waitForTimeout(1000);

      // --- Bob: import, get a Liquid receive address ---
      // A genuinely separate browser profile/extension instance — a second
      // popup in Alice's own context would just reopen Alice's wallet, since
      // chrome.storage.local is shared per extension install, not per tab.
      const bob = await launchSecondaryExtensionContext();
      bobContext = bob.context;
      const bobPage = await openPopup(bob.context, bob.extensionId);
      await new OnboardingPage(bobPage).completeImportOnboarding(bobMnemonic, TEST_PASSWORD);
      const bobDashboard = new DashboardPage(bobPage);
      await bobDashboard.waitForDashboard(60000);
      // Same auto-connect race as Alice's flow above: the Liquid destination
      // chip only shows once Bob's own Liquid connect finishes, and a fresh
      // wallet's first connect (lwk cold-start + full Esplora scan) takes
      // ~15s+. If the chip is missed here, the deposit screen silently falls
      // back to the default BTC (RGB-L1) account and Bob's "Liquid" address is
      // actually a Bitcoin one — Alice's withdraw then routes RGB-on-chain
      // where she holds 0 sats. Settle + retry + ASSERT, exactly like Alice.
      await bobPage.waitForTimeout(5000);
      await bobDashboard.clickDeposit();
      const bobDeposit = new DepositPage(bobPage);
      await bobDeposit.waitForDeposit();
      await bobDeposit.selectBitcoin();
      let bobPickedLiquid = await bobDeposit.chooseAccountIfVisible("liquid");
      if (!bobPickedLiquid) {
        await bobDashboard.returnToDashboard(4, 30000, TEST_PASSWORD);
        await bobPage.waitForTimeout(15000);
        await bobDashboard.clickDeposit();
        await bobDeposit.waitForDeposit();
        await bobDeposit.selectBitcoin();
        bobPickedLiquid = await bobDeposit.chooseAccountIfVisible("liquid");
      }
      expect(
        bobPickedLiquid,
        "Liquid destination chip should be selectable on Bob's BTC receive screen",
      ).toBe(true);
      await bobDeposit.waitForGeneratedAddress(60000);
      const bobAddress = await bobDeposit.getGeneratedAddress();
      expect(bobAddress, "Bob should have a generated Liquid receive address").toBeTruthy();
      const bobAddressLabel = await bobDeposit.getGeneratedAddressLabel();
      expect(
        bobAddressLabel,
        `Expected Bob's Liquid receive address ("Liquid Address" label), got "${bobAddressLabel}"`,
      ).toContain("Liquid");

      // --- Alice: withdraw everything to Bob (real Withdraw UI) ---
      // The popup's own Liquid connection has independent sync state from
      // the SDK reader above that already confirmed the deposit on-chain —
      // force a refresh (and retry) until the popup itself sees the funds,
      // or Withdraw's "avail." shows 0 and Review Payment stays disabled.
      await aliceDashboard.returnToDashboard(4, 30000, TEST_PASSWORD);
      for (let i = 0; i < 6; i++) {
        await aliceDashboard.clickRefresh(5000);
      }
      await aliceDashboard.clickWithdraw();
      const aliceWithdraw = new WithdrawPage(alicePage);
      await aliceWithdraw.waitForWithdraw();
      await aliceWithdraw.enterDestination(bobAddress!);
      await aliceWithdraw.fillAmount(SEND_TO_BOB_SATS);
      await aliceWithdraw.clickReviewPayment();
      await aliceWithdraw.clickConfirmAndSend();
      await aliceWithdraw.waitForSendSettled();

      // --- Bob: confirm receipt, withdraw everything back to the faucet ---
      const bobReader = await connectLiquid(bobMnemonic);
      await waitForBalance(
        async () => {
          await bobReader.refreshBalances();
          return (await bobReader.getBtcBalance()).total;
        },
        SEND_TO_BOB_SATS,
        { timeoutMs: 480_000 },
      );
      await safeDisconnect(bobReader);

      const faucetAddress = (await faucet.getReceiveAddress()).address;

      // Bob's popup idled through the whole ~min+ balance-wait above — same
      // SW-termination hazard, same recovery.
      await bobDashboard.returnToDashboard(4, 30000, TEST_PASSWORD);
      for (let i = 0; i < 6; i++) {
        await bobDashboard.clickRefresh(5000);
      }
      await bobDashboard.clickWithdraw();
      const bobWithdraw = new WithdrawPage(bobPage);
      await bobWithdraw.waitForWithdraw();
      await bobWithdraw.enterDestination(faucetAddress);
      await bobWithdraw.fillAmount(SEND_TO_FAUCET_SATS);
      await bobWithdraw.clickReviewPayment();
      await bobWithdraw.clickConfirmAndSend();
      await bobWithdraw.waitForSendSettled();

      // The sweep-back settles: faucet recovers SEND_TO_FAUCET_SATS minus
      // fees (the gap between FUND_AMOUNT_SATS and SEND_TO_FAUCET_SATS is
      // the deliberate per-hop fee headroom, not returned by design).
      await waitForBalance(
        async () => {
          await faucet.refreshBalances();
          return (await faucet.getBtcBalance()).total;
        },
        faucetBalanceBefore.total - (FUND_AMOUNT_SATS - SEND_TO_FAUCET_SATS) - 2_000,
        { timeoutMs: 480_000 },
      );
    } finally {
      await safeDisconnect(faucet);
      await bobContext?.close().catch(() => undefined);
    }
  });
});
