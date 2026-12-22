import type { BrowserContext, Page } from "@playwright/test";

import { expect, openPopup } from "../fixtures/extension";

/*
 * Deterministic seeded swap flow for the swap-icon size suites.
 * Placeholder-only storage, preset beta-notice acknowledgment, and a stubbed
 * chrome.runtime.sendMessage; no real credentials, endpoints, tickers, or
 * funded state.
 *
 * The TEST artwork is a clean 64x64 PNG (436 bytes, sha256
 * 32c67460580f5bf7be223e631f378e992c9191777e10b5a019b6361eb5739fb2): a blue
 * disc inscribed in the square with transparent corners and a white "T"
 * glyph — no matte, no border. SwapAssetIcon forwards only a ticker to
 * kaleido-ui AssetIcon, which resolves TEST to its production CDN URL; the
 * harness fulfills that exact request with this raster via page.route, so
 * the production <img alt="TEST icon"> decodes it through Chromium's normal
 * image pipeline.
 */
export const CLEAN_TEST_ICON_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABe0lEQVR42u2bO04DMRCGPSPo00GDkKjCIajp0lJQpYrEOZA4A9fYnooyF0CKlGaVG4BEBakiRQZje/3Anvm33Dx2vm9+j5TIJlPpuli8fce8fxzmVKMuagX4v4RQ6+ClRVAv4KVEUG/guUVQr+C5RLAE+JSaWAJ8Sm0kATxlSbBE+JiaWSJ8TO1slF8stfuhDCwZPoSFpcP7mDADNHT/LzYkQEv3XYxIgKbu/8Z6Uuohr89X5vL8NNv3LR935mX9XiYBmrpvpwAzQLuAYjPgZrV1vvb0cGbub2c/7l/fbczH51fdBGhc/8dzADMAAiAAAiAAAiAAAiAAArQKqLUbq8VrHOaEBEAABNTbldna+jfmaIuMtj9GDgLYvqEJHjPAFqAhBTYjEuAzJLn7SIBLgMQUuJg49gOS4L1LQIIEHwNmQKrBnrsfnIAeJYTWHA3W+o+m2GZx6Qe0DD95CLYoYWpNODaXqxC1Bydri2j26GxpEd0cns4lpNag3QMT46X5BmRikwAAAABJRU5ErkJggg==";

export const SWAP_PAYMENT_HASH = "ab".repeat(32);

export async function openSeededSwap(
  context: BrowserContext,
  extensionId: string,
  { deferConfirmSwap = false }: { deferConfirmSwap?: boolean } = {},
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
  const page = await openPopup(context, extensionId, {
    beforeGoto: async (popup) => {
      await popup.route("**/coinmarketcap-icons-cryptos/**/icons/test.png", (route) =>
        route.fulfill({
          status: 200,
          contentType: "image/png",
          body: Buffer.from(CLEAN_TEST_ICON_BASE64, "base64"),
        }),
      );
      await popup.addInitScript((deferConfirm) => {
        const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
        const paymentHash = "ab".repeat(32);
        const nodePubkey = `02${"11".repeat(32)}`;
        const deferConfirmSwap = deferConfirm;
        let lastQuote: {
          from_asset: { asset_id: string; amount: number };
          to_asset: { asset_id: string; amount: number };
        } | null = null;

        chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
          const request = message as { action?: string };
          const callback = args.find(
            (argument): argument is (response: unknown) => void => typeof argument === "function",
          );
          const reply = (response: unknown) => {
            queueMicrotask(() => callback?.(response));
            return undefined;
          };

          if (request.action === "MAKER_V2_GET_STATE")
            return reply({
              configured: false,
              makerUrl: null,
              attributed: false,
              apiKeyId: null,
              apiKeyEnvironment: null,
              swapEnvironments: { RGB: "mainnet" },
            });
          if (request.action === "GET_WALLET_STATE") {
            return reply({
              walletStatus: "connected",
              protocols: {
                spark: "unconfigured",
                arkade: "connected",
                rgb: "connected",
                rgbL1: "connected",
                liquid: "unconfigured",
              },
              rgbConfigured: true,
              rgbL1Configured: true,
              liquidConfigured: false,
              activeProtocol: "RGB",
            });
          }
          if (request.action === "LIST_ALL_ASSETS") return reply([]);
          if (request.action === "LIST_ASSETS") return reply([]);
          if (request.action === "GET_NODE_INFO") return reply({});
          if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65_000 });
          if (request.action === "GET_ONCHAIN_BALANCE") {
            return reply({ confirmed: 25_000, unconfirmed: 0, total: 25_000 });
          }
          if (request.action === "GET_ASSET_BALANCE") {
            return reply({
              settled: 100,
              future: 100,
              spendable: 100,
              offchain_outbound: 100,
              offchain_inbound: 100,
            });
          }
          if (request.action === "GET_NODE_PUBKEY") return reply({ pubkey: nodePubkey });
          if (request.action === "LIST_CHANNELS") return reply([]);
          if (request.action === "GET_TRADING_PAIRS") {
            return reply({
              pairs: [
                {
                  id: "BTC-TEST",
                  base: {
                    ticker: "BTC",
                    name: "Bitcoin",
                    precision: 8,
                    protocol_ids: { BTC: "BTC" },
                  },
                  quote: {
                    ticker: "TEST",
                    name: "Test Asset",
                    precision: 2,
                    protocol_ids: { RGB: "rgb:playwright-test-asset" },
                  },
                  routes: [{ from_layer: "BTC_LN", to_layer: "RGB_LN" }],
                  is_active: true,
                },
              ],
            });
          }
          if (request.action === "GET_MARKET_QUOTE") {
            const now = Math.floor(Date.now() / 1000);
            lastQuote = {
              from_asset: { asset_id: "BTC", amount: 1_000_000 },
              to_asset: { asset_id: "rgb:playwright-test-asset", amount: 8_450 },
            };
            return reply({
              rfq_id: "rfq-playwright-matte-test",
              from_asset: { ...lastQuote.from_asset, ticker: "BTC", precision: 8 },
              to_asset: { ...lastQuote.to_asset, ticker: "TEST", precision: 2 },
              price: 0.845,
              fee: { final_fee: 1, fee_asset_precision: 2 },
              timestamp: now,
              expires_at: now + 30,
            });
          }
          if (request.action === "INIT_SWAP" && lastQuote) {
            const quote = lastQuote;
            return reply({
              swapstring: `${quote.from_asset.amount}/${quote.from_asset.asset_id}/${quote.to_asset.amount}/${quote.to_asset.asset_id}/x/${paymentHash}`,
              payment_hash: paymentHash,
            });
          }
          if (request.action === "TAKER_WHITELIST") return reply({ success: true });
          if (request.action === "CONFIRM_SWAP") {
            if (deferConfirmSwap) {
              // Park the flow on the processing screen's "execute" stage.
              setTimeout(() => callback?.({ status: "success" }), 30_000);
              return undefined;
            }
            return reply({ status: "success" });
          }

          return Reflect.apply(originalSendMessage, chrome.runtime, [message, ...args]);
        }) as typeof chrome.runtime.sendMessage;
      }, deferConfirmSwap);
    },
  });

  await page.setViewportSize({ width: 400, height: 800 });
  await expect(page.locator('[data-testid="swap-input-step"]')).toBeVisible({ timeout: 15_000 });
  return page;
}

/** Drive the seeded swap input step to a reviewable BTC→TEST quote. */
export async function enterSwapReview(page: Page) {
  const inputStep = page.locator('[data-testid="swap-input-step"]');
  await expect(inputStep).toHaveAttribute("data-from-ticker", "BTC");
  await expect(inputStep).toHaveAttribute("data-to-ticker", "TEST");
  await inputStep.locator('input[placeholder="0"]').fill("1000");
  await inputStep.getByText("Provider", { exact: true }).waitFor({ state: "visible" });
  await inputStep
    .getByRole("button", { name: "Review", exact: true })
    .last()
    .click();
  await expect(page.locator('[data-testid="swap-review"]')).toBeVisible();
}
