import type { BrowserContext, Page, Worker } from "@playwright/test";
import { test, expect } from "./fixtures/extension";
import { onboardUnlockedWallet } from "./helpers/unlocked-wallet";

const DAPP_ORIGIN = "http://localhost:37650";

async function getBackground(context: BrowserContext): Promise<Worker> {
  let background = context.serviceWorkers()[0];
  if (!background) {
    background = await context.waitForEvent("serviceworker", { timeout: 30000 });
  }
  return background;
}

async function clearExtensionStorage(context: BrowserContext) {
  const background = await getBackground(context);
  await background.evaluate(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.session.clear();
  });
}

async function approveDappOrigin(context: BrowserContext) {
  const background = await getBackground(context);
  await background.evaluate(async (origin) => {
    await chrome.storage.local.set({
      webappPermissions: {
        [origin]: {
          origin,
          approvedAt: Date.now(),
          // Full access, as a wallet connect stores it.
          methods: [
            "readWallet",
            "makeInvoice",
            "sendPayment",
            "signMessage",
            "signPsbt",
            "sendBitcoin",
            "issueAsset",
            "trade",
            "nostr",
          ],
        },
      },
    });
  }, DAPP_ORIGIN);
}

async function routePage(context: BrowserContext, path: string, body: string) {
  await context.route(`${DAPP_ORIGIN}${path}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      body,
    });
  });
}

async function openDapp(context: BrowserContext, path = "/dapp.html"): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${DAPP_ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () =>
      typeof (window as any).webln !== "undefined" && typeof (window as any).webbtc !== "undefined",
    null,
    { timeout: 15000 },
  );
  return page;
}

async function triggerProviderEnable(page: Page, providerName: "webln" | "webbtc" | "rgb") {
  return page.evaluate(async (name) => {
    try {
      await (window as any)[name].enable();
      return { ok: true, enabled: Boolean((window as any)[name].enabled) };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        code:
          error && typeof error === "object" && "code" in error
            ? String((error as { code?: unknown }).code)
            : undefined,
      };
    }
  }, providerName);
}

test.describe("dApp provider browser integration", () => {
  test.beforeEach(async ({ context }) => {
    await clearExtensionStorage(context);
  });

  // Providers are injected at top level ONLY. `manifest.json` sets
  // `all_frames: false` and `getWebAppSenderContext` rejects sub-frames
  // (`frameId !== 0`) so a cross-origin iframe embedded on an approved page
  // cannot inherit that page's approvals, allowance, or Nostr consent.
  // This test guards that boundary — it previously asserted the opposite,
  // which was the pre-fix behaviour.
  test("injects webln and webbtc into top-level pages but not iframes", async ({ context }) => {
    await routePage(
      context,
      "/iframe.html",
      "<!doctype html><html><body><h1>iframe dApp</h1></body></html>",
    );
    await routePage(
      context,
      "/dapp.html",
      '<!doctype html><html><body><iframe src="/iframe.html"></iframe></body></html>',
    );

    const page = await openDapp(context);
    const frame = page.frame({ url: `${DAPP_ORIGIN}/iframe.html` });
    expect(frame).toBeTruthy();

    const readProviders = () => ({
      hasWebln: typeof (window as any).webln?.enable === "function",
      hasWebbtc: typeof (window as any).webbtc?.sendTransaction === "function",
      hasRgb: typeof (window as any).rgb?.blindReceive === "function",
      hasRgbWebln: typeof (window as any).rgbwebln,
    });

    expect(await page.evaluate(readProviders)).toEqual({
      hasWebln: true,
      hasWebbtc: true,
      hasRgb: true,
      hasRgbWebln: "undefined",
    });

    // Give injection a window to happen before asserting it did not — a bare
    // read could pass simply by racing the content script.
    await page.waitForTimeout(2000);

    expect(await frame!.evaluate(readProviders)).toEqual({
      hasWebln: false,
      hasWebbtc: false,
      hasRgb: false,
      hasRgbWebln: "undefined",
    });
  });

  test("locks provider globals and exposes the expected WebLN/WebBTC surface", async ({
    context,
  }) => {
    await routePage(context, "/dapp.html", "<!doctype html><html><body>dApp</body></html>");
    const page = await openDapp(context);

    const surface = await page.evaluate(async () => {
      const originalWebln = (window as any).webln;
      const originalWebbtc = (window as any).webbtc;
      try {
        (window as any).webln = { hijacked: true };
        (window as any).webbtc = { hijacked: true };
      } catch {
        /* assignment throws in some strict-mode paths */
      }

      let lnurlError: { message: string; code?: string } | undefined;
      try {
        await (window as any).webln.lnurl("alice@example.com");
      } catch (error) {
        lnurlError = {
          message: error instanceof Error ? error.message : String(error),
          code:
            error && typeof error === "object" && "code" in error
              ? String((error as { code?: unknown }).code)
              : undefined,
        };
      }

      return {
        webLnStillLocked: (window as any).webln === originalWebln,
        webBtcStillLocked: (window as any).webbtc === originalWebbtc,
        webLnDescriptor: {
          writable: Object.getOwnPropertyDescriptor(window, "webln")?.writable,
          configurable: Object.getOwnPropertyDescriptor(window, "webln")?.configurable,
        },
        webBtcDescriptor: {
          writable: Object.getOwnPropertyDescriptor(window, "webbtc")?.writable,
          configurable: Object.getOwnPropertyDescriptor(window, "webbtc")?.configurable,
        },
        webLnMethods: [
          "enable",
          "getInfo",
          "sendPayment",
          "makeInvoice",
          "signMessage",
          "verifyMessage",
          "lnurl",
          "request",
          "getBalance",
        ].filter((method) => typeof (window as any).webln[method] === "function"),
        webBtcMethods: [
          "enable",
          "getInfo",
          "getAddress",
          "sendPayment",
          "signPsbt",
          "sendTransaction",
        ].filter((method) => typeof (window as any).webbtc[method] === "function"),
        hasWebbtcSendPayment: typeof (window as any).webbtc.sendPayment,
        hasWebbtcSignPsbt: typeof (window as any).webbtc.signPsbt,
        lnurlError,
      };
    });

    expect(surface.webLnStillLocked).toBe(true);
    expect(surface.webBtcStillLocked).toBe(true);
    // Read-only so a page cannot swap it by assignment, configurable so a
    // wallet injected after us can define its own provider.
    expect(surface.webLnDescriptor).toEqual({ writable: false, configurable: true });
    expect(surface.webBtcDescriptor).toEqual({ writable: false, configurable: true });
    expect(surface.webLnMethods).toEqual([
      "enable",
      "getInfo",
      "sendPayment",
      "makeInvoice",
      "signMessage",
      "verifyMessage",
      "lnurl",
      "request",
      "getBalance",
    ]);
    expect(surface.webBtcMethods).toEqual([
      "enable",
      "getInfo",
      "getAddress",
      "sendPayment",
      "signPsbt",
      "sendTransaction",
    ]);
    expect(surface.hasWebbtcSendPayment).toBe("function");
    expect(surface.hasWebbtcSignPsbt).toBe("function");
    expect(surface.lnurlError).toMatchObject({
      code: "NOT_ENABLED",
      message: "Provider is not enabled. Call enable() first.",
    });
  });

  test("exposes the window.rgb surface and gates it on enable()", async ({ context }) => {
    await routePage(context, "/dapp.html", "<!doctype html><html><body>dApp</body></html>");
    const page = await openDapp(context);

    const surface = await page.evaluate(async () => {
      const originalRgb = (window as any).rgb;
      try {
        (window as any).rgb = { hijacked: true };
      } catch {
        /* assignment throws in some strict-mode paths */
      }

      let gateError: { message: string; code?: string } | undefined;
      try {
        await (window as any).rgb.listAssets();
      } catch (error) {
        gateError = {
          message: error instanceof Error ? error.message : String(error),
          code:
            error && typeof error === "object" && "code" in error
              ? String((error as { code?: unknown }).code)
              : undefined,
        };
      }

      return {
        rgbStillLocked: (window as any).rgb === originalRgb,
        rgbDescriptor: {
          writable: Object.getOwnPropertyDescriptor(window, "rgb")?.writable,
          configurable: Object.getOwnPropertyDescriptor(window, "rgb")?.configurable,
        },
        rgbMethods: [
          "enable",
          "isEnabled",
          "getInfo",
          "getAddress",
          "blindReceive",
          "witnessReceive",
          "createUtxos",
          "getBtcBalance",
          "refresh",
          "cancelReceive",
          "getAssetMetadata",
          "signPsbt",
          "issueAsset",
          "listAssets",
          "getAssetBalance",
          "sendAsset",
          "makeLnInvoice",
          "payLnInvoice",
          "listTransfers",
          "getTransferStatus",
          "decodeRgbInvoice",
          "getReceivedMint",
          "burnAsset",
          "getConsignment",
          "on",
          "off",
        ].filter((method) => typeof (window as any).rgb[method] === "function"),
        gateError,
      };
    });

    expect(surface.rgbStillLocked).toBe(true);
    expect(surface.rgbDescriptor).toEqual({ writable: false, configurable: true });
    expect(surface.rgbMethods).toEqual([
      "enable",
      "isEnabled",
      "getInfo",
      "getAddress",
      "blindReceive",
      "witnessReceive",
      "createUtxos",
      "getBtcBalance",
      "refresh",
      "cancelReceive",
      "getAssetMetadata",
      "signPsbt",
      "issueAsset",
      "listAssets",
      "getAssetBalance",
      "sendAsset",
      "makeLnInvoice",
      "payLnInvoice",
      "listTransfers",
      "getTransferStatus",
      "decodeRgbInvoice",
      "getReceivedMint",
      "burnAsset",
      "getConsignment",
      "on",
      "off",
    ]);
    expect(surface.gateError).toMatchObject({
      code: "NOT_ENABLED",
      message: "Provider is not enabled. Call enable() first.",
    });
  });

  test("page scripts cannot swap or patch providers, but a later wallet can define its own", async ({
    context,
  }) => {
    await routePage(context, "/dapp.html", "<!doctype html><html><body>dApp</body></html>");
    const page = await openDapp(context);

    const result = await page.evaluate(() => {
      const keys = ["webln", "webbtc", "rgb"] as const;
      const w = window as any;
      return keys.map((key) => {
        const original = w[key];
        const originalEnable = original.enable;

        let assignThrew = false;
        try {
          (function strictAssign() {
            "use strict";
            w[key] = { hijacked: true };
          })();
        } catch {
          assignThrew = true;
        }
        const survivesAssignment = w[key] === original;

        try {
          original.enable = () => Promise.resolve({ hijacked: true });
        } catch {
          /* frozen object rejects writes in strict mode */
        }
        const methodsPatched = w[key].enable !== originalEnable;

        const laterWallet = { name: `later-${key}` };
        Object.defineProperty(window, key, {
          value: laterWallet,
          writable: false,
          configurable: true,
          enumerable: true,
        });
        const laterWalletInstalled = w[key] === laterWallet;

        return {
          key,
          assignThrew,
          survivesAssignment,
          frozen: Object.isFrozen(original),
          methodsPatched,
          laterWalletInstalled,
        };
      });
    });

    expect(result).toEqual(
      ["webln", "webbtc", "rgb"].map((key) => ({
        key,
        assignThrew: true,
        survivesAssignment: true,
        frozen: true,
        methodsPatched: false,
        laterWalletInstalled: true,
      })),
    );
  });

  // window.rgb is one slot, so a second RGB wallet would lose it silently.
  // The wallet must also announce itself and keep answering later requests.
  test("announces the RGB provider for discovery", async ({ context }) => {
    await routePage(context, "/dapp.html", "<!doctype html><html><body>dApp</body></html>");
    const page = await openDapp(context);

    const announced = await page.evaluate(async () => {
      const seen: Array<{ rdns: string; name: string; sameAsWindowRgb: boolean }> = [];
      window.addEventListener("rgb:announceProvider", (event) => {
        const detail = (event as CustomEvent).detail;
        seen.push({
          rdns: detail?.info?.rdns,
          name: detail?.info?.name,
          sameAsWindowRgb: detail?.provider === (window as any).rgb,
        });
      });
      // A page that loaded after the wallet asks, and the wallet answers.
      window.dispatchEvent(new Event("rgb:requestProvider"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      return seen;
    });

    expect(announced.length).toBeGreaterThan(0);
    expect(announced[0]).toMatchObject({
      rdns: "com.kaleidoswap.extension",
      name: "KaleidoSwap",
      sameAsWindowRgb: true,
    });
  });

  for (const providerName of ["webln", "webbtc", "rgb"] as const) {
    test(`enables ${providerName} through the real bridge for a pre-approved origin`, async ({
      context,
      extensionId,
    }) => {
      test.setTimeout(150_000);
      await onboardUnlockedWallet(context, extensionId);
      await approveDappOrigin(context);
      await routePage(context, "/dapp.html", "<!doctype html><html><body>dApp</body></html>");
      const page = await openDapp(context);

      const enableResult = triggerProviderEnable(page, providerName);

      await expect(enableResult).resolves.toEqual({ ok: true, enabled: true });
    });
  }

  test("returns a background LNURL error instead of timing out after enable", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(150_000);
    await onboardUnlockedWallet(context, extensionId);
    await approveDappOrigin(context);
    await routePage(context, "/dapp.html", "<!doctype html><html><body>dApp</body></html>");
    const page = await openDapp(context);

    const enableResult = triggerProviderEnable(page, "webln");
    await expect(enableResult).resolves.toEqual({ ok: true, enabled: true });

    const result = await page.evaluate(async () => {
      try {
        await (window as any).webln.lnurl("not-a-lnurl");
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
          code:
            error && typeof error === "object" && "code" in error
              ? String((error as { code?: unknown }).code)
              : undefined,
        };
      }
    });

    expect(result).toMatchObject({
      ok: false,
    });
    expect(result.message).toBeTruthy();
    expect(result.message).not.toContain("timed out");
  });

  for (const [id, uri] of [
    ["pay", "lightning:lnbc1ptestinvoice"],
    ["lnurl", "lnurl:lnurl1dp68gurn8ghj7mrww4exctt"],
  ] as const) {
    test(`forwards ${uri.split(":")[0]} anchor clicks to the background URI intent store`, async ({
      context,
    }) => {
      await routePage(
        context,
        "/dapp.html",
        `<!doctype html><html><body><a id="${id}" href="${uri}">Open</a></body></html>`,
      );
      const page = await openDapp(context);
      const background = await getBackground(context);

      await page.locator(`#${id}`).click();

      await expect
        .poll(
          () =>
            background.evaluate(async () => {
              const stored = await chrome.storage.session.get("pendingUri");
              return stored.pendingUri;
            }),
          { timeout: 10000 },
        )
        .toBe(uri);

      // The popup treats an entry with no timestamp as stale and drops it, so
      // a missing `pendingUriAt` would silently swallow the click all over
      // again.
      const parkedAt = await background.evaluate(async () => {
        const stored = await chrome.storage.session.get("pendingUriAt");
        return stored.pendingUriAt;
      });
      expect(typeof parkedAt).toBe("number");
      expect(parkedAt).toBeGreaterThan(Date.now() - 60_000);
    });
  }
});
