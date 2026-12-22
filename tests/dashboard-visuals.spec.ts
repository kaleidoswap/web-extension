import { NETWORK_TITLES } from "./helpers/dashboard-fixture";
import type { BrowserContext } from "@playwright/test";
import { expect, openPopup, test } from "./fixtures/extension";

async function seedDashboardWallet(context: BrowserContext) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async () => {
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
    });
  });
}

test.describe("Dashboard visual evidence", () => {
  test("captures overview, filter selectors, network status, fiat mode, and asset manager states", async ({
    context,
    extensionId,
  }) => {
    await seedDashboardWallet(context);
    const page = await openPopup(context, extensionId, {
      beforeGoto: async (popup) => {
        await popup.addInitScript(() => {
          const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
          const walletState = {
            walletStatus: "connected",
            protocols: {
              spark: "unconfigured",
              arkade: "connected",
              rgb: "unconfigured",
              rgbL1: "connected",
              liquid: "unconfigured",
            },
            rgbConfigured: false,
            rgbL1Configured: true,
            liquidConfigured: false,
            activeProtocol: "RGB_L1",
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
            if (request.action === "LIST_ASSETS") {
              return reply(
                request.data?.protocol === "RGB_L1"
                  ? [
                      {
                        id: "rgb:playwright-asset",
                        ticker: "USDB",
                        name: "Test Asset",
                        protocol: "RGB_L1",
                        layer: "onchain",
                        precision: 0,
                        balance: { total: 10, available: 5, pending: 5, locked: 0 },
                        capabilities: {},
                      },
                    ]
                  : [],
              );
            }
            if (request.action === "GET_NODE_INFO") return reply({});
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
            if (request.action === "GET_ONCHAIN_BALANCE") {
              const sats = request.data?.protocol === "ARKADE" ? 2_000 : 1_000;
              return reply({ confirmed: sats, unconfirmed: 0, total: sats });
            }
            if (request.action === "GET_ASSET_BALANCE") {
              return reply({
                settled: 5,
                future: 10,
                spendable: 5,
                offchain_outbound: 0,
                offchain_inbound: 0,
              });
            }
            return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        });
      },
    });
    await page.setViewportSize({ width: 400, height: 800 });
    await expect(page.getByTestId("bottom-nav-dashboard")).toBeVisible({ timeout: 15_000 });
    // The all-connected count is gone; only an account needing attention gets a
    // line. Asserted as absence of the ready text so this holds whatever the
    // fixture's accounts happen to be.
    await expect(page.getByText(/Accounts: \d+ of \d+ connected/)).toHaveCount(0);
    await expect(page.getByText("Test Asset", { exact: true })).toBeVisible();
    await expect(page.getByTestId("pending-assets-help")).toHaveCount(0);
    await page.waitForTimeout(1_000);

    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR ?? ".qa-state/dashboard-evidence"}/01-dashboard-overview.png`,
    });

    await page.getByTestId("dashboard-filters-toggle").click();
    const networkFilter = page.getByRole("button", { name: "Network", exact: true });
    await networkFilter.click();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR ?? ".qa-state/dashboard-evidence"}/02-dashboard-network-filter.png`,
    });
    await networkFilter.click();

    const assetFilter = page.getByRole("button", { name: "Asset", exact: true });
    await assetFilter.click();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR ?? ".qa-state/dashboard-evidence"}/03-dashboard-asset-filter.png`,
    });
    await assetFilter.click();

    const rgbNetworkChip = page.getByRole("button", {
      name: `Open ${NETWORK_TITLES.RGB_L1} details`,
    });
    await rgbNetworkChip.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR ?? ".qa-state/dashboard-evidence"}/04-dashboard-network-status.png`,
    });
    await page.keyboard.press("Escape");

    const totalBalance = page.locator('button[title^="Tap to switch unit"]');
    await totalBalance.click();
    await totalBalance.click();
    await expect(totalBalance).toHaveAttribute("title", /current: USD/);
    await page.waitForTimeout(700);
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR ?? ".qa-state/dashboard-evidence"}/05-dashboard-usd-mode.png`,
    });

    await page.getByRole("button", { name: "Manage asset list" }).click();
    await page.waitForTimeout(400);
    await page.screenshot({
      path: `${process.env.EVIDENCE_DIR ?? ".qa-state/dashboard-evidence"}/06-dashboard-manage-assets.png`,
    });
  });
});
