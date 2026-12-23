import type { BrowserContext, Page } from "@playwright/test";

import { expect, openPopup, test } from "./fixtures/extension";
import { chooseSwapNetwork } from "./helpers/swap-network";
import { lightningBolt11Fixture } from "./unit/fixtures/lightning-bolt11";

/*
 * Maker-rs v2 routes on the swap screen, against a stubbed background.
 *
 * The routes are ordinary pairs between the wallet's own accounts: no mode
 * tabs, no pasted invoice. Bitcoin → Lightning issues the invoice on Lightning and
 * funds the lockup by swap id; the review shows what leaves the Bitcoin
 * account, and the progress screen follows the swap list.
 *
 * Placeholder storage and a stubbed chrome.runtime.sendMessage only: no
 * endpoints, no funds.
 */

test.use({ extensionOffline: true });

const SHOTS = process.env.MAKER_UI_SHOTS;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  // Let entrance animations finish, or the review is captured mid-fade.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    ),
  );
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

interface MakerSwapOptions {
  /** Never answer MAKER_V2_GET_STATE, as when the background is slow or stuck. */
  stallMakerState?: boolean;
  /** Override the swap network the maker reports for each account. */
  swapEnvironments?: Record<string, string>;
  /** Fail this many MAKER_V2_LIST_PAIRS calls before answering. */
  failMakerPairs?: number;
  /** Fail this many MAKER_V2_GET_STATE calls before answering. */
  failMakerState?: number;
  /** Fail Spark route discovery. */
  failFlashnet?: boolean;
  /** A Spark deposit was already sent before the popup closed. */
  resumeOrchestra?: boolean;
}

async function openMakerSwap(
  context: BrowserContext,
  extensionId: string,
  options: MakerSwapOptions = {},
) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async () => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
      betaAckAt: 1_700_000_000_000,
      popupUiState: JSON.stringify({
        onboardingStep: "welcome",
        lastUnlockedView: "swap",
        dashboardTab: "assets",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: null,
        selectedAssetId: null,
        selectedAsset: null,
      }),
    });
  });

  return openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript((options: MakerSwapOptions) => {
        const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
        const swaps: Array<Record<string, unknown>> = [];
        let invoiceAmount = 0;
        const btc = { chain: "spark", asset: "BTC", decimals: 8 };
        const usdb = {
          chain: "spark",
          asset: "USDB",
          decimals: 6,
          contractAddress: "btkn1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qztux87",
        };
        let funded = options.resumeOrchestra ?? false;
        let buying = funded;
        let resuming = funded;
        const calls: Array<{ action?: string; data?: Record<string, unknown> }> = [];
        Object.assign(window, { orchestraCalls: calls });
        let makerPairsFailures = options.failMakerPairs ?? 0;
        let makerStateFailures = options.failMakerState ?? 0;
        const pairs = {
          submarine: {
            BTC: {
              BTC: {
                limits: { minimal: 25_000, maximal: 1_000_000 },
                fees: { percentage: 0.5, minerFees: 180 },
              },
            },
          },
          reverse: {
            BTC: {
              BTC: {
                limits: { minimal: 25_000, maximal: 1_000_000 },
                fees: { percentage: 0.5, minerFees: { lockup: 0, claim: 180 } },
              },
            },
          },
          chain: {},
        };

        chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
          const request = message as { action?: string; data?: Record<string, unknown> };
          const callback = args.find(
            (argument): argument is (response: unknown) => void => typeof argument === "function",
          );
          const reply = (response: unknown) => {
            queueMicrotask(() => callback?.(response));
            return undefined;
          };

          if (request.action?.startsWith("ORCHESTRA_") || request.action?.startsWith("FLASHNET_"))
            calls.push(request);
          switch (request.action) {
            case "GET_WALLET_STATE":
              return reply({
                walletStatus: "connected",
                protocols: {
                  spark: "connected",
                  arkade: "unconfigured",
                  rgb: "connected",
                  rgbL1: "connected",
                  liquid: "unconfigured",
                },
                rgbConfigured: true,
                rgbL1Configured: true,
                liquidConfigured: false,
                activeProtocol: "RGB_L1",
              });
            case "LIST_ALL_ASSETS":
            case "LIST_ASSETS":
              return reply(
                request.data?.protocol === "SPARK"
                  ? [
                      {
                        id: "BTC",
                        ticker: "BTC",
                        name: "Bitcoin",
                        protocol: "SPARK",
                        layer: "BTC_SPARK",
                        precision: 8,
                        balance: { total: 11111, available: 11111, pending: 0, locked: 0 },
                        capabilities: {
                          canSend: true,
                          canReceive: true,
                          canSwap: true,
                          supportsLightning: true,
                          supportsOnchain: true,
                        },
                      },
                      {
                        id: usdb.contractAddress,
                        ticker: "USDB",
                        name: "Spark USD Balance",
                        protocol: "SPARK",
                        layer: "SPARK_SPARK",
                        precision: 6,
                        balance: { total: 12500000, available: 12500000, pending: 0, locked: 0 },
                        capabilities: {
                          canSend: true,
                          canReceive: true,
                          canSwap: true,
                          supportsLightning: false,
                          supportsOnchain: false,
                        },
                      },
                    ]
                  : [],
              );
            case "LIST_CHANNELS":
              return reply([]);
            case "ORCHESTRA_SPARK_ROUTES":
              if (options.failFlashnet) return reply({ error: "flashnet down" });
              return reply(
                [
                  [btc, usdb],
                  [usdb, btc],
                ].map(([source, destination]) => ({
                  sourceChain: "spark",
                  sourceAsset: source.asset,
                  destinationChain: "spark",
                  destinationAsset: destination.asset,
                  source,
                  destination,
                  limits: {
                    exactIn: {
                      supported: true,
                      requestAmount: { minAmountSmallest: source.asset === "BTC" ? "1200" : null },
                    },
                  },
                })),
              );
            case "ORCHESTRA_GET_ESTIMATE":
              buying = request.data?.sourceAsset === "USDB";
              return reply({
                estimatedOut: buying ? "21000" : "4550000",
                feeAsset: "USDB",
                totalFeeAmount: "16811",
                route: buying ? ["USDB", "BTC"] : ["BTC", "USDB"],
              });
            case "ORCHESTRA_SPARK_QUOTE":
              return reply({
                quoteId: "q-orchestra",
                amountOut: buying ? 21500 : 4570000,
                expiresAt: Date.now() + 120000,
                fee: 18000,
                feeAsset: "USDB",
                minimumOut: buying ? 21285 : 4524300,
              });
            case "ORCHESTRA_SPARK_FUND":
              funded = true;
              return reply({
                quoteId: "q-orchestra",
                status: "processing",
                sourceAsset: buying ? "USDB" : "BTC",
                amountIn: buying ? 10000000 : 10000,
                orderId: "ord-orchestra",
              });
            case "ORCHESTRA_SPARK_STATUS":
              if (resuming) {
                resuming = false;
                return reply({
                  quoteId: "q-orchestra",
                  status: "processing",
                  sourceAsset: "USDB",
                  amountIn: 10000000,
                  orderId: "ord-orchestra",
                });
              }
              return reply(
                funded
                  ? {
                      quoteId: "q-orchestra",
                      status: "completed",
                      sourceAsset: buying ? "USDB" : "BTC",
                      amountIn: buying ? 10000000 : 10000,
                      amountOut: buying ? "21503" : "4571000",
                      orderId: "ord-orchestra",
                    }
                  : null,
              );
            case "GET_BTKN_TOKEN_METADATA_INDEX":
              return reply({});
            case "GET_NODE_INFO":
              return reply({ pubkey: "02" + "11".repeat(32), local_balance_sat: 412300 });
            case "GET_BTC_PRICE_MULTI":
              return reply({ USD: 65_000 });
            case "GET_ONCHAIN_BALANCE":
              return reply({ confirmed: 412_300, unconfirmed: 0, total: 412_300 });
            case "MAKER_V2_GET_STATE":
              if (options.stallMakerState) return undefined;
              if (makerStateFailures-- > 0) return reply({ error: "state unavailable" });
              return reply({
                configured: true,
                makerUrl: "https://maker-next.mutinynet.kaleidoswap.com/v2",
                swapEnvironments: options.swapEnvironments ?? {
                  RGB_L1: "mutinynet",
                  RGB: "mutinynet",
                  SPARK: "mainnet",
                },
                attributed: false,
                apiKeyId: null,
                apiKeyEnvironment: null,
              });
            case "MAKER_V2_LIST_PAIRS":
              if (makerPairsFailures-- > 0) return reply({ error: "maker down" });
              return reply(pairs);
            case "MAKER_V2_LIST_SWAPS":
              return reply({ swaps });
            case "CREATE_INVOICE":
              invoiceAmount = Number(request.data?.amount ?? 0);
              return reply({
                // a decodable BOLT11 (the spec example): funding pins it by payment hash
                invoice:
                  "lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp",
              });
            case "MAKER_V2_QUOTE_SUBMARINE":
              return reply({
                id: "swap-playwright-1",
                pairId: "BTC/BTC",
                chain: "bitcoin",
                expectedAmount: invoiceAmount + Math.ceil((invoiceAmount * 0.5) / 100) + 180,
                invoiceAmount,
                funded: false,
              });
            case "MAKER_V2_FUND_SUBMARINE": {
              const lockup = invoiceAmount + Math.ceil((invoiceAmount * 0.5) / 100) + 180;
              swaps.unshift({
                id: "swap-playwright-1",
                pairId: "BTC/BTC",
                chain: "bitcoin",
                kind: "submarine",
                expectedAmount: lockup,
                invoiceAmount,
                funded: true,
                fundedTxid: "ab".repeat(32),
                status: "transaction.mempool",
                claimed: false,
                claimConfirmed: false,
                lockupLost: false,
                refundable: false,
                timedOut: false,
                refunded: false,
                createdAt: Date.now(),
              });
              return reply({ id: "swap-playwright-1", txid: "ab".repeat(32), amount: lockup });
            }
            case "MAKER_V2_SWAP_STATUS":
              return reply({ status: "transaction.mempool" });
          }
          return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
        }) as typeof chrome.runtime.sendMessage;
      }, options);
    },
  });
}

test("swaps Bitcoin to Lightning on the swap card, with no tabs and no invoice", async ({
  context,
  extensionId,
}) => {
  const page = await openMakerSwap(context, extensionId);
  await page.setViewportSize({ width: 400, height: 800 });
  await chooseSwapNetwork(page, "Mutinynet");

  const input = page.locator('[data-testid="swap-input-step"][data-swap-venue="maker"]');
  await expect(input).toBeVisible({ timeout: 15_000 });
  await expect(input).toHaveAttribute("data-swap-kind", "submarine");
  await expect(page.locator('[data-testid="swap-mode-tabs"]')).toHaveCount(0);
  await expect(page.getByText("Lightning invoice to pay")).toHaveCount(0);

  await input.locator('input[placeholder="0"]').fill("100000");
  await expect(input.getByText("KaleidoSwap maker")).toBeVisible();
  await shot(page, "1-input");

  await input
    .getByRole("button", { name: /Review/ })
    .last()
    .click();
  const review = page.locator('[data-testid="swap-review"][data-swap-venue="maker"]');
  await expect(review).toBeVisible();
  await expect(review.getByText("100,000 sat")).toBeVisible();
  await shot(page, "2-review");

  await review.getByRole("button", { name: /Confirm Swap/ }).click();
  const progress = page.locator('[data-testid="maker-swap-progress"]');
  await expect(progress).toBeVisible();
  await expect(progress).toHaveAttribute("data-phase", "pending");
  await expect(progress.getByText("Bitcoin sent")).toBeVisible();
  await shot(page, "3-progress");

  await progress.getByRole("button", { name: "Done" }).click();
  // A swap in flight finishes on its own: the swap screen lists only refunds.
  await expect(page.locator('[data-testid="swap-input-step"]')).toBeVisible();
  await expect(page.locator('[data-testid="maker-swaps-in-progress"]')).toHaveCount(0);
});

async function openSendWithMaker(context: BrowserContext, extensionId: string) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async () => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      protocols: { rgbL1: { network: "mainnet" } },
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
  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.addInitScript(() => {
        const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
        const w = window as unknown as { __makerCalls: string[] };
        w.__makerCalls = [];
        chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
          const request = message as { action?: string; data?: Record<string, unknown> };
          const callback = args.find(
            (argument): argument is (response: unknown) => void => typeof argument === "function",
          );
          const reply = (response: unknown) => {
            queueMicrotask(() => callback?.(response));
            return undefined;
          };
          if (request.action?.startsWith("MAKER_V2_")) w.__makerCalls.push(request.action);
          switch (request.action) {
            case "GET_WALLET_STATE":
              return reply({
                walletStatus: "connected",
                protocols: {
                  spark: "connected",
                  arkade: "unconfigured",
                  rgb: "unconfigured",
                  rgbL1: "connected",
                  liquid: "unconfigured",
                },
                rgbConfigured: false,
                rgbL1Configured: true,
                liquidConfigured: false,
                activeProtocol: "SPARK",
              });
            case "LIST_ALL_ASSETS":
            case "LIST_ASSETS":
              return reply([]);
            case "GET_NODE_INFO":
              return reply({});
            case "LIST_CHANNELS":
              return reply([]);
            case "DECODE_INVOICE":
              return reply({
                payment_hash: "ab".repeat(32),
                amount_msat: 25_000_000,
                amount: 25_000,
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                destination: "",
              });
            case "GET_BTC_PRICE_MULTI":
              return reply({ USD: 65_000 });
            case "GET_BTC_PRICE":
              return reply(65_000);
            case "GET_ONCHAIN_BALANCE":
              return reply({ confirmed: 412_300, unconfirmed: 0, total: 412_300 });
            case "MAKER_V2_GET_STATE":
              return reply({
                configured: true,
                makerUrl: "https://maker.signet.kaleidoswap.com/v2",
                swapEnvironments: { RGB_L1: "mutinynet", RGB: "mutinynet", SPARK: "mainnet" },
                attributed: false,
                apiKeyId: null,
                apiKeyEnvironment: null,
              });
            case "MAKER_V2_LIST_PAIRS":
              return reply({
                submarine: {
                  BTC: {
                    BTC: {
                      limits: { minimal: 25_000, maximal: 1_000_000 },
                      fees: { percentage: 0.5, minerFees: 180 },
                    },
                  },
                },
                reverse: {},
                chain: {},
              });
            case "MAKER_V2_QUOTE_SUBMARINE":
              return reply({
                id: "swap-playwright-2",
                pairId: "BTC/BTC",
                chain: "bitcoin",
                expectedAmount: 25_305,
                invoiceAmount: 25_000,
                funded: false,
              });
            case "MAKER_V2_FUND_SUBMARINE":
              return reply({ id: "swap-playwright-2", txid: "cd".repeat(32), amount: 25_305 });
          }
          return (originalSendMessage as (...passthrough: unknown[]) => unknown)(message, ...args);
        }) as typeof chrome.runtime.sendMessage;
      });
    },
  });
  await page.setViewportSize({ width: 400, height: 800 });
  await expect(page.getByTestId("bottom-nav-dashboard")).toBeVisible({ timeout: 15_000 });
  return page;
}

test("names the minimum next to a too low amount and fills it in", async ({
  context,
  extensionId,
}) => {
  const page = await openMakerSwap(context, extensionId);
  await page.setViewportSize({ width: 400, height: 800 });
  await chooseSwapNetwork(page, "Mutinynet");

  const input = page.locator('[data-testid="swap-input-step"][data-swap-venue="maker"]');
  await expect(input).toBeVisible({ timeout: 15_000 });
  const amount = input.locator('input[placeholder="0"]');
  await amount.fill("1000");
  // The 25,000 sat minimum plus the maker's fees: 0.5% and 180 sat.
  await expect(input.getByText("The minimum for this swap is 25,305 sat.")).toBeVisible();
  await expect(input.getByRole("button", { name: /Amount too low/ })).toBeDisabled();

  await input.getByRole("button", { name: "Use minimum" }).click();
  await expect(amount).toHaveValue("25,305");
  await expect(input.getByRole("button", { name: /Review/ }).last()).toBeEnabled();
});

test("pays a Lightning invoice from Bitcoin through a swap", async ({ context, extensionId }) => {
  const page = await openSendWithMaker(context, extensionId);
  await page.getByTestId("dashboard-action-withdraw").click();
  await page
    .getByTestId("withdraw-destination-input")
    .fill(lightningBolt11Fixture({ hrp: "lnbc250u", timestamp: Math.floor(Date.now() / 1000) }));

  const swapRoute = page.getByTestId("withdraw-route-rgb_l1");
  await expect(swapRoute).toBeVisible({ timeout: 20_000 });
  await expect(swapRoute).toContainText("swap + on-chain fee");
  await swapRoute.click();
  await shot(page, "5-send-pay-from");

  await page
    .getByRole("button", { name: /Review/ })
    .last()
    .click();
  await expect(page.getByText("Swap fee")).toBeVisible();
  await shot(page, "6-send-review");
});

test("swaps on mainnet by default and switches network in the header", async ({
  context,
  extensionId,
}) => {
  const page = await openMakerSwap(context, extensionId);
  await page.setViewportSize({ width: 400, height: 800 });
  const badge = page.getByTestId("swap-network-badge");
  await expect(badge).toHaveText("Mainnet");
  await expect(page.locator('[data-swap-venue="maker"]')).toHaveCount(0);
  await expect(page.getByText(/11,111/).first()).toBeVisible();
  await expect(page.getByText(/412,300/)).toHaveCount(0);

  await badge.click();
  await shot(page, "7-network-menu");
  await page.getByRole("option", { name: "Mutinynet", exact: true }).click();

  await expect(badge).toHaveText("Mutinynet");
  const input = page.locator('[data-testid="swap-input-step"][data-swap-venue="maker"]');
  await expect(input).toBeVisible();
  await expect(input.getByText(/412,300/)).toBeVisible();
  await expect(page.getByText(/11,111/)).toHaveCount(0);

  // Settings shows the same choice, and it outlives the popup.
  await page.getByTestId("bottom-nav-settings").click();
  await expect(page.getByTestId("settings-swap-network")).toContainText("Mutinynet");
  await page.reload();
  await expect(page.getByTestId("bottom-nav-swap")).toBeVisible();
  await page.getByTestId("bottom-nav-swap").click();
  await expect(badge).toHaveText("Mutinynet");
});

test("keeps the header and navigation while swaps are loading", async ({
  context,
  extensionId,
}) => {
  const page = await openMakerSwap(context, extensionId, { stallMakerState: true });
  await page.setViewportSize({ width: 400, height: 800 });
  await expect(page.getByRole("status").filter({ hasText: "Loading swaps" })).toBeVisible();
  await shot(page, "8-loading");
  // A load that drags on says so and can be retried.
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 12_000 });
  await shot(page, "9-loading-slow");
  await expect(page.getByTestId("bottom-nav-swap")).toBeVisible();
  await page.getByTestId("bottom-nav-settings").click();
  await expect(page.getByTestId("bottom-nav-swap")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Loading swaps" })).toHaveCount(0);
});

test("offers Mainnet and Mutinynet only, and says when Mutinynet has no swaps", async ({
  context,
  extensionId,
}) => {
  // The only test account is on public Signet, which no maker serves.
  const page = await openMakerSwap(context, extensionId, {
    swapEnvironments: { RGB_L1: "signet", SPARK: "mainnet" },
  });
  await page.setViewportSize({ width: 400, height: 800 });
  await page.getByTestId("swap-network-badge").click();
  await expect(page.getByRole("option")).toHaveText(["Mainnet", "Mutinynet"]);
  await page.getByRole("option", { name: "Mutinynet", exact: true }).click();

  await expect(page.getByTestId("swap-network-badge")).toHaveText("Mutinynet");
  const empty = page.getByTestId("swap-unavailable");
  await expect(empty).toHaveAttribute("data-reason", "no-accounts");
  await expect(empty).toContainText("No swaps available on Mutinynet");
  await shot(page, "10-no-accounts");

  // The way out is one tap: the network that does have an account.
  await empty.getByRole("button", { name: "Switch to Mainnet" }).click();
  await expect(page.getByTestId("swap-network-badge")).toHaveText("Mainnet");
  await expect(page.getByText(/11,111/).first()).toBeVisible();
});

test("says the maker is unreachable, and Try again loads its routes", async ({
  context,
  extensionId,
}) => {
  const page = await openMakerSwap(context, extensionId, {
    failMakerPairs: 1,
    swapEnvironments: { RGB_L1: "mutinynet", RGB: "mutinynet" },
  });
  await page.setViewportSize({ width: 400, height: 800 });
  const failed = page.getByTestId("swap-unavailable");
  await expect(failed).toHaveAttribute("data-reason", "unreachable", { timeout: 15_000 });
  await expect(failed).toContainText("KaleidoSwap can't be reached");
  await shot(page, "11-unreachable");

  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.locator('[data-testid="swap-input-step"][data-swap-venue="maker"]'),
  ).toBeVisible();
});

test("names Flashnet when Orchestra routes cannot be loaded", async ({ context, extensionId }) => {
  const page = await openMakerSwap(context, extensionId, { failFlashnet: true });
  await page.setViewportSize({ width: 400, height: 800 });
  const failed = page.getByTestId("swap-unavailable");
  await expect(failed).toContainText("Flashnet can't be reached", { timeout: 15_000 });
  await expect(failed.getByRole("button", { name: "Switch to Mutinynet" })).toBeVisible();
});

test("recovers when the swap networks could not be read", async ({ context, extensionId }) => {
  const page = await openMakerSwap(context, extensionId, { failMakerState: 1 });
  const failed = page.getByTestId("swap-unavailable");
  await expect(failed).toHaveAttribute("data-reason", "load-failed", { timeout: 15_000 });
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(/11,111/).first()).toBeVisible();
});

test("resumes a funded Orchestra swap when route discovery is offline", async ({
  context,
  extensionId,
}) => {
  const page = await openMakerSwap(context, extensionId, {
    failFlashnet: true,
    resumeOrchestra: true,
  });
  await expect(page.getByText("Settling on Spark…")).toBeVisible();
  await expect(page.getByTestId("swap-success-to-amount")).toHaveText("21,503 sats", {
    timeout: 10000,
  });
  const calls = await page.evaluate(() =>
    (window as unknown as { orchestraCalls: { action: string }[] }).orchestraCalls.map(
      (c) => c.action,
    ),
  );
  expect(calls).not.toContain("ORCHESTRA_SPARK_QUOTE");
  expect(calls).not.toContain("ORCHESTRA_SPARK_FUND");
});

for (const direction of ["BTC", "USDB"] as const) {
  test(`Orchestra swaps Spark ${direction} on the existing swap card`, async ({
    context,
    extensionId,
  }) => {
    const page = await openMakerSwap(context, extensionId);
    await page.setViewportSize({ width: 400, height: 800 });
    const input = page.getByTestId("swap-input-step");
    await expect(input.getByText(/11,111/).first()).toBeVisible();
    const buying = direction === "USDB";
    if (buying) await page.getByTitle("Flip assets").click();
    await expect(input).toHaveAttribute("data-from-ticker", direction);
    const field = input.locator('input[placeholder="0"]');
    if (!buying) {
      await field.fill("100");
      await expect(input.getByText(/Minimum 1,200 sats/)).toBeVisible();
    }
    await field.fill(buying ? "10" : "10000");
    const summary = input.getByTestId("swap-quote-summary");
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    await summary.click();
    await expect(input.getByText("Flashnet Orchestra")).toBeVisible();
    await expect(input.getByText("0.016811 USDB")).toBeVisible();
    const actions = () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              orchestraCalls: { action: string; data: Record<string, unknown> }[];
            }
          ).orchestraCalls,
      );
    const before = await actions();
    expect(before.map((c) => c.action)).not.toContain("ORCHESTRA_SPARK_QUOTE");
    expect(before.find((c) => c.action === "ORCHESTRA_GET_ESTIMATE")?.data).toMatchObject({
      sourceChain: "spark",
      destinationChain: "spark",
      sourceAsset: direction,
      destinationAsset: buying ? "BTC" : "USDB",
      amount: buying ? "10000000" : "10000",
    });
    await shot(page, `orchestra-${direction}-input`);
    await input.getByRole("button", { name: "Review", exact: true }).click();
    const review = page.getByTestId("swap-review");
    await expect(review).toHaveAttribute("data-quote-id", "q-orchestra");
    await expect(review.getByText(buying ? "21,500" : "4.57", { exact: true })).toBeVisible();
    await expect(review.getByText("0.018 USDB")).toBeVisible();
    await expect(review.getByText(buying ? "21,285 sats" : "4.5243 USDB")).toBeVisible();
    await shot(page, `orchestra-${direction}-review`);
    await review.getByRole("button", { name: "Confirm Swap" }).click();
    await expect(page.getByText("Settling on Spark…")).toBeVisible();
    await expect(page.getByTestId("swap-success-to-amount")).toHaveText(
      buying ? "21,503 sats" : "4.571 USDB",
      { timeout: 10000 },
    );
    const calls = await actions();
    expect(calls.filter((c) => c.action === "ORCHESTRA_SPARK_FUND").map((c) => c.data)).toEqual([
      { quoteId: "q-orchestra" },
    ]);
    expect(calls.filter((c) => c.action === "ORCHESTRA_SPARK_QUOTE")).toHaveLength(1);
    expect(
      calls.filter((c) =>
        /FLASHNET_(GET_POOLS|GET_MIN_AMOUNTS|SIMULATE_SWAP|EXECUTE_SWAP)/.test(c.action),
      ),
    ).toEqual([]);
  });
}
