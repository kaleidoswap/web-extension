import { expect, openPopup, test } from "./fixtures/extension";

const USDB_TEST_ASSET_ID = "btkn1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qztux87";

async function seedDashboardWallet(context: import("@playwright/test").BrowserContext) {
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

test.describe("asset-detail polishing", () => {
  test("RGB detail keeps the balance row stable while loading and separates metadata", async ({
    context,
    extensionId,
  }) => {
    await seedDashboardWallet(context);
    const page = await openPopup(context, extensionId, {
      beforeGoto: async (popup) => {
        await popup.addInitScript(() => {
          const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
          let assetBalanceRequestCount = 0;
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
            const request = message as {
              action?: string;
              data?: { protocol?: string };
            };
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
                        ticker: "TST",
                        name: "Test Asset",
                        protocol: "RGB_L1",
                        layer: "onchain",
                        precision: 0,
                        balance: {
                          total: 10,
                          available: 5,
                          pending: 5,
                          locked: 0,
                        },
                        capabilities: {},
                      },
                    ]
                  : [],
              );
            }
            if (request.action === "GET_NODE_INFO") return reply({});
            if (request.action === "LIST_RGB_UNSPENTS") {
              const outpoint = (n: number) => `${String(n).repeat(64)}:0`;
              return reply({
                unspents: [
                  {
                    utxo: { outpoint: outpoint(1), btc_amount: 1_000, colorable: true },
                    rgb_allocations: [
                      { asset_id: "rgb:playwright-asset", assignment: { value: 5 }, settled: true },
                    ],
                  },
                  {
                    utxo: { outpoint: outpoint(2), btc_amount: 1_000, colorable: true },
                    rgb_allocations: [
                      {
                        asset_id: "rgb:playwright-asset",
                        assignment: { value: 5 },
                        settled: false,
                      },
                    ],
                  },
                  {
                    utxo: { outpoint: outpoint(3), btc_amount: 1_000, colorable: true },
                    rgb_allocations: [],
                  },
                  {
                    utxo: { outpoint: outpoint(4), btc_amount: 20_000, colorable: false },
                    rgb_allocations: [],
                  },
                ],
              });
            }
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
            if (request.action === "REFRESH_BALANCES") return reply(undefined);
            if (request.action === "GET_ONCHAIN_BALANCE") {
              return reply({
                confirmed: request.data?.protocol === "ARKADE" ? 2_000 : 1_000,
                unconfirmed: 0,
                total: request.data?.protocol === "ARKADE" ? 2_000 : 1_000,
              });
            }
            if (request.action === "GET_ASSET_BALANCE") {
              assetBalanceRequestCount += 1;
              const balance = {
                settled: 5,
                future: 10,
                spendable: 5,
                offchain_outbound: 0,
                offchain_inbound: 0,
              };
              if (assetBalanceRequestCount > 1) {
                setTimeout(() => callback?.(balance), 750);
                return undefined;
              }
              return reply(balance);
            }

            return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        });
      },
    });
    await page.setViewportSize({ width: 400, height: 800 });

    await expect(page.locator('[data-testid="bottom-nav-dashboard"]')).toBeVisible({
      timeout: 15_000,
    });
    await page.getByText("Test Asset", { exact: true }).click();
    await expect(page.getByRole("banner").getByText("TST", { exact: true })).toBeVisible();

    const balanceLoader = page.getByRole("status", { name: "Loading asset balance" });
    await expect(balanceLoader).toBeVisible();
    await expect(balanceLoader.locator(".animate-spin")).toHaveCount(1);
    await expect(page.getByText("••••••", { exact: true })).toHaveCount(0);
    await expect(page.locator(".asset-balance-loading p.text-lg")).toHaveCSS(
      "visibility",
      "hidden",
    );
    await expect(balanceLoader).toHaveCount(0, { timeout: 5_000 });

    const details = page.getByTestId("asset-details-card");
    await expect(details).toBeVisible();
    await expect(details.getByRole("button", { name: "Copy RGB contract ID" })).toBeVisible();
    await expect(details.locator("dl > div")).toHaveCount(2);
    await expect(page.getByTestId("asset-balance-summary")).toHaveCount(0);

    const utxos = page.getByTestId("rgb-asset-utxos");
    await expect(utxos.getByText("5 TST", { exact: true })).toHaveCount(2);
    await expect(utxos.getByText("Pending", { exact: true })).toHaveCount(1);
    await expect(utxos.getByText("empty, ready to receive")).toBeVisible();
    await page.screenshot({ path: ".qa-state/ux-asset-details-card.png" });
  });

  test("Bitcoin detail uses the centered hero and network-first activity hierarchy", async ({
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
              rgbL1: "unconfigured",
              liquid: "unconfigured",
            },
            rgbConfigured: false,
            rgbL1Configured: false,
            liquidConfigured: false,
            activeProtocol: "ARKADE",
          };

          chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
            const request = message as {
              action?: string;
              data?: { protocol?: string };
            };
            const callback = args.find(
              (argument): argument is (response: unknown) => void => typeof argument === "function",
            );
            const reply = (response: unknown) => {
              queueMicrotask(() => callback?.(response));
              return undefined;
            };

            if (request.action === "GET_WALLET_STATE") return reply(walletState);
            if (request.action === "LIST_ALL_ASSETS") return reply([]);
            if (request.action === "GET_NODE_INFO") return reply({});
            if (request.action === "LIST_RGB_UNSPENTS") {
              const outpoint = (n: number) => `${String(n).repeat(64)}:0`;
              return reply({
                unspents: [
                  {
                    utxo: { outpoint: outpoint(1), btc_amount: 1_000, colorable: true },
                    rgb_allocations: [
                      { asset_id: "rgb:playwright-asset", assignment: { value: 5 }, settled: true },
                    ],
                  },
                  {
                    utxo: { outpoint: outpoint(2), btc_amount: 1_000, colorable: true },
                    rgb_allocations: [
                      {
                        asset_id: "rgb:playwright-asset",
                        assignment: { value: 5 },
                        settled: false,
                      },
                    ],
                  },
                  {
                    utxo: { outpoint: outpoint(3), btc_amount: 1_000, colorable: true },
                    rgb_allocations: [],
                  },
                  {
                    utxo: { outpoint: outpoint(4), btc_amount: 20_000, colorable: false },
                    rgb_allocations: [],
                  },
                ],
              });
            }
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
            if (request.action === "GET_ONCHAIN_BALANCE") {
              return reply({
                confirmed: request.data?.protocol === "ARKADE" ? 25_000 : 0,
                unconfirmed: 0,
                total: request.data?.protocol === "ARKADE" ? 25_000 : 0,
              });
            }
            if (request.action === "LIST_TRANSACTIONS" && request.data?.protocol === "ARKADE") {
              return reply([
                {
                  id: "playwright",
                  type: "receive",
                  amount: 2_000,
                  status: "confirmed",
                  timestamp: 1_700_000_000_000,
                  asset: {
                    id: "BTC",
                    name: "Bitcoin",
                    ticker: "BTC",
                    precision: 0,
                  },
                },
              ]);
            }

            return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        });
      },
    });
    await page.setViewportSize({ width: 400, height: 800 });

    await expect(page.locator('[data-testid="bottom-nav-dashboard"]')).toBeVisible({
      timeout: 15_000,
    });
    await page.getByText("Bitcoin", { exact: true }).click();
    await expect(page.getByRole("banner").getByText("BTC", { exact: true })).toBeVisible();

    const hero = page.getByTestId("bitcoin-detail-hero");
    await expect(hero).toBeVisible();
    await expect(hero).toHaveClass(/items-center/);
    await expect(hero.getByRole("img", { name: "Bitcoin" })).toBeVisible();
    await expect(hero.getByRole("heading", { level: 1, name: "Bitcoin" })).toBeVisible();

    const unitSelector = hero.getByRole("button", { name: "Switch Bitcoin unit" });
    await expect(unitSelector).toHaveAttribute("title", /current: sats/);
    await expect(unitSelector).toHaveClass(/rounded-md/);
    await unitSelector.click();
    await expect(unitSelector).toHaveAttribute("title", /current: BTC/);

    const activityItem = page.getByTestId("btc-activity-arkade-playwright");
    await expect(activityItem.getByText("Received Bitcoin", { exact: true })).toBeVisible();
    await expect(activityItem.getByText("Received via Arkade", { exact: true })).toHaveCount(0);

    const activityIcon = activityItem.getByTestId("btc-activity-icon");
    const networkChip = activityItem.getByTestId("btc-activity-network");
    const amount = activityItem.getByTestId("btc-activity-amount");
    const [iconBox, chipBox, amountBox] = await Promise.all([
      activityIcon.boundingBox(),
      networkChip.boundingBox(),
      amount.boundingBox(),
    ]);
    expect(iconBox).not.toBeNull();
    expect(chipBox).not.toBeNull();
    expect(amountBox).not.toBeNull();
    expect(iconBox!.width).toBe(iconBox!.height);
    expect(
      await activityIcon.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).borderRadius),
      ),
    ).toBeLessThanOrEqual(8);
    expect(chipBox!.y + chipBox!.height).toBeLessThanOrEqual(amountBox!.y);
  });

  test("USDB activity badges and empty payouts use the reviewed states", async ({
    context,
    extensionId,
  }) => {
    await seedDashboardWallet(context);
    const page = await openPopup(context, extensionId, {
      beforeGoto: async (popup) => {
        await popup.addInitScript((usdbAssetId) => {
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
          const usdbAsset = {
            id: usdbAssetId,
            name: "USD Bitcoin",
            ticker: "USDB",
            protocol: "SPARK",
            layer: "SPARK",
            precision: 6,
            balance: {
              total: 12_000_000,
              available: 12_000_000,
              spendable: 12_000_000,
              pending: 0,
              locked: 0,
            },
            capabilities: {},
          };

          chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
            const request = message as {
              action?: string;
              data?: { protocol?: string };
            };
            const callback = args.find(
              (argument): argument is (response: unknown) => void => typeof argument === "function",
            );
            const reply = (response: unknown) => {
              queueMicrotask(() => callback?.(response));
              return undefined;
            };

            if (request.action === "GET_WALLET_STATE") return reply(walletState);
            if (request.action === "LIST_ALL_ASSETS") return reply([usdbAsset]);
            if (request.action === "LIST_ASSETS" && request.data?.protocol === "SPARK") {
              return reply([usdbAsset]);
            }
            if (request.action === "GET_NODE_INFO") return reply({});
            if (request.action === "GET_ONCHAIN_BALANCE") {
              return reply({ confirmed: 0, unconfirmed: 0, total: 0 });
            }
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
            if (request.action === "GET_BTC_PRICE") return reply(65_000);
            if (request.action === "FLASHNET_GET_BALANCE") {
              return reply({ balance: "0", usdbBalance: "12000000" });
            }
            if (request.action === "FLASHNET_GET_REWARDS") return reply(null);
            if (request.action === "FLASHNET_GET_REWARDS_PAYOUTS") {
              return reply({
                pubkey: "playwright-public-key",
                payouts: [],
                pagination: { total: 0, limit: 10, offset: 0 },
              });
            }
            if (request.action === "LIST_TRANSACTIONS" && request.data?.protocol === "SPARK") {
              return reply([
                {
                  id: "received-usdb",
                  type: "receive",
                  amount: 2_000_000,
                  status: "confirmed",
                  timestamp: 1_700_000_000_000,
                  asset: {
                    id: usdbAssetId,
                    name: "USD Bitcoin",
                    ticker: "USDB",
                    precision: 6,
                  },
                },
                {
                  id: "sent-usdb",
                  type: "send",
                  amount: 1_000_000,
                  status: "failed",
                  timestamp: 1_699_999_000_000,
                  asset: {
                    id: usdbAssetId,
                    name: "USD Bitcoin",
                    ticker: "USDB",
                    precision: 6,
                  },
                },
              ]);
            }

            return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        }, USDB_TEST_ASSET_ID);
      },
    });
    await page.setViewportSize({ width: 400, height: 800 });

    await expect(page.locator('[data-testid="bottom-nav-dashboard"]')).toBeVisible({
      timeout: 15_000,
    });
    await page.getByText("USD Bitcoin", { exact: true }).click();
    await expect(page.getByRole("banner").getByText("USDB", { exact: true })).toBeVisible();

    const receivedCard = page
      .getByText("Received USDB", { exact: true })
      .locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]");
    const sentCard = page
      .getByText("Sent USDB", { exact: true })
      .locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]");
    const completedChip = receivedCard.getByText("Completed", { exact: true }).locator("..");
    const failedChip = sentCard.getByText("Failed", { exact: true }).locator("..");
    await expect(completedChip).toHaveClass(/bg-primary\/10/);
    await expect(completedChip).toHaveClass(/text-primary/);
    await expect(failedChip).toHaveClass(/bg-danger\/10/);
    await expect(failedChip).toHaveClass(/text-danger/);

    await page.getByRole("button", { name: "Rewards" }).click();
    const emptyPayouts = page
      .getByText("No payouts yet. Flashnet pays rewards daily at 01:00 UTC.", { exact: true })
      .locator("..");
    const payoutsIcon = emptyPayouts.locator("svg");
    const [emptyBox, iconBox] = await Promise.all([
      emptyPayouts.boundingBox(),
      payoutsIcon.boundingBox(),
    ]);
    expect(emptyBox).not.toBeNull();
    expect(iconBox).not.toBeNull();
    expect(
      Math.abs(iconBox!.x + iconBox!.width / 2 - (emptyBox!.x + emptyBox!.width / 2)),
    ).toBeLessThan(1);
  });
});
