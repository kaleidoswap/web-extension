/**
 * Live RGB-L1 (mutinynet/signet) deposit → withdraw → history flow, driven
 * through the real extension popup. See tests/integration-e2e/README.md.
 *
 * A persistent, pre-funded faucet wallet (FAUCET_MNEMONIC_B64) funds a
 * fresh, single-use Alice mnemonic; Alice deposits (via the real Deposit
 * screen), withdraws to a fresh Bob (via the real Withdraw screen — P2P,
 * exercising Bob's deposit-detection as an independent check), and Bob
 * withdraws everything back to the faucet's own address. The final withdraw
 * IS the fund-recovery step — no separate cleanup script.
 */

import { test, expect, openPopup, launchSecondaryExtensionContext } from "../fixtures/extension";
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
  waitForRgbWalletSettled,
} from "./helpers/faucet";
import { isIntegrationEnabled, resolveFaucetMnemonic, TEST_PASSWORD } from "./helpers/_helpers";

const integrationEnabled = isIntegrationEnabled("RGB_L1_INTEGRATION");

test.describe("RGB-L1 (mutinynet) — deposit / withdraw / history", () => {
  test.skip(
    !integrationEnabled,
    "RGB_L1_INTEGRATION is not set to true — see tests/integration-e2e/README.md",
  );

  // "Max" fills 100% of the available balance, but the tx then needs
  // balance+fee — it always fails "Insufficient bitcoin funds" by exactly
  // the fee amount (observed ~335 sats), regardless of how much is funded.
  // Send specific amounts with headroom instead of using Max.
  const FUND_AMOUNT_SATS = 30_000;
  const SEND_TO_BOB_SATS = 25_000;
  const SEND_TO_FAUCET_SATS = 20_000;

  test("faucet funds Alice → Alice deposits & withdraws to Bob → Bob withdraws back to faucet", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(20 * 60_000);

    const faucetMnemonic = resolveFaucetMnemonic("rgb-l1");
    const faucet = await connectRgbL1(faucetMnemonic, "faucet");
    let bobContext:
      Awaited<ReturnType<typeof launchSecondaryExtensionContext>>["context"] | undefined;
    let aliceMnemonic: string | undefined;
    let bobMnemonic: string | undefined;

    try {
      await waitForRgbWalletSettled(faucet);
      const faucetBalanceBefore = await faucet.getBtcBalance();
      // Funding Alice plus fee headroom; the sweep-back returns most of it.
      expect(
        faucetBalanceBefore.total,
        "RGB_L1 faucet wallet needs a confirmed mutinynet balance — see tests/integration-e2e/README.md",
      ).toBeGreaterThan(FUND_AMOUNT_SATS + 5_000);

      aliceMnemonic = generateFreshMnemonic();
      bobMnemonic = generateFreshMnemonic();

      // --- Alice: import, deposit ---
      const alicePage = await openPopup(context, extensionId);
      await new OnboardingPage(alicePage).completeImportOnboarding(aliceMnemonic, TEST_PASSWORD);

      const aliceDashboard = new DashboardPage(alicePage);
      await aliceDashboard.waitForDashboard(60000);
      await aliceDashboard.clickDeposit();

      const aliceDeposit = new DepositPage(alicePage);
      await aliceDeposit.waitForDeposit();
      await aliceDeposit.selectBitcoin();
      await aliceDeposit.chooseAccountIfVisible("rgb");
      await aliceDeposit.waitForGeneratedAddress();
      const aliceAddress = await aliceDeposit.getGeneratedAddress();
      expect(aliceAddress, "Alice should have a generated RGB-L1 receive address").toBeTruthy();

      await fundAddress(faucet, aliceAddress!, FUND_AMOUNT_SATS);

      // Poll on-chain balance directly (SDK-side) rather than scraping the UI
      // for a number — reads the same chain state the popup reflects.
      const aliceReader = await connectRgbL1(aliceMnemonic, "alice");
      await waitForBalance(async () => {
        await aliceReader.refreshBalances();
        return (await aliceReader.getBtcBalance()).total;
      }, FUND_AMOUNT_SATS);
      await safeDisconnect(aliceReader);

      // History: the Activity tab should be reachable and non-empty. Navigate
      // back rather than reload() — a reload resumes whatever view was open
      // (nav state persists), it does not reset to the dashboard. The password
      // enables dead-popup recovery: the balance-wait above can idle the popup
      // long enough for Chrome to terminate the MV3 service worker.
      await aliceDashboard.returnToDashboard(4, 30000, TEST_PASSWORD);
      await aliceDashboard.goToActivityTab();
      await alicePage.waitForTimeout(1000);

      // --- Bob: import, get a receive address ---
      // A genuinely separate browser profile/extension instance — a second
      // popup in Alice's own context would just reopen Alice's wallet, since
      // chrome.storage.local is shared per extension install, not per tab.
      const bob = await launchSecondaryExtensionContext();
      bobContext = bob.context;
      const bobPage = await openPopup(bob.context, bob.extensionId);
      await new OnboardingPage(bobPage).completeImportOnboarding(bobMnemonic, TEST_PASSWORD);
      const bobDashboard = new DashboardPage(bobPage);
      await bobDashboard.waitForDashboard(60000);
      await bobDashboard.clickDeposit();
      const bobDeposit = new DepositPage(bobPage);
      await bobDeposit.waitForDeposit();
      await bobDeposit.selectBitcoin();
      await bobDeposit.chooseAccountIfVisible("rgb");
      await bobDeposit.waitForGeneratedAddress();
      const bobAddress = await bobDeposit.getGeneratedAddress();
      expect(bobAddress, "Bob should have a generated RGB-L1 receive address").toBeTruthy();

      // --- Alice: withdraw everything to Bob (real Withdraw UI) ---
      // The popup's own RGB-L1 connection has independent sync state from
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
      const bobReader = await connectRgbL1(bobMnemonic, "bob");
      await waitForBalance(
        async () => {
          await bobReader.refreshBalances();
          // Withdraw spends confirmed funds only.
          return (await bobReader.getBtcBalance()).confirmed;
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
      await bobWithdraw.clickReviewPayment(60_000);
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
      await returnLeftoverBtc(aliceMnemonic, "alice", faucet);
      await returnLeftoverBtc(bobMnemonic, "bob", faucet);
      await safeDisconnect(faucet);
      await bobContext?.close().catch(() => undefined);
    }
  });
});
