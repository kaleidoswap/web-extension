import { test, expect, openPopup, lockWallet } from './fixtures/extension';
import { OnboardingPage } from './helpers/page-objects/onboarding';
import { LockScreenPage } from './helpers/page-objects/lock-screen';
import { DashboardPage } from './helpers/page-objects/dashboard';
import { TEST_CREDENTIALS } from './helpers/test-data';
import { clearExtensionStorage } from './fixtures/extension';

test.describe('Authentication', () => {
    test.setTimeout(90000);

    // Setup: Create a wallet before authentication tests
    test.beforeEach(async ({ context, extensionId }) => {
        await clearExtensionStorage(context);

        const page = await openPopup(context, extensionId);
        const onboarding = new OnboardingPage(page);

        // Complete onboarding to create wallet
        await onboarding.completeOnboarding(TEST_CREDENTIALS.password);
        await page.waitForTimeout(500);

        // Force lock screen on next popup open (lastActivityTime defaults to
        // Date.now() in useAppInitializer, which bypasses the lock check)
        await lockWallet(page);
        await page.close();
    });

    test('should unlock with correct password', async ({ context, extensionId }) => {
        const page = await openPopup(context, extensionId);
        const lockScreen = new LockScreenPage(page);

        // Should be locked
        const isLocked = await lockScreen.isLocked();
        expect(isLocked).toBe(true);

        // Unlock with correct password
        await lockScreen.unlock(TEST_CREDENTIALS.password);

        // Should unlock and show dashboard
        const dashboard = new DashboardPage(page);
        const isOnDashboard = await dashboard.isOnDashboard();
        expect(isOnDashboard).toBe(true);
    });

    test('should reject incorrect password', async ({ context, extensionId }) => {
        const page = await openPopup(context, extensionId);
        const lockScreen = new LockScreenPage(page);

        // Try to unlock with wrong password
        await lockScreen.unlock(TEST_CREDENTIALS.invalidPassword);

        // Should still be locked or show error
        await page.waitForTimeout(1000);

        const stillLocked = await lockScreen.isLocked();
        const hasError = await lockScreen.hasError();

        // Either still locked OR shows error (both are valid)
        expect(stillLocked || hasError).toBe(true);
    });

    test('should show lock screen on fresh open', async ({ context, extensionId }) => {
        const page = await openPopup(context, extensionId);
        const lockScreen = new LockScreenPage(page);

        // Should show lock screen for existing wallet
        const isLocked = await lockScreen.isLocked();
        expect(isLocked).toBe(true);
    });

    test('should navigate to dashboard after unlock', async ({ context, extensionId }) => {
        const page = await openPopup(context, extensionId);
        const lockScreen = new LockScreenPage(page);
        const dashboard = new DashboardPage(page);

        // Unlock
        await lockScreen.unlock(TEST_CREDENTIALS.password);
        await page.waitForTimeout(1000);

        // Should be on dashboard
        const isOnDashboard = await dashboard.isOnDashboard();
        expect(isOnDashboard).toBe(true);

        // Dashboard should have action buttons
        const hasDeposit = await dashboard.exists('[data-testid="dashboard-action-deposit"]');
        const hasWithdraw = await dashboard.exists('[data-testid="dashboard-action-withdraw"]');

        expect(hasDeposit).toBe(true);
        expect(hasWithdraw).toBe(true);
    });
});
