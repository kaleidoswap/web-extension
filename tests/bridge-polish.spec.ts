import type { BrowserContext } from "@playwright/test";
import { expect, openPopup, test } from "./fixtures/extension";

async function seedBridge(context: BrowserContext) {
  const [background] = context.serviceWorkers();
  await background.evaluate(async () => {
    await chrome.storage.local.set({
      firstTimeSetup: true,
      password_hash: "playwright-placeholder",
      master_mnemonic_encrypted: "playwright-placeholder",
      popupUiState: JSON.stringify({
        onboardingStep: "welcome",
        lastUnlockedView: "bridge",
        dashboardTab: "assets",
        depositPreSelectedAssetId: null,
        withdrawPreSelectedAssetId: null,
        selectedAssetId: null,
        selectedAsset: null,
      }),
    });
  });
}

test.describe("Bridge polish", () => {
  test("keeps the title aligned with the back control at popup width", async ({ context, extensionId }) => {
    await seedBridge(context);
    const page = await openPopup(context, extensionId, {
      beforeGoto: async (popup) => {
        await popup.addInitScript(() => {
          const originalFetch = window.fetch.bind(window);
          window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).includes("/v1/orchestration/routes")) {
              return new Response(JSON.stringify({ routes: [{
                sourceChain: "bitcoin", sourceAsset: "BTC",
                destinationChain: "spark", destinationAsset: "BTC",
                source: { chain: "bitcoin", asset: "BTC", decimals: 8 },
                destination: { chain: "spark", asset: "BTC", decimals: 8 },
                fixedEligible: true, exactOutEligible: true,
              }] }), { status: 200, headers: { "content-type": "application/json" } });
            }
            return originalFetch(input, init);
          }) as typeof window.fetch;
          const original = chrome.runtime.sendMessage.bind(chrome.runtime);
          chrome.runtime.sendMessage = ((message: unknown, ...args: unknown[]) => {
            const request = message as { action?: string };
            const callback = args.find((arg): arg is (value: unknown) => void => typeof arg === "function");
            const reply = (value: unknown) => {
              queueMicrotask(() => callback?.(value));
              return undefined;
            };
            if (request.action === "GET_WALLET_STATE") {
              return reply({
                walletStatus: "connected",
                protocols: { spark: "connected", arkade: "unconfigured", rgb: "unconfigured", rgbL1: "unconfigured", liquid: "unconfigured" },
                rgbConfigured: false,
                rgbL1Configured: false,
                liquidConfigured: false,
                activeProtocol: "SPARK",
              });
            }
            if (request.action === "GET_ONCHAIN_BALANCE") return reply({ confirmed: 250000, unconfirmed: 0, total: 250000 });
            if (request.action === "LIST_ALL_ASSETS" || request.action === "LIST_ASSETS") return reply([]);
            if (request.action === "GET_NODE_INFO") return reply({});
            if (request.action === "GET_BTC_PRICE_MULTI") return reply({ USD: 65000 });
            return Reflect.apply(original, chrome.runtime, [message, ...args]);
          }) as typeof chrome.runtime.sendMessage;
        });
      },
    });
    await page.setViewportSize({ width: 400, height: 800 });
    const banner = page.getByRole("banner");
    await expect(banner.getByText("Bridge", { exact: true })).toBeVisible({ timeout: 15000 });
    const back = banner.getByRole("button", { name: /back/i });
    const title = banner.getByText("Bridge", { exact: true });
    const [backBox, titleBox] = await Promise.all([back.boundingBox(), title.boundingBox()]);
    expect(backBox).not.toBeNull();
    expect(titleBox).not.toBeNull();
    expect(titleBox!.x).toBeLessThan(100);
    expect(titleBox!.x).toBeGreaterThan(backBox!.x);
  });
});
