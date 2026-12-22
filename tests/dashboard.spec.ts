import { test, expect, openPopup, lockWallet } from './fixtures/extension';
import { OnboardingPage } from './helpers/page-objects/onboarding';
import { LockScreenPage } from './helpers/page-objects/lock-screen';
import { DashboardPage } from './helpers/page-objects/dashboard';
import { TEST_CREDENTIALS } from './helpers/test-data';
import { clearExtensionStorage } from './fixtures/extension';
import type { BrowserContext } from '@playwright/test';

/** Open the popup on the lock screen, unlock, and wait for a usable dashboard. */
async function unlockToDashboard(context: BrowserContext, extensionId: string) {
    const page = await openPopup(context, extensionId);
    const lockScreen = new LockScreenPage(page);
    const dashboard = new DashboardPage(page);

    await lockScreen.waitForLockScreen(30000);
    await lockScreen.unlock(TEST_CREDENTIALS.password);
    await dashboard.waitForReady();

    return { page, dashboard };
}

test.describe('Dashboard', () => {
    test.setTimeout(90000);

    // Setup: create a wallet and leave it locked — each test unlocks itself.
    test.beforeEach(async ({ context, extensionId }) => {
        await clearExtensionStorage(context);

        const page = await openPopup(context, extensionId);
        const onboarding = new OnboardingPage(page);

        await onboarding.completeOnboarding(TEST_CREDENTIALS.password);
        await expect(page.locator('[data-testid="dashboard-action-deposit"]')).toBeVisible({
            timeout: 30000,
        });

        // Force lock screen on next popup open
        await lockWallet(page);
        await page.close();
    });

    test('should display dashboard after unlock', async ({ context, extensionId }) => {
        const { page, dashboard } = await unlockToDashboard(context, extensionId);

        await expect(page.locator('input[type="password"]')).toHaveCount(0);
        expect(await dashboard.isOnDashboard()).toBe(true);
    });

    test('should have Deposit, Withdraw, and Swap buttons', async ({ context, extensionId }) => {
        const { dashboard } = await unlockToDashboard(context, extensionId);

        await expect(dashboard.actionButton('deposit')).toBeEnabled();
        await expect(dashboard.actionButton('withdraw')).toBeEnabled();
        await expect(dashboard.actionButton('swap')).toBeEnabled();
    });

    test('should show the assets heading and actions in one dashboard', async ({
        context,
        extensionId,
    }) => {
        const { page, dashboard } = await unlockToDashboard(context, extensionId);

        // The action tiles sit above the assets list heading.
        const headingBox = await dashboard.assetsHeading.boundingBox();
        expect(headingBox).not.toBeNull();
        for (const action of ['deposit', 'swap', 'withdraw'] as const) {
            const box = await dashboard.actionButton(action).boundingBox();
            expect(box, `${action} action`).not.toBeNull();
            expect(box!.y + box!.height).toBeLessThanOrEqual(headingBox!.y);
        }
        await expect(page.getByTestId('dashboard-filters-toggle')).toBeVisible();
    });

    test('should navigate to Withdraw screen', async ({ context, extensionId }) => {
        const { page, dashboard } = await unlockToDashboard(context, extensionId);

        await dashboard.actionButton('withdraw').click();

        await expect(page.locator('header >> text=Send')).toBeVisible({ timeout: 15000 });
    });

    test('should navigate to Deposit screen', async ({ context, extensionId }) => {
        const { page, dashboard } = await unlockToDashboard(context, extensionId);

        await dashboard.actionButton('deposit').click();

        // Deposit opens on asset selection (choose what to receive) rather
        // than a "Deposit"-titled header — assert on that screen's content.
        await expect(page.getByPlaceholder('Search assets...')).toBeVisible({ timeout: 15000 });
    });

    test('should navigate to Swap screen', async ({ context, extensionId }) => {
        const { page, dashboard } = await unlockToDashboard(context, extensionId);

        await dashboard.actionButton('swap').click();

        await expect(page.getByRole('banner').getByText('Swap', { exact: true })).toBeVisible({
            timeout: 15000,
        });
    });

    test('should navigate between tabs', async ({ context, extensionId }) => {
        const { page, dashboard } = await unlockToDashboard(context, extensionId);

        await page.getByTestId('bottom-nav-activity-list').click();
        await expect(page.locator('header').getByText('Activity', { exact: true })).toBeVisible({
            timeout: 15000,
        });
        await expect(dashboard.assetsHeading).toHaveCount(0);

        await page.getByTestId('bottom-nav-dashboard').click();
        await dashboard.waitForReady();
    });

    test('should display wallet balance area', async ({ context, extensionId }) => {
        const { page, dashboard } = await unlockToDashboard(context, extensionId);

        await expect(page.getByText('Total Balance', { exact: true })).toBeVisible();
        await expect(dashboard.assetsHeading).toBeVisible();
    });
});
