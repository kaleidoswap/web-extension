import { test, expect, openPopup } from './fixtures/extension';
import { OnboardingPage } from './helpers/page-objects/onboarding';
import { DashboardPage } from './helpers/page-objects/dashboard';
import { TEST_CREDENTIALS } from './helpers/test-data';
import { clearExtensionStorage } from './fixtures/extension';

test.describe('Onboarding Flow', () => {
    test.beforeEach(async ({ context }) => {
        // Clear storage before each test to ensure fresh state
        await clearExtensionStorage(context);
    });

    test('should complete new wallet creation', async ({ context, extensionId }) => {
        // Open extension popup
        const page = await openPopup(context, extensionId);
        const onboarding = new OnboardingPage(page);

        // Should show welcome screen
        const isOnWelcome = await onboarding.isOnWelcomeScreen();
        expect(isOnWelcome).toBe(true);

        // Complete onboarding — the flow now runs through the backup, passkey,
        // Nostr-identity and account steps straight to the (unlocked)
        // dashboard (it no longer ends on a lock screen).
        await onboarding.completeOnboarding(TEST_CREDENTIALS.password);

        const dashboard = new DashboardPage(page);
        await dashboard.waitForDashboard(60000);
        expect(await dashboard.isOnDashboard()).toBe(true);

        // The beta risk notice must have been up on arrival. It shipped in
        // v0.2.0 unable to appear at all: onboarding called acknowledgeBeta()
        // from the welcome buttons, so `betaAckAt` was already set by the time
        // the dashboard mounted and the modal's open condition was never true.
        // Reaching the dashboard proved nothing, hence this assertion.
        expect(
            onboarding.betaNoticeDismissals,
            'a freshly onboarded wallet must be shown the beta risk notice',
        ).toBe(1);

        // ...and acknowledging it is what records the timestamp.
        const acked = await page.evaluate(() => chrome.storage.local.get('betaAckAt'));
        expect(typeof acked.betaAckAt).toBe('number');
    });

    test('should validate password requirements', async ({ context, extensionId }) => {
        const page = await openPopup(context, extensionId);
        const onboarding = new OnboardingPage(page);

        // Click create new wallet
        await onboarding.clickCreateNewWallet();

        // Try weak password
        await onboarding.setPassword(TEST_CREDENTIALS.weakPassword);

        // Continue button should be disabled or password should be rejected
        const continueBtn = page.locator('button:has-text("Continue")');
        const isDisabled = await continueBtn.isDisabled();

        // Either button is disabled OR we can click but see an error
        if (!isDisabled) {
            await continueBtn.click();
            await page.waitForTimeout(500);

            // Should still be on password screen
            const passwordInput = page.locator('input[type="password"]').first();
            const stillVisible = await passwordInput.isVisible();
            expect(stillVisible).toBe(true);
        } else {
            expect(isDisabled).toBe(true);
        }
    });

    test('should allow back navigation during onboarding', async ({ context, extensionId }) => {
        const page = await openPopup(context, extensionId);
        const onboarding = new OnboardingPage(page);

        // Start onboarding
        await onboarding.clickCreateNewWallet();

        // Back walks the steps in reverse: password → sign-in choice → welcome.
        await page.getByRole('button', { name: 'Go back' }).click();
        await expect(
            page.getByRole('button', { name: 'Use a recovery phrase and password' }),
        ).toBeVisible();

        await page.getByRole('button', { name: 'Go back' }).click();
        await page.waitForTimeout(500);
        const isOnWelcome = await onboarding.isOnWelcomeScreen();
        expect(isOnWelcome).toBe(true);
    });

    test('should require recovery phrase confirmation before continuing', async ({ context, extensionId }) => {
        const page = await openPopup(context, extensionId);
        const onboarding = new OnboardingPage(page);

        await onboarding.clickCreateNewWallet();
        await onboarding.completePasswordSetup(TEST_CREDENTIALS.password);

        await expect(
            page.getByText('I have saved my recovery phrase in a secure location'),
        ).toBeVisible();
        const continueBtn = page.locator('button:has-text("Continue")');
        await expect(continueBtn).toBeDisabled();

        await onboarding.confirmRecoveryPhrase();
        await expect(continueBtn).toBeEnabled();
    });

    test('keeps the default account choice: RGB on-chain, Spark on, Arkade and Liquid off', async ({ context, extensionId }) => {
        test.setTimeout(90000);
        const page = await openPopup(context, extensionId);
        const onboarding = new OnboardingPage(page);

        await onboarding.clickCreateNewWallet();
        await onboarding.completePasswordSetup(TEST_CREDENTIALS.password);
        await onboarding.completeBackupStep();

        const accounts = page.getByTestId('onboarding-accounts');
        await expect(async () => {
            if (await accounts.isVisible()) return;
            const skip = page.getByRole('button', { name: 'Skip for now' });
            if (await skip.isVisible()) await skip.click();
            else await page.getByRole('button', { name: 'Continue', exact: true }).click();
            await expect(accounts).toBeVisible({ timeout: 1000 });
        }).toPass({ timeout: 30000 });
        await page.getByTestId('onboarding-accounts-continue').click();

        await expect
            .poll(async () => {
                const { protocols } = await page.evaluate(() => chrome.storage.local.get('protocols'));
                return {
                    spark: protocols?.spark?.enabled,
                    arkade: protocols?.arkade?.enabled,
                    liquid: protocols?.liquid?.connected,
                };
            })
            .toEqual({ spark: true, arkade: false, liquid: false });
        const { rgbMode } = await page.evaluate(() => chrome.storage.local.get('rgbMode'));
        expect(rgbMode ?? 'l1').toBe('l1');
    });
});
