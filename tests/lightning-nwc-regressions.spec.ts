import { DepositPage } from "./helpers/page-objects/deposit";
import type { BrowserContext, Page } from "@playwright/test";

import { expect, openPopup, test } from "./fixtures/extension";
import {
  LIGHTNING_TEST_PAYMENT_HASH,
  lightningBolt11Fixture,
} from "./unit/fixtures/lightning-bolt11";

type LookupMode = "paid" | "unpaid" | "reject-once" | "unknown-once";

async function seedUnlockedPopup(context: BrowserContext, storage: Record<string, unknown> = {}) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async (items) => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
      betaAckAt: Date.now(),
      popupUiState: JSON.stringify({
        onboardingStep: "welcome",
        lastUnlockedView: "dashboard",
        dashboardTab: "assets",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: null,
        selectedAssetId: null,
        selectedAsset: null,
      }),
      ...items,
    });
  }, storage);
}

async function openNwcPopup(
  context: BrowserContext,
  extensionId: string,
  options: { lookupMode?: LookupMode; historyComplete?: boolean; bitcoinUnit?: string } = {},
): Promise<Page> {
  await seedUnlockedPopup(context, options.bitcoinUnit ? { bitcoinUnit: options.bitcoinUnit } : {});
  const bolt11 = lightningBolt11Fixture();
  const lookupMode = options.lookupMode ?? "paid";
  const historyComplete = options.historyComplete ?? true;

  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript(
        ({ invoice, paymentHash, invoiceLookupMode, complete }) => {
          const original = chrome.runtime.sendMessage.bind(chrome.runtime);
          const walletState = {
            walletStatus: "connected",
            protocols: {
              spark: "connected",
              arkade: "unconfigured",
              rgb: "unconfigured",
              rgbL1: "unconfigured",
              liquid: "unconfigured",
            },
            rgbConfigured: false,
            rgbL1Configured: false,
            liquidConfigured: false,
            activeProtocol: "SPARK",
          };
          const status = {
            configured: true,
            connected: true,
            selectedConnected: true,
            selectedNode: "nwc",
            selectionIssue: null,
            rlnConfigured: false,
            nwcConfigured: true,
            network: "regtest",
            capabilities: ["createInvoice", "lookupInvoice", "payInvoice"],
          };
          let lookupAttempts = 0;

          chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
            const request = message as { action?: string };
            const callback = args.find(
              (argument): argument is (response: unknown) => void => typeof argument === "function",
            );
            const reply = (response: unknown) => {
              queueMicrotask(() => callback?.(response));
              return undefined;
            };

            if (request.action === "GET_WALLET_STATE") return reply(walletState);
            if (request.action === "LIGHTNING_NWC_STATUS") return reply(status);
            if (request.action === "LIGHTNING_NWC_GET_BALANCE") {
              return reply({ balanceMsat: "2996059000", balanceSats: "2996059" });
            }
            if (request.action === "LIGHTNING_NWC_CREATE_INVOICE") {
              return reply({
                bolt11: invoice,
                paymentHash,
                amountMsat: "21000",
                amountSats: "21",
                status: "unpaid",
                createdAtUnixSeconds: 1_700_000_000,
                expiresAtUnixSeconds: 1_700_003_600,
              });
            }
            if (request.action === "LIGHTNING_NWC_LOOKUP_INVOICE") {
              lookupAttempts += 1;
              if (invoiceLookupMode === "reject-once" && lookupAttempts === 1) {
                return reply({ error: "Temporary Lightning status read failure" });
              }
              if (invoiceLookupMode === "unknown-once" && lookupAttempts === 1) {
                return reply({
                  paymentHash,
                  amountMsat: "21000",
                  amountSats: "21",
                  status: "unknown",
                  createdAtUnixSeconds: 1_700_000_000,
                  expiresAtUnixSeconds: 1_700_003_600,
                });
              }
              const lookupStatus = invoiceLookupMode === "unpaid" ? "unpaid" : "paid";
              return reply({
                paymentHash,
                amountMsat: "21000",
                amountSats: "21",
                status: lookupStatus,
                createdAtUnixSeconds: 1_700_000_000,
                expiresAtUnixSeconds: 1_700_003_600,
                ...(lookupStatus === "paid" ? { settledAtUnixSeconds: 1_700_000_100 } : {}),
              });
            }
            if (request.action === "LIGHTNING_NWC_LIST_HISTORY") {
              return reply({ supported: true, complete, items: [] });
            }
            if (request.action === "DECODE_INVOICE") {
              return reply({
                payment_hash: paymentHash,
                amount_msat: 21_000,
                amount: 21,
                expires_at: 1_800_000_000,
                destination: "",
              });
            }
            if (request.action === "GET_ONCHAIN_BALANCE") {
              return reply({ confirmed: 0, unconfirmed: 0, total: 0 });
            }
            if (request.action === "GET_NODE_INFO") return reply({});
            if (request.action === "LIST_CHANNELS") return reply({ channels: [] });
            if (request.action === "LIST_ALL_ASSETS" || request.action === "LIST_ASSETS") {
              return reply([]);
            }
            if (request.action === "ESTIMATE_FEE") {
              return reply({ slow: 1, normal: 3, fast: 6 });
            }
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
            if (request.action === "LIST_SPARK_TRANSFERS") return reply({ transfers: [] });
            if (request.action === "LIST_ARKADE_TRANSACTIONS") return reply({ transactions: [] });
            return Reflect.apply(original, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        },
        {
          invoice: bolt11,
          paymentHash: LIGHTNING_TEST_PAYMENT_HASH,
          invoiceLookupMode: lookupMode,
          complete: historyComplete,
        },
      );
    },
  });

  await page.setViewportSize({ width: 400, height: 800 });
  await expect(page.getByTestId("bottom-nav-dashboard")).toBeVisible({ timeout: 15_000 });
  return page;
}

async function openLightningDeposit(page: Page) {
  await page.getByTestId("dashboard-action-deposit").click();
  await page.getByTestId("deposit-asset-btc").click();
  await page.getByTestId("deposit-provider-lightning").click();
  await expect(page.getByTestId("lightning-nwc-deposit-form")).toBeVisible();
}

test.describe("Lightning rendered regressions", () => {
  test("enables review from the selected NWC balance even when internal BTC is zero", async ({
    context,
    extensionId,
  }) => {
    const page = await openNwcPopup(context, extensionId, { bitcoinUnit: "BTC" });
    await page.getByTestId("dashboard-action-withdraw").click();
    await page.getByTestId("withdraw-destination-input").fill(lightningBolt11Fixture());
    const route = page.getByTestId("withdraw-route-lightning");
    await expect(route).toBeVisible();
    await route.click();

    await expect(page.getByText("0.02996059 BTC avail.", { exact: true })).toBeVisible();
    await expect(page.getByText(/You have zero BTC balance/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Review Payment" })).toBeEnabled();
  });

  test("renders settlement and refreshes after a paid invoice lookup", async ({
    context,
    extensionId,
  }) => {
    const page = await openNwcPopup(context, extensionId, { lookupMode: "paid" });
    await openLightningDeposit(page);
    await page.getByLabel("Amount (whole sats)").fill("21");
    await page.getByRole("button", { name: "Create Lightning invoice" }).click();

    await expect(page.getByText("Deposit received", { exact: true })).toBeVisible();
  });

  test("switches between external Lightning and an internal receive destination", async ({
    context,
    extensionId,
  }) => {
    const page = await openNwcPopup(context, extensionId);
    await openLightningDeposit(page);
    const provider = page.getByTestId("deposit-provider-lightning");
    await expect(provider).toHaveAttribute("aria-pressed", "true");
    const form = page.getByRole("button", { name: "Create Lightning invoice" });
    await expect(form).toBeVisible();

    expect(await new DepositPage(page).selectReceiveRoute("SPARK", "spark")).toBe(true);
    await expect(provider).toHaveAttribute("aria-pressed", "false");
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId("receive-route-summary")).toContainText("Spark");

    await provider.click();
    await expect(provider).toHaveAttribute("aria-pressed", "true");
    await expect(form).toBeVisible();
  });

  test("continues polling after a transient invoice lookup rejection", async ({
    context,
    extensionId,
  }) => {
    const page = await openNwcPopup(context, extensionId, { lookupMode: "reject-once" });
    await openLightningDeposit(page);
    await page.clock.install();
    await page.getByLabel("Amount (whole sats)").fill("21");
    await page.getByRole("button", { name: "Create Lightning invoice" }).click();
    await page.clock.runFor(3_000);

    await expect(page.getByText("Deposit received", { exact: true })).toBeVisible();
  });

  test("continues bounded polling after an unknown invoice status", async ({
    context,
    extensionId,
  }) => {
    const page = await openNwcPopup(context, extensionId, { lookupMode: "unknown-once" });
    await openLightningDeposit(page);
    await page.clock.install();
    await page.getByLabel("Amount (whole sats)").fill("21");
    await page.getByRole("button", { name: "Create Lightning invoice" }).click();
    await page.clock.runFor(6_000);

    await expect(page.getByText("Deposit received", { exact: true })).toBeVisible();
  });

  test("shows a bounded-polling verification warning instead of waiting forever", async ({
    context,
    extensionId,
  }) => {
    const page = await openNwcPopup(context, extensionId, { lookupMode: "unpaid" });
    await openLightningDeposit(page);
    await page.clock.install();
    await page.getByLabel("Amount (whole sats)").fill("21");
    await page.getByRole("button", { name: "Create Lightning invoice" }).click();
    await page.clock.runFor(303_000);

    await expect(page.getByText("Payment not verified", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Check Activity before creating or paying another invoice."),
    ).toBeVisible();
  });

  test("formats the deposit balance by preference and gives its amount input a focus outline", async ({
    context,
    extensionId,
  }) => {
    const page = await openNwcPopup(context, extensionId, { bitcoinUnit: "BTC" });
    await openLightningDeposit(page);
    await expect(page.getByText("Balance: 0.02996059 BTC", { exact: true })).toBeVisible();

    const amount = page.getByLabel("Amount (whole sats)");
    await amount.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(amount).toBeFocused();
    expect(await amount.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
      "none",
    );
  });

  test("surfaces partial external history instead of presenting authoritative emptiness", async ({
    context,
    extensionId,
  }) => {
    const page = await openNwcPopup(context, extensionId, { historyComplete: false });
    await page.getByTestId("bottom-nav-activity-list").click();

    await expect(page.getByText("Some Lightning activity could not be verified.")).toBeVisible();
  });
});
