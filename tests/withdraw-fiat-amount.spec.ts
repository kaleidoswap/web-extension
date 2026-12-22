import type { BrowserContext, Page } from "@playwright/test";

import { expect, openPopup, test } from "./fixtures/extension";
import { openDashboard } from "./helpers/dashboard-fixture";
import { DepositPage } from "./helpers/page-objects/deposit";
import { lightningBolt11Fixture } from "./unit/fixtures/lightning-bolt11";

// Round rates keep every expected sat figure exact.
const RATES = { USD: 100_000, EUR: 50_000 };
const ONCHAIN_SATS = 1_000_000; // $1,000.00 / €500.00
const BTC_ADDRESS = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";

async function seedWallet(context: BrowserContext, currency: string) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async (currency) => {
    await chrome.storage.local.set({
      currency,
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
    });
  }, currency);
}

async function openWallet(
  context: BrowserContext,
  extensionId: string,
  currency = "USD",
  rates: Record<string, number> = RATES,
): Promise<Page> {
  await seedWallet(context, currency);
  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript(
        ({ rates, sats }) => {
          const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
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

          chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
            const request = message as { action?: string; data?: { protocol?: string } };
            const callback = args.find(
              (argument): argument is (response: unknown) => void => typeof argument === "function",
            );
            const reply = (response: unknown) => {
              queueMicrotask(() => callback?.(response));
              return undefined;
            };
            if (request.action === "GET_WALLET_STATE") return reply(walletState);
            if (request.action === "LIST_ALL_ASSETS") return reply([]);
            if (request.action === "LIST_ASSETS") return reply([]);
            if (request.action === "GET_NODE_INFO") return reply({});
            if (request.action === "LIST_CHANNELS") return reply({ channels: [] });
            if (request.action === "DECODE_INVOICE") {
              // Amountless: the wallet has to ask the user for one, which is
              // exactly the case fiat entry has to cover on Lightning.
              return reply({
                payment_hash: "ab".repeat(32),
                amount_msat: 0,
                amount: 0,
                expires_at: 1_800_000_000,
                destination: "",
              });
            }
            if (request.action === "GET_BTC_PRICE_MULTI") return reply(rates);
            // Max reserves 150 vB at the normal rate. Keep this independent of live fees.
            if (request.action === "ESTIMATE_FEE") return reply({ slow: 1, normal: 3, fast: 6 });
            if (request.action === "GET_BTC_PRICE") return reply(rates.USD);
            if (request.action === "GET_ONCHAIN_BALANCE") {
              return reply({ confirmed: sats, unconfirmed: 0, total: sats });
            }
            return (originalSendMessage as (...passthrough: unknown[]) => unknown)(
              message,
              ...args,
            );
          }) as typeof chrome.runtime.sendMessage;
        },
        { rates, sats: ONCHAIN_SATS },
      );
    },
  });

  await page.setViewportSize({ width: 400, height: 800 });
  await expect(page.getByTestId("bottom-nav-dashboard")).toBeVisible({ timeout: 15_000 });
  return page;
}

/** Pick a unit by its label ("sats", "USD", "EUR") through the unit sheet. */
async function pickAmountUnit(page: Page, unit: string) {
  await page.getByTestId("amount-unit-selector").click();
  await page.getByTestId(`amount-unit-option-${unit}`).click();
}

/** The unit the picker currently shows. */
function activeUnit(page: Page) {
  return page.getByTestId("amount-unit-active");
}

test.describe("Fiat amount entry", () => {
  test("does not offer EUR when the price feed returns only USD", async ({ context, extensionId }) => {
    const page = await openWallet(context, extensionId, "EUR", { USD: RATES.USD });
    await page.getByTestId("dashboard-action-withdraw").click();
    await page.getByTestId("withdraw-destination-input").fill(BTC_ADDRESS);
    await page.locator('input[placeholder="0"]').fill("50000");
    await page.getByTestId("amount-unit-selector").click();
    await expect(page.getByTestId("amount-unit-option-USD")).toBeVisible();
    await expect(page.getByTestId("amount-unit-option-EUR")).toHaveCount(0);
    await page.getByTestId("amount-unit-option-sats").click();
    await expect(page.getByTestId("amount-conversion-hint")).toHaveText("≈ 0.0005 BTC");
  });

  test("sends an on-chain amount typed in a chosen fiat currency", async ({
    context,
    extensionId,
  }) => {
    const page = await openWallet(context, extensionId);

    await page.getByTestId("dashboard-action-withdraw").click();
    await page.getByTestId("withdraw-destination-input").fill(BTC_ADDRESS);

    const amountField = page.locator('input[placeholder="0"]');
    await expect(amountField).toBeVisible({ timeout: 15_000 });

    // The selector appears only once a rate has landed (the hook hides it
    // rather than converting against 0).
    await expect(activeUnit(page)).toBeVisible({ timeout: 20_000 });
    await expect(activeUnit(page)).toHaveText("sats");
    // The unit is picked inside the amount card, under the figure.
    const unitRow = page.locator('[data-slot="amount-unit"]');
    await expect(unitRow.getByTestId("amount-unit-selector")).toBeVisible();

    // --- sats entry shows the fiat counterpart -----------------------------
    await amountField.fill("50000");
    await expect(unitRow.getByTestId("amount-conversion-hint")).toHaveText("≈ $50.00");

    // --- a currency picked from the dropdown drives the field --------------
    await pickAmountUnit(page, "USD");
    await expect(activeUnit(page)).toHaveText("USD");
    // The typed sats carry across as the equivalent fiat.
    await expect(amountField).toHaveValue("50.00");

    await amountField.fill("12.50");
    await expect(page.getByTestId("amount-conversion-hint")).toHaveText("≈ 0.000125 BTC");
    // The field's unit label and available balance follow the entry unit, so
    // the over-balance check keeps comparing like with like.
    await expect(page.getByText("1,000.00 USD")).toBeVisible();

    // --- switching currency re-prices the same sats ------------------------
    // 12,500 sats is $12.50 at 100k, €6.25 at 50k.
    await pickAmountUnit(page, "EUR");
    await expect(activeUnit(page)).toHaveText("EUR");
    await expect(amountField).toHaveValue("6.25");
    await expect(page.getByTestId("amount-conversion-hint")).toHaveText("≈ 0.000125 BTC");
    await expect(page.getByText("500.00 EUR")).toBeVisible();

    // --- Max writes sats behind the input, which must re-read as fiat -----
    // 1,000,000 sats less the on-chain fee reserve (150 vB x 3 sat/vB).
    await page.getByRole("button", { name: "Max" }).click();
    await expect(amountField).toHaveValue("499.77");
    await expect(page.getByTestId("amount-conversion-hint")).toHaveText("≈ 0.0099955 BTC");

    // --- BTC shows the fiat counterpart ------------------------------------
    await pickAmountUnit(page, "BTC");
    await expect(activeUnit(page)).toHaveText("BTC");
    await expect(amountField).toHaveValue("0.0099955");
    await amountField.fill("0.0001");
    await expect(page.getByTestId("amount-conversion-hint")).toHaveText("≈ $10.00");

    // --- switching back keeps the sat value -------------------------------
    await pickAmountUnit(page, "sats");
    await expect(amountField).toHaveValue("10000");
  });

  test("offers fiat entry on an amountless Lightning invoice", async ({ context, extensionId }) => {
    const page = await openWallet(context, extensionId);

    await page.getByTestId("dashboard-action-withdraw").click();
    // No amount in the hrp — the wallet asks for one, so fiat entry applies.
    await page
      .getByTestId("withdraw-destination-input")
      .fill(lightningBolt11Fixture({ hrp: "lnbc", timestamp: Math.floor(Date.now() / 1000) }));

    const amountField = page.locator('input[placeholder="0"]');
    await expect(amountField).toBeVisible({ timeout: 15_000 });
    await expect(activeUnit(page)).toBeVisible({ timeout: 20_000 });

    await pickAmountUnit(page, "USD");
    await amountField.fill("7.50");
    await expect(page.getByTestId("amount-conversion-hint")).toHaveText("≈ 0.000075 BTC");
  });

  test("takes a receive amount in fiat too", async ({ context, extensionId }) => {
    // The shared dashboard fixture is what actually gets the receive screen to
    // generate addresses; it prices BTC at $65,000 and offers USD alone.
    const page = await openDashboard(context, extensionId, {
      rgbMode: "rln-ready",
      connectSpark: true,
    });
    await page.setViewportSize({ width: 400, height: 800 });

    await page.locator('[data-testid="dashboard-action-deposit"]').first().click();
    const deposit = new DepositPage(page);
    await deposit.waitForDeposit();
    await deposit.selectBitcoin();

    const amountField = page.locator("#deposit-amount");
    await expect(amountField).toBeVisible({ timeout: 30_000 });
    await expect(activeUnit(page)).toBeVisible({ timeout: 20_000 });

    // 25,000 sats at $65,000/BTC is exactly $16.25.
    await amountField.fill("25000");
    await expect(page.getByTestId("amount-conversion-hint")).toHaveText("≈ $16.25");

    await pickAmountUnit(page, "USD");
    await expect(amountField).toHaveValue("16.25");
    await amountField.fill("32.50");
    await expect(page.getByTestId("amount-conversion-hint")).toHaveText("≈ 0.0005 BTC");
  });
});
