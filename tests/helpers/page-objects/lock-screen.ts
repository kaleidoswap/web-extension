import type { Page } from '@playwright/test';
import { BasePage } from './base';

/**
 * Page Object for the Lock Screen
 */
export class LockScreenPage extends BasePage {
    constructor(page: Page) {
        super(page);
    }

    // Selectors
    private selectors = {
        passwordInput: 'input[type="password"]',
        unlockButton: 'button:has-text("Unlock")',
        // kaleido-ui's AlertBanner is a plain <div> with no role or dedicated
        // error class — match on its literal copy instead (set verbatim by
        // LockScreen.tsx's setError("Incorrect password")).
        errorMessage: 'text=Incorrect password',
        logo: 'text=KaleidoSwap',
    };

    /**
     * Check if on lock screen
     */
    async isLocked(): Promise<boolean> {
        return this.isVisible(this.selectors.passwordInput);
    }

    /**
     * Enter password
     */
    async enterPassword(password: string) {
        await this.fill(this.selectors.passwordInput, password);
        await this.waitShort(100);
    }

    /**
     * Click unlock button
     */
    async clickUnlock() {
        await this.click(this.selectors.unlockButton);
        await this.waitShort();
    }

    /**
     * Unlock wallet
     */
    async unlock(password: string) {
        await this.enterPassword(password);
        await this.clickUnlock();

        // Wait dynamically for unlock to complete. Argon2id (64 MiB) in a cold
        // service worker (fresh browser context per test) can take 10+ seconds.
        // Poll until the password input disappears (success → dashboard) or an
        // error alert appears (wrong password), with a generous timeout.
        await this.page.waitForFunction(
            () => {
                const hasError = document.body.innerText.includes('Incorrect password');
                const noPasswordInput = !document.querySelector('input[type="password"]');
                return hasError || noPasswordInput;
            },
            undefined,  // no arg to pass to pageFunction
            { timeout: 30000 }
        );
    }

    /**
     * Check if error message is shown
     */
    async hasError(): Promise<boolean> {
        return this.isVisible(this.selectors.errorMessage);
    }

    /**
     * Get error message text
     */
    async getErrorMessage(): Promise<string> {
        return this.getText(this.selectors.errorMessage);
    }

    /**
     * Check if unlock was successful (lock screen should disappear)
     */
    async isUnlocked(): Promise<boolean> {
        // Lock screen should not be visible
        const stillLocked = await this.isLocked();
        return !stillLocked;
    }

    /**
     * Wait for lock screen to appear
     */
    async waitForLockScreen(timeout = 10000) {
        await this.waitFor(this.selectors.passwordInput, timeout);
    }
}
