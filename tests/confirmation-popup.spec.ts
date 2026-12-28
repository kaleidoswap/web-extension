import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, clearExtensionStorage } from './fixtures/extension';
import {
    clickPopupAction,
    CONFIRMATION_POPUP_PATH,
    openSeededConfirmationPopup,
    triggerWebAppConfirmation,
} from './helpers/confirmation-popup';

/**
 * E2E coverage for the dApp confirmation popup (`src/confirmation-popup/App.tsx`).
 *
 * The popup is opened by the background whenever a dApp issues a request that
 * needs user consent. It reads the `pendingConfirmation` from
 * `chrome.storage.local`, shows Allow/Deny controls plus a ~60s auto-deny
 * countdown, and resolves the request with a `CONFIRMATION_RESPONSE` message.
 */
test.describe('Confirmation Popup', () => {
    test.setTimeout(90000);

    test.beforeEach(async ({ context }) => {
        await clearExtensionStorage(context);
    });

    test('renders a seeded payment request with Allow/Deny controls', async ({
        context,
        extensionId,
    }) => {
        const { page } = await openSeededConfirmationPopup(context, extensionId, {
            type: 'REQUEST_PAYMENT',
            domain: 'pay.example.com',
            params: { amountSats: 21000, description: 'Coffee', destination: 'node-pubkey' },
        });

        // Site identity + request framing
        await expect(page.getByText('pay.example.com')).toBeVisible();
        await expect(page.getByText('You will send')).toBeVisible();
        await expect(page.getByText('21,000 sats')).toBeVisible();

        // Both actions are present; Deny is always enabled.
        const denyButton = page.getByRole('button', { name: 'Deny', exact: true });
        await expect(denyButton).toBeVisible();
        await expect(denyButton).toBeEnabled();

        // A payment approves with "Pay", armed after a short anti-clickjack delay.
        const confirmButton = page.getByRole('button', { name: 'Pay' });
        await expect(confirmButton).toBeVisible();
        await expect(confirmButton).toBeEnabled({ timeout: 5000 });

        await page.close();
    });

    const USDT = 'rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58';
    for (const [type, assetId, amount, shown] of [
        ['CREATE_RGB_INVOICE', USDT, 25_000_000, '25 USDT'],
        ['ASSET_SEND_REQUEST', USDT, 1_500_000, '1.5 USDT'],
        ['RGB_CANCEL_RECEIVE', USDT, 25_000_000, '25 USDT'],
        ['ASSET_SEND_REQUEST', 'rgb:2dkSTbr-jFhznbPmo-TQafzswCN', 1_500_000, '1,500,000 units'],
    ] as const) {
        test(`${type} of ${assetId.slice(0, 10)} shows ${shown}`, async ({ context, extensionId }) => {
            const { page } = await openSeededConfirmationPopup(context, extensionId, {
                type,
                domain: 'shop.example.com',
                params: { assetId, amount, recipientId: 'bc:wvout:qa', layer: 'RGB_L1' },
            });
            await expect(page.getByText(shown, { exact: true }).first()).toBeVisible();
            const official = assetId === USDT;
            await expect(page.getByTestId('usdt-logo')).toHaveCount(official ? 1 : 0);
            if (official) await expect(page.getByText(amount.toLocaleString('en-US'))).toHaveCount(0);
            await expect(page.getByText(assetId.slice(0, 8)).first()).toBeVisible();
            if (process.env.RGB_UI_SHOTS)
                await page.screenshot({
                    path: `${process.env.RGB_UI_SHOTS}/popup-${type}-${official}.png`,
                });
            await page.close();
        });
    }

    test('shows a counting-down auto-deny timer', async ({ context, extensionId }) => {
        const { page } = await openSeededConfirmationPopup(context, extensionId, {
            type: 'CONNECT_WEBAPP',
            domain: 'connect.example.com',
            params: { origin: 'https://connect.example.com' },
        });

        const ring = page.locator('[title$="s remaining"]');
        await expect(ring).toBeVisible();

        const initialTitle = await ring.getAttribute('title');
        const initialSeconds = Number(initialTitle?.replace(/\D/g, ''));
        expect(initialSeconds).toBeGreaterThan(0);

        // The countdown should tick down over time without any interaction.
        await expect
            .poll(
                async () => {
                    const title = await ring.getAttribute('title');
                    return Number(title?.replace(/\D/g, ''));
                },
                { timeout: 8000 },
            )
            .toBeLessThan(initialSeconds);

        await page.close();
    });

    // Headless Chromium has no window manager to produce an OS focus change, so
    // these tests set document.hasFocus() and deliver the window events a real
    // switch would produce.
    async function openPaymentPopup(
        context: BrowserContext,
        extensionId: string,
        requestId: string,
        params: Record<string, unknown> = {},
    ) {
        const controller = await context.newPage();
        const popupUrl = `chrome-extension://${extensionId}/${CONFIRMATION_POPUP_PATH}`;
        await controller.goto(`${popupUrl}?requestId=missing-controller-request`);
        const url = `${popupUrl}?requestId=${requestId}`;
        const opened = context.waitForEvent('page', { predicate: (page) => page.url() === url });
        await controller.evaluate(
            async ({ requestId, url, params }) => {
                await chrome.storage.session.set({
                    pendingConfirmations: {
                        [requestId]: {
                            requestId,
                            timestamp: Date.now(),
                            type: 'REQUEST_PAYMENT',
                            domain: 'review.example.com',
                            params: { amountSats: 21000, destination: 'test-payee', ...params },
                        },
                    },
                });
                await chrome.windows.create({ url, type: 'popup', focused: true });
            },
            { requestId, url, params },
        );
        const popup = await opened;
        const pendingCount = () =>
            controller.evaluate(async () => {
                const { pendingConfirmations } =
                    await chrome.storage.session.get('pendingConfirmations');
                return Object.keys(pendingConfirmations ?? {}).length;
            });
        return { popup, pendingCount };
    }

    async function switchAway(popup: Page, { focusedFirst }: { focusedFirst: boolean }) {
        await popup.evaluate((focusedFirst) => {
            if (focusedFirst) window.dispatchEvent(new Event('focus'));
            document.hasFocus = () => false;
            window.dispatchEvent(new Event('blur'));
        }, focusedFirst);
    }

    test('dismisses an unanswered payment when the user switches away', async ({
        context,
        extensionId,
    }) => {
        const { popup, pendingCount } = await openPaymentPopup(
            context,
            extensionId,
            'confirmation_focus_test',
        );
        await expect(popup.getByRole('button', { name: 'Pay' })).toBeEnabled();
        await switchAway(popup, { focusedFirst: true });

        await expect.poll(() => popup.isClosed()).toBe(true);
        await expect.poll(pendingCount).toBe(0);
    });

    test('keeps a payment that never had focus open on blur', async ({ context, extensionId }) => {
        const { popup, pendingCount } = await openPaymentPopup(
            context,
            extensionId,
            'confirmation_unfocused_test',
        );
        await expect(popup.getByRole('button', { name: 'Pay' })).toBeEnabled();
        // Mount the popup again as one that opened behind another window.
        await popup.addInitScript(() => {
            document.hasFocus = () => false;
        });
        await popup.reload();
        await expect(popup.getByRole('button', { name: 'Pay' })).toBeEnabled();
        await switchAway(popup, { focusedFirst: false });

        await popup.waitForTimeout(1000);
        expect(popup.isClosed()).toBe(false);
        expect(await pendingCount()).toBe(1);
    });

    test('keeps a payment that asks for the password open on blur', async ({
        context,
        extensionId,
    }) => {
        const { popup, pendingCount } = await openPaymentPopup(
            context,
            extensionId,
            'confirmation_unlock_focus_test',
            { unlockRequired: true },
        );
        await expect(popup.getByRole('button', { name: 'Pay' })).toBeVisible();
        await switchAway(popup, { focusedFirst: true });

        await popup.waitForTimeout(1000);
        expect(popup.isClosed()).toBe(false);
        expect(await pendingCount()).toBe(1);
    });

    test('Connect approves a real dApp connection request', async ({ context }) => {
        const { popupPage, enableResult } = await triggerWebAppConfirmation(context);

        await expect(
            popupPage.getByText('wants to connect to your KaleidoSwap wallet'),
        ).toBeVisible();

        const allowButton = popupPage.getByRole('button', { name: 'Connect' });
        await expect(allowButton).toBeEnabled({ timeout: 5000 });
        await clickPopupAction(allowButton);

        // Approving dismisses the popup and resolves the dApp's enable() call
        // successfully against the configured wallet fixture.
        await expect.poll(() => popupPage.isClosed(), { timeout: 10000 }).toBe(true);

        const result = await enableResult;
        expect(result.ok).toBe(true);
    });

    test('Deny rejects a real dApp connection request', async ({ context }) => {
        const { popupPage, enableResult } = await triggerWebAppConfirmation(context);

        await expect(
            popupPage.getByText('wants to connect to your KaleidoSwap wallet'),
        ).toBeVisible();

        await clickPopupAction(popupPage.getByRole('button', { name: 'Deny', exact: true }));

        // Denying dismisses the popup and rejects the dApp's enable() call.
        await expect.poll(() => popupPage.isClosed(), { timeout: 10000 }).toBe(true);

        const result = await enableResult;
        expect(result.ok).toBe(false);
        expect(result.error).toBeTruthy();
    });

    test('closing the popup window auto-denies the request', async ({ context }) => {
        const { popupPage, enableResult } = await triggerWebAppConfirmation(context);

        await expect(
            popupPage.getByText('wants to connect to your KaleidoSwap wallet'),
        ).toBeVisible();

        // Closing the window without choosing must be treated as a denial —
        // the background resolves the pending confirmation as rejected.
        await popupPage.close();

        const result = await enableResult;
        expect(result.ok).toBe(false);
        expect(result.error).toBeTruthy();
    });
});
