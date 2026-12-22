import { chromium, expect, test } from "@playwright/test";
import path from "node:path";
import { createPrivateProfileDir, removePrivateProfileDir, openPopup } from "./fixtures/extension";
import { OnboardingPage } from "./helpers/page-objects/onboarding";

test("live RGB Mutinynet to public Signet connection", async () => {
  test.skip(process.env.RGB_NETWORK_SWITCH_LIVE !== "1", "read-only public indexer opt-in");
  test.setTimeout(240_000);
  const profile = await createPrivateProfileDir();
  const dist = path.resolve(process.env.RGB_TEST_DIST || "dist");
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    locale: "en-US",
    args: [
      "--headless=new",
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      "--no-sandbox",
      "--host-resolver-rules=MAP vss.kaleidoswap.com ~NOTFOUND",
    ],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const page = await openPopup(context, worker.url().split("/")[2]);
    await new OnboardingPage(page).completeCreateOnboarding("RgbNetworkQA!2026");
    for (const [network, indexerUrl] of [
      ["mutinynet", "https://esplora.mutinynet.kaleidoswap.com"],
      ["signet", "https://esplora.signet-next.kaleidoswap.com"],
    ]) {
      const started = Date.now();
      const response = await page.evaluate(
        async ({ network, indexerUrl }) => {
          return await new Promise<Record<string, unknown>>((resolve) => {
            chrome.runtime.sendMessage(
              {
                action: "CONNECT_PROTOCOL",
                data: {
                  protocol: "RGB_L1",
                  config: {
                    protocol: "RGB_L1",
                    network,
                    indexerUrl,
                    vssEnabled: false,
                    transportEndpoints: ["rpcs://proxy.iriswallet.com/0.2/json-rpc"],
                  },
                },
              },
              resolve,
            );
          });
        },
        { network, indexerUrl },
      );
      console.log(
        JSON.stringify({
          network,
          elapsedMs: Date.now() - started,
          success: response.success,
          error: response.error,
        }),
      );
      expect(response.error).toBeUndefined();
      expect(response.success).toBe(true);
      const storedNetwork = await page.evaluate(
        async () => (await chrome.storage.local.get("protocols")).protocols?.rgbL1?.network,
      );
      expect(storedNetwork).toBe(network);
    }
  } finally {
    await context.close();
    await removePrivateProfileDir(profile);
  }
});
