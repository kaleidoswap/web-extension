import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext } from "@playwright/test";
import { expect, openPopup, test } from "./fixtures/extension";

async function seedDashboardWallet(context: BrowserContext) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async () => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      betaAckAt: Date.now(),
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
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
  });
}

test.describe("Activity page polish", () => {
  test.setTimeout(120_000);

  test("uses the reviewed filters, tabs, cards, empty action, and accessible controls", async ({
    context,
    extensionId,
  }) => {
    await seedDashboardWallet(context);
    const page = await openPopup(context, extensionId, {
      beforeGoto: async (popup) => {
        await popup.addInitScript(() => {
          const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
          const now = Math.floor(Date.now() / 1_000);
          const walletState = {
            walletStatus: "connected",
            protocols: {
              spark: "unconfigured",
              arkade: "unconfigured",
              rgb: "connected",
              rgbL1: "unconfigured",
              liquid: "unconfigured",
            },
            rgbConfigured: true,
            rgbL1Configured: false,
            liquidConfigured: false,
            activeProtocol: "RGB_LN",
          };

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
            if (request.action === "LIST_ALL_ASSETS" || request.action === "LIST_ASSETS") {
              return reply([]);
            }
            if (request.action === "GET_NODE_INFO") return reply({});
            if (request.action === "GET_ONCHAIN_BALANCE") {
              return reply({ confirmed: 5_000, unconfirmed: 0, total: 5_000 });
            }
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
            if (request.action === "LIST_NODE_PAYMENTS") {
              return reply({
                payments: [
                  {
                    payment_hash: "playwright-lightning-payment",
                    inbound: true,
                    amt_msat: 2_500_000,
                    status: "Succeeded",
                    created_at: now,
                  },
                ],
              });
            }
            if (request.action === "LIST_NODE_TRANSACTIONS") {
              return reply({
                transactions: [
                  {
                    transaction_type: "User",
                    received: 5_000,
                    sent: 0,
                    txid: "playwright-onchain-transaction",
                    confirmation_time: { timestamp: now - 60 },
                  },
                ],
              });
            }
            if (request.action === "LIST_NODE_TRANSFERS") return reply({ transfers: [] });

            return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        });
      },
    });
    await page.setViewportSize({ width: 400, height: 800 });

    await expect(page.locator('[data-testid="bottom-nav-activity-list"]')).toBeVisible({
      timeout: 15_000,
    });
    await page.locator('[data-testid="bottom-nav-activity-list"]').click();
    await expect(page.getByRole("banner").getByText("Activity", { exact: true })).toBeVisible();

    const search = page.getByPlaceholder("Search assets...");
    await expect(search).toHaveClass(/rounded-xl/);
    await expect(search).toHaveClass(/border-transparent/);
    await expect(search).toHaveClass(/bg-white\/5/);

    const status = page.getByRole("combobox", { name: "Filter activity by status" });
    await status.click();
    await page.getByRole("option", { name: "Pending", exact: true }).click();
    const clearFilters = page.getByTitle("Clear Filters");
    await expect(clearFilters).toBeVisible();
    await clearFilters.click();
    await expect(status).toHaveText("All Status");

    const networkGroup = page.getByRole("group", { name: "Filter activity by network" });
    const lightning = networkGroup.getByRole("button", { name: "Lightning", exact: true });
    await expect(lightning).toHaveAttribute("aria-pressed", "false");
    await lightning.click();
    await expect(lightning).toHaveAttribute("aria-pressed", "true");
    await expect(clearFilters).toHaveCount(0);
    await lightning.click();
    await expect(lightning).toHaveAttribute("aria-pressed", "false");

    // Every row names its network.
    const rows = page.locator(
      '[data-testid="activity-tab-all"] [data-testid="activity-row-network"]',
    );
    await expect(rows).toHaveCount(2);
    expect(
      (
        await rows.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-network")))
      ).sort(),
    ).toEqual(["L1", "LN"]);

    const typeTabs = page.getByRole("tablist").getByRole("tab");
    await expect(typeTabs).toHaveCount(4);
    expect(
      (await typeTabs.allTextContents()).map((label) => label.replace(/\s+/g, " ").trim()),
    ).toEqual(["All(2)", "In", "Out", "Swap"]);
    await expect(typeTabs.nth(1)).toHaveAttribute("data-action-icon", "call_received");
    await expect(typeTabs.nth(2)).toHaveAttribute("data-action-icon", "arrow_outward");
    await expect(typeTabs.nth(3)).toHaveAttribute("data-action-icon", "swap_horiz");

    const activityCard = page.locator('[data-testid="activity-tab-all"] > div > div').first();
    const cardBackground = await activityCard.evaluate((card) => {
      const probe = document.createElement("div");
      probe.className = "bg-card";
      document.body.append(probe);
      const expectedColor = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const outerStyle = getComputedStyle(card);
      const rowStyle = getComputedStyle(card.firstElementChild!);
      return {
        expectedColor,
        outerColor: outerStyle.backgroundColor,
        outerImage: outerStyle.backgroundImage,
        rowColor: rowStyle.backgroundColor,
      };
    });
    expect(cardBackground).toEqual({
      expectedColor: cardBackground.expectedColor,
      // The layout wrapper is transparent; ActivityRow owns the card surface.
      outerColor: "rgba(0, 0, 0, 0)",
      outerImage: "none",
      rowColor: cardBackground.expectedColor,
    });

    await page.getByRole("tab", { name: "Swap", exact: true }).click();
    await expect(page.getByRole("button", { name: "Withdraw", exact: true })).toHaveCount(0);
    const receive = page.getByRole("button", { name: "Receive", exact: true });
    await expect(receive).toHaveClass(/bg-primary/);
    await expect(receive.locator("svg")).toHaveCount(1);

    await page.setViewportSize({ width: 360, height: 640 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    await page.addStyleTag({
      content: `*, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
      }`,
    });
    await page.waitForTimeout(50);
    const accessibility = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(
      accessibility.violations.filter(
        (violation) => violation.impact === "serious" || violation.impact === "critical",
      ),
    ).toEqual([]);
  });
  test("names where unsettled RGB transfers stand, and mints", async ({ context, extensionId }) => {
    await seedDashboardWallet(context);
    const page = await openPopup(context, extensionId, {
      beforeGoto: async (popup) => {
        await popup.addInitScript(() => {
          const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
          const now = Math.floor(Date.now() / 1_000);
          const ASSET = "rgb:Qk7UxhdW-SSeWzGK-r~_ujxS-PqGIAtt-qopmL0H-DBZNO5s";
          const walletState = {
            walletStatus: "connected",
            protocols: {
              spark: "unconfigured",
              arkade: "unconfigured",
              rgb: "connected",
              rgbL1: "unconfigured",
              liquid: "unconfigured",
            },
            rgbConfigured: true,
            rgbL1Configured: false,
            liquidConfigured: false,
            activeProtocol: "RGB_LN",
          };
          const transfer = (idx: number, kind: string, status: string, amount: number) => ({
            idx,
            kind,
            status,
            txid: `playwright-rgb-${idx}`,
            created_at: now - idx * 60,
            requested_assignment: { Fungible: amount },
            assignments: [{ Fungible: amount }],
          });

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
            if (request.action === "LIST_ALL_ASSETS" || request.action === "LIST_ASSETS") {
              return reply([
                {
                  id: ASSET,
                  name: "Tether USD",
                  ticker: "USDT",
                  precision: 0,
                  protocol: "RGB_LN",
                  layer: "L1",
                  balance: { total: 40, available: 40, pending: 0 },
                  capabilities: {},
                },
              ]);
            }
            if (request.action === "GET_NODE_INFO") return reply({});
            if (request.action === "GET_ONCHAIN_BALANCE") {
              return reply({ confirmed: 5_000, unconfirmed: 0, total: 5_000 });
            }
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
            if (request.action === "LIST_NODE_PAYMENTS") return reply({ payments: [] });
            if (request.action === "LIST_NODE_TRANSACTIONS") return reply({ transactions: [] });
            if (request.action === "LIST_NODE_TRANSFERS") {
              return reply({
                transfers: [
                  transfer(1, "Send", "WaitingCounterparty", 10),
                  transfer(2, "ReceiveBlind", "WaitingConfirmations", 20),
                  transfer(3, "Mint", "Settled", 30),
                ],
              });
            }

            return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        });
      },
    });
    await page.setViewportSize({ width: 400, height: 800 });
    await page.locator('[data-testid="bottom-nav-activity-list"]').click();

    await expect(page.getByText("Waiting for the recipient", { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("Confirming", { exact: true })).toBeVisible();
    await expect(page.getByText("Minted", { exact: true })).toBeVisible();
    await expect(page.getByText("-30 USDT")).toBeVisible();
    if (process.env.RGB_UI_SHOTS)
      await page.screenshot({ path: `${process.env.RGB_UI_SHOTS}/rgb-transfer-phases.png` });
  });
});
