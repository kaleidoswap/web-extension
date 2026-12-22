/**
 * Bidirectional BTC Lightning payments between two real RLN nodes, with both
 * invoice creation and payment driven through real extension popups.
 *
 * Primary creates an amount-bound BOLT11 and Counterparty pays it. Then
 * Counterparty creates a second invoice and Primary pays it. Equal principal
 * in both directions is the protocol-permitted cleanup; only routing fees
 * remain. Each leg proves settled node history, balance deltas and visible
 * Activity on both the receiver and payer.
 */

import type { Page } from "@playwright/test";

import { test, expect, launchSecondaryExtensionContext } from "../fixtures/extension";
import { DepositPage } from "../helpers/page-objects/deposit";
import { WithdrawPage } from "../helpers/page-objects/withdraw";
import { generateFreshMnemonic } from "./helpers/faucet";
import { importWalletPopup, type PopupWallet } from "./helpers/popup-faucet";
import { resolveRlnLightningPopupConfig } from "./helpers/live-config";
import {
  assertActivitySearch,
  assertDistinctRlnNodePubkeys,
  connectRlnThroughSettings,
  isRlnPaymentSettled,
  readRlnLightningBalance,
  readRlnPayments,
  sendExtensionMessage,
  waitForAdapterState,
  withCleanupAfterPrimarySettlement,
} from "./helpers/live-popup";
import { TEST_PASSWORD } from "./helpers/_helpers";

// Node endpoints and auth are entered through Settings. Keep them out of all
// browser recordings while retaining the HTML/JUnit result artifacts.
test.describe.configure({ retries: 0 });
test.use({ trace: "off", screenshot: "off", video: "off" });

const config = resolveRlnLightningPopupConfig(process.env);

async function createInvoice(wallet: PopupWallet, amountSats: number): Promise<string> {
  await wallet.dashboard.returnToDashboard(8, 60_000, TEST_PASSWORD);
  await wallet.dashboard.clickDeposit();
  const deposit = new DepositPage(wallet.page);
  await deposit.waitForDeposit();
  await deposit.selectBitcoin();
  return deposit.createRlnLightningInvoice(amountSats);
}

async function payInvoice(wallet: PopupWallet, invoice: string): Promise<void> {
  await wallet.dashboard.returnToDashboard(8, 60_000, TEST_PASSWORD);
  await wallet.dashboard.clickRefresh(3_000);
  await wallet.dashboard.clickWithdraw();
  const withdraw = new WithdrawPage(wallet.page);
  await withdraw.waitForWithdraw();
  await withdraw.enterDestination(invoice);
  await wallet.page
    .locator('[data-testid="withdraw-detected-network"]')
    .waitFor({ state: "visible", timeout: 30_000 });
  await withdraw.chooseRlnRoute();
  await withdraw.clickReviewPayment(60_000);
  await withdraw.clickConfirmAndSend();
  await withdraw.waitForSendSettled(180_000);
}

async function decodePaymentHash(page: Page, invoice: string): Promise<string> {
  const decoded = await sendExtensionMessage<{
    paymentHash?: string;
    payment_hash?: string;
    amount?: number;
    amountMsat?: number;
    amount_msat?: number;
  }>(page, "DECODE_INVOICE", { invoice, protocol: "RGB_LN" });
  const paymentHash = decoded.paymentHash ?? decoded.payment_hash ?? "";
  if (!paymentHash) throw new Error("RLN decoded the BOLT11 without a payment hash.");
  const decodedSats = Math.floor(
    Number(decoded.amountMsat ?? decoded.amount_msat ?? 0) / 1000 || Number(decoded.amount ?? 0),
  );
  expect(decodedSats, "popup-created BOLT11 must encode the requested amount").toBe(
    config.enabled ? config.amountSats : 0,
  );
  return paymentHash;
}

async function assertSettledLeg(params: {
  receiver: PopupWallet;
  payer: PopupWallet;
  paymentHash: string;
  receiverBefore: number;
  payerBefore: number;
  amountSats: number;
  timeoutMs: number;
  onSettled?: () => void;
}): Promise<{ receiverAfter: number; payerAfter: number }> {
  const { receiver, payer, paymentHash, amountSats, timeoutMs } = params;
  const [receiverPayments, payerPayments] = await Promise.all([
    waitForAdapterState(
      () => readRlnPayments(receiver.page),
      (payments) =>
        payments.some(
          (payment) =>
            payment.payment_hash === paymentHash &&
            payment.inbound &&
            isRlnPaymentSettled(payment.status),
        ),
      { label: "receiver-side settled RLN payment", timeoutMs },
    ),
    waitForAdapterState(
      () => readRlnPayments(payer.page),
      (payments) =>
        payments.some(
          (payment) =>
            payment.payment_hash === paymentHash &&
            !payment.inbound &&
            isRlnPaymentSettled(payment.status),
        ),
      { label: "payer-side settled RLN payment", timeoutMs },
    ),
  ]);
  const received = receiverPayments.find(
    (payment) => payment.payment_hash === paymentHash && payment.inbound,
  )!;
  const sent = payerPayments.find(
    (payment) => payment.payment_hash === paymentHash && !payment.inbound,
  )!;
  params.onSettled?.();
  expect(Math.floor(Number(received.amt_msat ?? 0) / 1000)).toBe(amountSats);
  expect(Math.floor(Number(sent.amt_msat ?? 0) / 1000)).toBe(amountSats);

  const [receiverAfter, payerAfter] = await Promise.all([
    waitForAdapterState(
      () => readRlnLightningBalance(receiver.page),
      (balance) => balance >= params.receiverBefore + amountSats,
      { label: "receiver Lightning balance increase", timeoutMs },
    ),
    waitForAdapterState(
      () => readRlnLightningBalance(payer.page),
      (balance) => balance <= params.payerBefore - amountSats,
      { label: "payer Lightning balance decrease", timeoutMs },
    ),
  ]);
  expect(receiverAfter).toBeGreaterThanOrEqual(params.receiverBefore + amountSats);
  expect(payerAfter).toBeLessThanOrEqual(params.payerBefore - amountSats);
  return { receiverAfter, payerAfter };
}

async function assertPaymentActivity(
  wallet: PopupWallet,
  paymentHash: string,
  direction: "Received" | "Sent",
): Promise<void> {
  await wallet.dashboard.returnToDashboard(8, 60_000, TEST_PASSWORD);
  await wallet.dashboard.goToActivityTab();
  await assertActivitySearch(wallet.page, paymentHash, [direction, "sats"]);
}

test.describe("RLN Lightning — two real popup counterparties", () => {
  test.skip(!config.enabled, config.enabled ? "" : config.skipReason);

  test("creates and pays amount-bound invoices in both directions", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(20 * 60_000);
    if (!config.enabled) return;

    let counterpartyContext:
      | Awaited<ReturnType<typeof launchSecondaryExtensionContext>>["context"]
      | undefined;
    try {
      const primary = await importWalletPopup(
        context,
        extensionId,
        generateFreshMnemonic(),
        TEST_PASSWORD,
      );
      await connectRlnThroughSettings(primary.page, primary.dashboard, {
        nodeUrl: process.env.RLN_PRIMARY_NODE_URL!,
        makerUrl: process.env.RLN_MAKER_URL,
        biscuit: process.env.RLN_PRIMARY_BISCUIT,
      });

      const launched = await launchSecondaryExtensionContext();
      counterpartyContext = launched.context;
      const counterparty = await importWalletPopup(
        launched.context,
        launched.extensionId,
        generateFreshMnemonic(),
        TEST_PASSWORD,
      );
      await connectRlnThroughSettings(counterparty.page, counterparty.dashboard, {
        nodeUrl: process.env.RLN_COUNTERPARTY_NODE_URL!,
        makerUrl: process.env.RLN_MAKER_URL,
        biscuit: process.env.RLN_COUNTERPARTY_BISCUIT,
      });

      const preflight = async (name: string, page: Page): Promise<string> => {
        const info = await sendExtensionMessage<{ pubkey?: string }>(page, "GET_NODE_INFO", {
          protocol: "RGB_LN",
        });
        expect(info.pubkey, `${name} RLN is reachable but has no node pubkey`).toBeTruthy();
        const channels = await sendExtensionMessage<
          Array<Record<string, string | number | boolean | undefined>>
        >(page, "LIST_CHANNELS", { protocol: "RGB_LN" });
        const usable = channels.filter(
          (channel) => channel.ready !== false && channel.is_usable !== false,
        );
        expect(usable.length, `${name} RLN has no usable Lightning channel`).toBeGreaterThan(0);
        const outboundMsat = usable.reduce(
          (sum, channel) =>
            sum +
            Number(
              channel.next_outbound_htlc_limit_msat ??
                channel.outbound_balance_msat ??
                channel.local_balance_msat ??
                0,
            ),
          0,
        );
        const inboundMsat = usable.reduce(
          (sum, channel) =>
            sum + Number(channel.inbound_balance_msat ?? channel.remote_balance_msat ?? 0),
          0,
        );
        expect(
          outboundMsat,
          `${name} RLN has insufficient outbound Lightning liquidity`,
        ).toBeGreaterThan(config.amountSats * 1000);
        expect(inboundMsat, `${name} RLN has no inbound Lightning liquidity`).toBeGreaterThan(
          config.amountSats * 1000,
        );
        return info.pubkey!;
      };
      const [primaryPubkey, counterpartyPubkey] = await Promise.all([
        preflight("Primary", primary.page),
        preflight("Counterparty", counterparty.page),
      ]);
      assertDistinctRlnNodePubkeys(primaryPubkey, counterpartyPubkey);

      const [primaryBefore, counterpartyBefore] = await Promise.all([
        readRlnLightningBalance(primary.page),
        readRlnLightningBalance(counterparty.page),
      ]);

      let legOne: Awaited<ReturnType<typeof assertSettledLeg>> | undefined;

      await withCleanupAfterPrimarySettlement(
        async (markPrimarySettled) => {
          // Leg 1: Primary popup creates; actual Counterparty popup pays.
          const primaryInvoice = await createInvoice(primary, config.amountSats);
          const primaryPaymentHash = await decodePaymentHash(primary.page, primaryInvoice);
          await payInvoice(counterparty, primaryInvoice);
          legOne = await assertSettledLeg({
            receiver: primary,
            payer: counterparty,
            paymentHash: primaryPaymentHash,
            receiverBefore: primaryBefore,
            payerBefore: counterpartyBefore,
            amountSats: config.amountSats,
            timeoutMs: config.settlementTimeoutMs,
            onSettled: markPrimarySettled,
          });
          await assertPaymentActivity(primary, primaryPaymentHash, "Received");
          await assertPaymentActivity(counterparty, primaryPaymentHash, "Sent");
        },
        async () => {
          const cleanupBaseline =
            legOne ??
            (await Promise.all([
              readRlnLightningBalance(primary.page),
              readRlnLightningBalance(counterparty.page),
            ]).then(([receiverAfter, payerAfter]) => ({ receiverAfter, payerAfter })));

          if (!cleanupBaseline) throw new Error("Missing settled balances for cleanup");

          // Leg 2: reverse the same principal through a newly created invoice.
          const counterpartyInvoice = await createInvoice(counterparty, config.amountSats);
          const counterpartyPaymentHash = await decodePaymentHash(
            counterparty.page,
            counterpartyInvoice,
          );
          await payInvoice(primary, counterpartyInvoice);
          await assertSettledLeg({
            receiver: counterparty,
            payer: primary,
            paymentHash: counterpartyPaymentHash,
            receiverBefore: cleanupBaseline.payerAfter,
            payerBefore: cleanupBaseline.receiverAfter,
            amountSats: config.amountSats,
            timeoutMs: config.settlementTimeoutMs,
          });
          await assertPaymentActivity(counterparty, counterpartyPaymentHash, "Received");
          await assertPaymentActivity(primary, counterpartyPaymentHash, "Sent");
        },
      );
    } finally {
      await counterpartyContext?.close().catch(() => undefined);
    }
  });
});
