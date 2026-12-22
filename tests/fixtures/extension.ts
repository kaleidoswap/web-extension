import { test as base, chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
// Get __dirname equivalent in ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const qaProfileRoot = path.resolve(__dirname, '../../.qa-state/playwright-profiles');
const extensionDist = process.env.RGB_TEST_DIST
    ? path.resolve(process.env.RGB_TEST_DIST)
    : path.join(__dirname, '../../dist');

/**
 * Create a Playwright profile dir under the ignored, 0700 QA area.
 *
 * Exported because specs that need a profile to SURVIVE across two browser
 * launches (e.g. modelling an extension update) must own the directory
 * themselves, and they should use this rather than the system tmpdir —
 * these profiles hold wallet state, including the encrypted mnemonic.
 */
export async function createPrivateProfileDir() {
    await mkdir(qaProfileRoot, { recursive: true, mode: 0o700 });
    return mkdtemp(path.join(qaProfileRoot, 'profile-'));
}

/** Remove a profile dir, refusing any path outside the QA area. */
export async function removePrivateProfileDir(profileDir: string) {
    const resolvedProfileDir = path.resolve(profileDir);
    if (!resolvedProfileDir.startsWith(`${qaProfileRoot}${path.sep}`)) {
        throw new Error(`Refusing to remove browser profile outside ${qaProfileRoot}`);
    }

    // maxRetries matters on CI: Chrome is still flushing the profile when the
    // context closes, so the recursive unlink races it and rmdir fails with
    // ENOTEMPTY. That surfaced as a FAILED Spark faucet run whose wallet flow had
    // actually succeeded — the only error in the whole job was this teardown.
    // Node retries ENOTEMPTY/EBUSY/EPERM with linear backoff when asked.
    await rm(resolvedProfileDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
    });
}

/**
 * Keep test wallets off the real RGB VSS backup server.
 *
 * Finishing onboarding with "Use this device" configures RGB-L1, whose
 * background worker uploads an encrypted wallet backup to the default VSS
 * server (`vss.kaleidoswap.com`). Test wallets must not write there, and a
 * Playwright `route()` does not reliably cover requests made by the extension's
 * service worker / offscreen document, so the host is made unresolvable for
 * the whole browser instead: uploads fail fast and the wallet treats VSS as
 * unreachable, which the UI already handles.
 *
 * Opt out for an explicit live run with `E2E_ALLOW_BACKUP_SERVER=1`.
 */
export function backupServerBlockArgs(): string[] {
    if (process.env.E2E_ALLOW_BACKUP_SERVER === '1') return [];
    const hosts = new Set(['vss.kaleidoswap.com']);
    const configured = process.env.VITE_VSS_SERVER_URL;
    if (configured) {
        try {
            hosts.add(new URL(configured).hostname);
        } catch {
            /* invalid override: the default host is still blocked */
        }
    }
    return [
        `--host-resolver-rules=${[...hosts].map((host) => `MAP ${host} ~NOTFOUND`).join(', ')}`,
    ];
}

/**
 * Extended test fixture for KaleidoSwap extension testing
 * 
 * Automatically loads the extension from the dist folder and provides
 * helper methods to interact with extension pages.
 */

type ExtensionFixtures = {
    context: BrowserContext;
    extensionId: string;
    extensionAllowLocalNwcRelay: boolean;
    extensionOffline: boolean;
};

export const test = base.extend<ExtensionFixtures>({
    extensionAllowLocalNwcRelay: [false, { option: true }],
    extensionOffline: [false, { option: true }],

    // Override the default context to load the extension
    context: async ({ browserName, extensionAllowLocalNwcRelay, extensionOffline }, fixtureUse) => {
        if (browserName !== 'chromium') {
            throw new Error(`Extension tests require Chromium, received ${browserName}`);
        }

        const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
        // Persistent extension profiles contain wallet state. Keep them inside
        // the ignored QA area and remove them even when a test fails.
        const userDataDir = await createPrivateProfileDir();
        let context: BrowserContext | undefined;

        try {
            context = await chromium.launchPersistentContext(userDataDir, {
                ...(executablePath ? { executablePath } : {}),
                headless: false, // Must be false so Playwright doesn't inject --headless; we pass --headless=new manually
                ignoreHTTPSErrors: extensionAllowLocalNwcRelay,
                // Force English regardless of the host OS locale — the extension is
                // i18n'd, and text-based selectors throughout this test suite assume
                // English strings. Without this, a non-English host locale (e.g. it-IT)
                // renders translated text ("Imposta password" instead of "Set password")
                // and every text/placeholder selector silently fails to match.
                locale: 'en-US',
                args: [
                    '--headless=new', // Chrome's new headless mode supports extensions without opening a visible window
                    `--disable-extensions-except=${extensionDist}`,
                    `--load-extension=${extensionDist}`,
                    '--disable-crash-reporter',
                    '--disable-crashpad',
                    '--no-sandbox',
                    '--lang=en-US',
                    ...(extensionOffline
                        ? ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND']
                        : backupServerBlockArgs()),
                    ...(extensionAllowLocalNwcRelay
                        ? [
                              '--ignore-certificate-errors',
                              '--proxy-server=http://127.0.0.1:3002',
                          ]
                        : []),
                ],
            });

            await fixtureUse(context);
        } finally {
            try {
                await context?.close();
            } finally {
                await removePrivateProfileDir(userDataDir);
            }
        }
    },

    // Automatically get the extension ID
    extensionId: async ({ context }, fixtureUse) => {
        // Wait for background page to be ready
        let [background] = context.serviceWorkers();
        if (!background) {
            background = await context.waitForEvent('serviceworker', { timeout: 30000 });
        }

        const extensionId = background.url().split('/')[2];
        const expectedId = process.env.RGB_TEST_EXTENSION_ID;
        if (expectedId) {
            expect(extensionId, 'extension ID of the loaded Chrome package').toBe(expectedId);
        }
        await fixtureUse(extensionId);
    },
});

export { expect } from '@playwright/test';

/**
 * Launch a second, fully independent extension context (own profile dir, own
 * extension instance) — for tests that need two distinct wallets open at
 * once (e.g. faucet-funded Alice + Bob). `chrome.storage.local` is shared
 * per extension INSTALLATION, not per popup page/tab: opening a second popup
 * in the SAME context reopens the same wallet, it does not create a second
 * one. Caller is responsible for calling `context.close()` when done.
 */
export async function launchSecondaryExtensionContext(): Promise<{
    context: BrowserContext;
    extensionId: string;
}> {
    const pathToExtension = extensionDist;
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
    const userDataDir = await createPrivateProfileDir();
    let context: BrowserContext;

    try {
        context = await chromium.launchPersistentContext(userDataDir, {
            ...(executablePath ? { executablePath } : {}),
            headless: false,
            locale: 'en-US',
            args: [
                '--headless=new',
                `--disable-extensions-except=${pathToExtension}`,
                `--load-extension=${pathToExtension}`,
                '--disable-crash-reporter',
                '--disable-crashpad',
                '--no-sandbox',
                '--lang=en-US',
                ...backupServerBlockArgs(),
            ],
        });
    } catch (error) {
        await removePrivateProfileDir(userDataDir);
        throw error;
    }

    context.once('close', () => {
        void removePrivateProfileDir(userDataDir);
    });

    let [background] = context.serviceWorkers();
    if (!background) {
        background = await context.waitForEvent('serviceworker', { timeout: 30000 });
    }
    const extensionId = background.url().split('/')[2];

    return { context, extensionId };
}

/**
 * Launch an extension context against an explicit profile directory and build.
 *
 * Unlike `launchSecondaryExtensionContext` (which always makes a throwaway
 * profile from the current `dist/`), this lets a test reuse the SAME profile
 * across two launches — which is how a real extension update looks to Chrome:
 * the user's `chrome.storage.local` stays put while the extension code is
 * replaced. Pass a different `distPath` on the second launch to model an
 * upgrade from a previously built version.
 *
 * The extension ID must be identical across launches or the storage would not
 * carry over; it is, because `manifest.json` ships a `key` that pins the ID for
 * non-store builds (the prod build strips it).
 *
 * Caller owns `context.close()` and cleanup of `userDataDir`.
 */
export async function launchExtensionContextAt(options: {
    userDataDir: string;
    distPath?: string;
}): Promise<{ context: BrowserContext; extensionId: string }> {
    const pathToExtension = options.distPath ?? extensionDist;
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;

    const context = await chromium.launchPersistentContext(options.userDataDir, {
        ...(executablePath ? { executablePath } : {}),
        headless: false,
        locale: 'en-US',
        args: [
            '--headless=new',
            `--disable-extensions-except=${pathToExtension}`,
            `--load-extension=${pathToExtension}`,
            '--disable-crash-reporter',
            '--disable-crashpad',
            '--no-sandbox',
            '--lang=en-US',
            ...backupServerBlockArgs(),
        ],
    });

    let [background] = context.serviceWorkers();
    if (!background) {
        background = await context.waitForEvent('serviceworker', { timeout: 30000 });
    }
    const extensionId = background.url().split('/')[2];

    return { context, extensionId };
}

/**
 * Helper to open the extension popup
 */
export async function openPopup(
    context: BrowserContext,
    extensionId: string,
    options?: { beforeGoto?: (page: Page) => void | Promise<void> },
) {
    const popupUrl = `chrome-extension://${extensionId}/index.html?view=popup`;

    for (let attempt = 1; attempt <= 3; attempt += 1) {
        const page = await context.newPage();

        try {
            await options?.beforeGoto?.(page);
            // The extension is loaded from dist/, so the popup is at index.html (not dist/index.html)
            await page.goto(popupUrl, { waitUntil: 'domcontentloaded' });
            return page;
        } catch (error) {
            await page.close().catch(() => {});

            const message = error instanceof Error ? error.message : String(error);
            const crashed = message.includes('Page crashed');

            if (!crashed || attempt === 3) {
                throw error;
            }

            await new Promise((resolve) => setTimeout(resolve, 250));
        }
    }

    throw new Error(`Failed to open popup at ${popupUrl}`);
}

export async function setExtensionStorage(
    page: Page,
    items: Record<string, unknown>,
) {
    await page.evaluate(async (storageItems) => {
        await chrome.storage.local.set(storageItems);
    }, items);
}

/**
 * Helper to wait for element with retry
 */
export async function waitForElement(
    page: any,
    selector: string,
    options?: { timeout?: number }
) {
    return page.waitForSelector(selector, {
        timeout: options?.timeout || 10000,
        state: 'visible',
    });
}

/**
 * Helper to fill input field
 */
export async function fillInput(
    page: any,
    selector: string,
    value: string
) {
    await page.fill(selector, value);
    // Add small delay to allow React to update
    await page.waitForTimeout(100);
}

/**
 * Helper to click button and wait for navigation/action
 */
export async function clickAndWait(
    page: any,
    selector: string,
    options?: { waitForNavigation?: boolean }
) {
    if (options?.waitForNavigation) {
        await Promise.all([
            page.waitForNavigation({ waitUntil: 'networkidle' }),
            page.click(selector),
        ]);
    } else {
        await page.locator(selector).click({ noWaitAfter: true });
        await page.waitForTimeout(500); // Wait for animations
    }
}

/**
 * Helper to take a screenshot for debugging
 */
export async function takeDebugScreenshot(page: any, name: string) {
    await page.screenshot({
        path: `test-results/debug-${name}-${Date.now()}.png`,
        fullPage: true,
    });
}

/**
 * Helper to force the extension into a locked state on the next popup open.
 *
 * Lock state is decided by the background service worker's in-memory
 * session (`GET_WALLET_STATE`), not by a `lastActivityTime` timestamp read
 * from `chrome.storage.local` — `useAppInitializer` only trusts the
 * background's answer, and the popup restamps `lastActivityTime` to
 * `Date.now()` itself as soon as it sees an unlocked status. Poking storage
 * directly is therefore a no-op against a still-unlocked background: send
 * the same `WALLET_LOCK` message the real "Lock Wallet" button sends, which
 * drops the background's session mnemonic.
 */
export async function lockWallet(page: any) {
    const sendWalletLock = async (targetPage: any) => {
        const response = await targetPage.evaluate(
            () =>
                new Promise<{ success?: boolean; error?: string }>((resolve, reject) => {
                    chrome.runtime.sendMessage({ action: 'WALLET_LOCK' }, (response: unknown) => {
                        if (chrome.runtime.lastError) {
                            reject(new Error(chrome.runtime.lastError.message));
                            return;
                        }
                        resolve(response as { success?: boolean; error?: string });
                    });
                }),
        );
        if (!response?.success) {
            throw new Error(response?.error ?? 'Background wallet lock failed');
        }
        await targetPage.waitForTimeout(100);
    };

    try {
        await sendWalletLock(page);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('Target crashed')) {
            throw error;
        }

        const popupUrl = page.url();
        const fallbackPage = await page.context().newPage();
        try {
            await fallbackPage.goto(popupUrl, { waitUntil: 'domcontentloaded' });
            await sendWalletLock(fallbackPage);
        } finally {
            await fallbackPage.close().catch(() => {});
        }
    }
}

/**
 * Helper to clear extension storage (for fresh test state)
 */
export async function clearExtensionStorage(context: BrowserContext) {
    const pages = context.pages();
    if (pages.length > 0) {
        // Try to clear storage, but catch any errors if chrome API is not available
        try {
            await pages[0].evaluate(() => {
                if (typeof chrome !== 'undefined' && chrome.storage) {
                    chrome.storage.local.clear();
                    chrome.storage.sync.clear();
                }
            });
        } catch (error) {
            // Ignore errors - storage may not be accessible from this context
            console.log('Could not clear extension storage:', error);
        }
    }
}
