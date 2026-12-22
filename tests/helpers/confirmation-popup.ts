import type { BrowserContext, Locator, Page } from '@playwright/test';

/**
 * Helpers for exercising the dApp confirmation popup
 * (`src/confirmation-popup/App.tsx`).
 *
 * Two strategies are offered:
 *
 *  - `openSeededConfirmationPopup` seeds a `pendingConfirmation` directly into
 *    `chrome.storage.local` and opens the popup page. The popup renders exactly
 *    as it would for a real request, which is enough to assert layout, hero,
 *    countdown and the Allow/Deny controls.
 *
 *  - `triggerWebAppConfirmation` drives a genuine end-to-end request: a real
 *    http page calls `window.webln.enable()`, the background registers a
 *    pending confirmation and opens the real popup window. Clicking Allow/Deny
 *    therefore resolves a real `CONFIRMATION_RESPONSE`.
 */

export const CONFIRMATION_POPUP_PATH = 'confirmation-popup.html';

/**
 * A fake dApp document fulfilled entirely by Playwright. The origin is already
 * in the production manifest's host permissions, so approving the extension
 * confirmation cannot stall on an unautomatable native permission dialog.
 * No request reaches the real host.
 */
export const FAKE_DAPP_URL = 'https://kaleidoswap.me/__e2e__/provider.html';

export interface SeedConfirmationOptions {
    type?: string;
    domain?: string;
    params?: Record<string, unknown>;
    requestId?: string;
}

/**
 * Seed a `pendingConfirmation` and open the confirmation popup page.
 *
 * The seeded request is NOT registered with the background, so this is for
 * render/layout assertions only — use `triggerWebAppConfirmation` for the
 * full Allow/Deny resolution path.
 */
export async function openSeededConfirmationPopup(
    context: BrowserContext,
    extensionId: string,
    options: SeedConfirmationOptions = {},
): Promise<{ page: Page }> {
    const requestId =
        options.requestId ?? `confirmation_seed_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    const pendingConfirmation = {
        type: options.type ?? 'REQUEST_PAYMENT',
        domain: options.domain ?? 'dapp.example.com',
        params:
            options.params ?? {
                amountSats: 21000,
                description: 'E2E test payment',
                destination: 'destination-node-pubkey',
                invoice: 'lnbc210u1ptestinvoice',
            },
        requestId,
        timestamp: Date.now(),
    };

    const page = await context.newPage();
    // Visit the page first so `chrome.storage` is available, then seed and
    // reload so the popup picks the request up on its initial load poll.
    await page.goto(`chrome-extension://${extensionId}/${CONFIRMATION_POPUP_PATH}`, {
        waitUntil: 'domcontentloaded',
    });
    await page.evaluate(
        (data) => chrome.storage.local.set({ pendingConfirmation: data }),
        pendingConfirmation,
    );
    await page.reload({ waitUntil: 'domcontentloaded' });

    return { page };
}

/**
 * Serve a minimal http page for the fake dApp origin.
 *
 * Content scripts match `<all_urls>`, so the extension injects its provider
 * into this fulfilled response just as it would for a real website.
 */
async function routeFakeDapp(context: BrowserContext) {
    await context.route(FAKE_DAPP_URL, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: '<!doctype html><html><head><title>E2E dApp</title></head><body><h1>E2E dApp</h1></body></html>',
        });
    });
}

/**
 * Drive a genuine `CONNECT_WEBAPP` confirmation: open a fake dApp page, call
 * `webln.enable()`, and return the real confirmation popup window.
 *
 * The returned `enableResult` settles according to whether the user approves
 * or denies — `await` it after interacting with the popup.
 */
export async function triggerWebAppConfirmation(
    context: BrowserContext,
): Promise<{
    dappPage: Page;
    popupPage: Page;
    enableResult: Promise<{ ok: boolean; error?: string }>;
}> {
    // Connection-only tests model an existing unlocked installation without
    // loading key material. Fresh-install rejection is tested separately.
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await worker.evaluate(() => chrome.storage.local.set({
        firstTimeSetup: true,
        lockTimeout: -1,
    }));
    await routeFakeDapp(context);

    const dappPage = await context.newPage();
    await dappPage.goto(FAKE_DAPP_URL, { waitUntil: 'domcontentloaded' });

    // The injected provider arrives asynchronously after the content script
    // relays it — wait for it before calling enable().
    await dappPage.waitForFunction(() => typeof (window as any).webln !== 'undefined', null, {
        timeout: 15000,
    });

    const popupPromise = context.waitForEvent('page', {
        predicate: (p) => p.url().includes(CONFIRMATION_POPUP_PATH),
        timeout: 20000,
    });

    const enableResult = dappPage.evaluate(async () => {
        try {
            await (window as any).webln.enable();
            return { ok: true };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    });

    const popupPage = await popupPromise;
    await popupPage.waitForLoadState('domcontentloaded');

    return { dappPage, popupPage, enableResult };
}

/**
 * Click a confirmation popup action button.
 *
 * The background dismisses the popup window the instant it receives the
 * `CONFIRMATION_RESPONSE`, which can race the click action and surface a
 * "Target page closed" error. That close IS the expected outcome here, so it
 * is swallowed — callers assert on the resolved request result instead.
 */
export async function clickPopupAction(button: Locator): Promise<void> {
    try {
        await button.click({ noWaitAfter: true, timeout: 5000 });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('closed') && !message.includes('crashed')) {
            throw error;
        }
    }
}

/**
 * Let every recorded connect denial run out now.
 *
 * A denial pauses a site's connect prompts for ten minutes
 * (connect-rejections.ts). Specs that go on to ask again expire the record
 * instead of waiting it out.
 */
export async function expireConnectDenials(context: BrowserContext): Promise<void> {
    const worker =
        context.serviceWorkers().at(-1) ?? (await context.waitForEvent('serviceworker'));
    await worker.evaluate(async () => {
        const key = 'connectBackoffs';
        const stored = await chrome.storage.session.get(key);
        const record = (stored[key] ?? {}) as Record<string, Record<string, unknown>>;
        for (const scope of Object.keys(record)) {
            record[scope] = { ...record[scope], until: Date.now() - 1 };
        }
        await chrome.storage.session.set({ [key]: record });
    });
}
