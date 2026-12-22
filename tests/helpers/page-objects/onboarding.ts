import type { Page } from '@playwright/test';
import { BasePage } from './base';

/**
 * Page Object for the Onboarding flow.
 *
 * Current flow:
 *   welcome → password → backup (reveal + confirm) → passkey → Nostr identity
 *     → RGB mode → wallet ready (dashboard)
 *     → [RLN mode] → rln connection → complete (success screen)
 *
 * Selectors are text/placeholder/role based: the kaleido-ui PageHeader renders
 * its title as a <div> (not a heading), so `h1/h2:has-text(...)` selectors do
 * not match.
 */
export class OnboardingPage extends BasePage {
    constructor(page: Page) {
        super(page);
    }

    // Selectors
    private selectors = {
        welcomeScreen: {
            createButton: 'button:has-text("Create New Wallet")',
            importButton: 'button:has-text("Import Existing Wallet")',
        },
        // Beta risk notice — a modal over the dashboard on a wallet that has
        // never acknowledged it. Its overlay swallows clicks, so every path
        // that lands on the dashboard has to clear it first.
        betaNotice: {
            acknowledgeButton: 'button:has-text("I understand")',
        },
        passwordScreen: {
            passwordInput: 'input[placeholder="Enter password"]',
            confirmInput: 'input[placeholder*="Confirm"]',
            continueButton: 'button:has-text("Continue")',
        },
        backupScreen: {
            // The warning `<p>` ("These 12 words are …") — a clean single-node
            // string the text engine resolves reliably. The confirmation-label
            // text lives in a nested <label><span> that the `text=` locator does
            // NOT match as a visible element even when it's on screen (the exact
            // trap that stalled create-path detection), so don't key off it.
            marker: 'text=These 12 words',
            // Reveal toggle label; revealing is optional (Continue only needs
            // the confirmation checkbox), so this is best-effort.
            revealButton: 'button:has-text("Reveal")',
            confirmationCheckbox: 'input[type="checkbox"]',
            continueButton: 'button:has-text("Continue")',
        },
        accountsScreen: {
            marker: '[data-testid="onboarding-accounts"]',
            continueButton: '[data-testid="onboarding-accounts-continue"]',
        },
        // Onboarding locks the wallet once setup completes — one more unlock
        // with the just-set password lands on the dashboard.
        lockScreen: {
            passwordInput: 'input[placeholder="Password"]',
            unlockButton: 'button:has-text("Unlock Wallet")',
        },
        importScreen: {
            mnemonicInput: 'input[placeholder="word1 word2 word3 ..."]',
            continueButton: 'button:has-text("Continue")',
        },
        passkeyScreen: {
            // Only shown on the import path — the create path apparently doesn't
            // hit it (or a platform authenticator is unavailable in headless
            // Chrome).
            marker: 'text=Use a passkey by default',
            skipButton: 'button:has-text("Skip for now")',
        },
    };

    /**
     * Check if on welcome screen
     */
    async isOnWelcomeScreen(): Promise<boolean> {
        return this.isVisible(this.selectors.welcomeScreen.createButton);
    }

    /**
     * Wait for the app to settle on an onboarding-related screen
     */
    async waitForReadyState(timeout = 30000) {
        const readySelectors = [
            this.selectors.welcomeScreen.createButton,
            this.selectors.passwordScreen.passwordInput,
            this.selectors.backupScreen.marker,
            this.selectors.passkeyScreen.marker,
            this.selectors.accountsScreen.marker,
        ];

        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            for (const selector of readySelectors) {
                if (await this.page.locator(selector).first().isVisible().catch(() => false)) {
                    return;
                }
            }

            await this.page.waitForTimeout(250);
        }

        throw new Error('Timed out waiting for onboarding screen to become ready');
    }

    /**
     * How many times this page object has cleared the beta risk notice. Tests
     * assert on it to prove the notice was ACTUALLY up when the dashboard was
     * reached — the notice regressed once by being acknowledged during
     * onboarding, which no "did we end on the dashboard" assertion could see.
     */
    betaNoticeDismissals = 0;

    /**
     * Dismiss the beta risk notice if it is up, returning whether there was one.
     * Safe to call when there is not: an already-acknowledged wallet never
     * renders it.
     */
    async dismissBetaNotice() {
        const button = this.page.locator(this.selectors.betaNotice.acknowledgeButton).first();
        if (!(await button.isVisible().catch(() => false))) return false;
        await this.page.getByRole('checkbox', { name: /accept the Terms of Use/ }).check();
        await button.click();
        await button.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => undefined);
        this.betaNoticeDismissals += 1;
        return true;
    }

    /**
     * Click "Create New Wallet"
     */
    async clickCreateNewWallet() {
        await this.waitForReadyState();
        await this.click(this.selectors.welcomeScreen.createButton);
        // Legacy-wallet suites explicitly choose the password onboarding path.
        await this.page.getByRole('button', { name: 'Use a recovery phrase and password' }).click();
        await this.waitShort();
    }

    /**
     * Click "Import Wallet"
     */
    async clickImportWallet() {
        await this.click(this.selectors.welcomeScreen.importButton);
        // Import asks for the method first: recovery phrase or existing passkey.
        await this.click('[data-testid="import-method-phrase"]');
        await this.waitShort();
    }

    /**
     * Set password on password screen
     */
    async setPassword(password: string) {
        await this.waitFor(this.selectors.passwordScreen.passwordInput);
        await this.fill(this.selectors.passwordScreen.passwordInput, password);
        await this.fill(this.selectors.passwordScreen.confirmInput, password);
    }

    /**
     * Click continue on password screen. Deriving the mnemonic + Argon2id key
     * runs here, so allow a generous wait for the backup screen to appear.
     */
    async clickContinuePassword() {
        await this.page.locator(this.selectors.passwordScreen.continueButton).click();
        await this.page
            .locator(this.selectors.backupScreen.marker)
            .waitFor({ state: 'visible', timeout: 30000 });
        await this.waitShort();
    }

    /**
     * Complete password setup
     */
    async completePasswordSetup(password: string) {
        await this.setPassword(password);
        await this.clickContinuePassword();
    }

    /**
     * Complete backup step — reveal the phrase (if hidden) then tick the
     * confirmation checkbox.
     */
    async confirmRecoveryPhrase() {
        await this.waitFor(this.selectors.backupScreen.marker);
        if (await this.isVisible(this.selectors.backupScreen.revealButton)) {
            await this.page.locator(this.selectors.backupScreen.revealButton).click();
        }
        await this.page.locator(this.selectors.backupScreen.confirmationCheckbox).check();
        await this.waitShort();
    }

    /**
     * Continue past the backup step. Does NOT assume which screen comes next —
     * the create flow goes backup → passkey, not backup → RLN — so the caller's
     * advanceToDashboard loop detects whatever renders next.
     */
    async clickContinueBackup() {
        await this.page.locator(this.selectors.backupScreen.continueButton).click();
        await this.waitShort();
    }

    /**
     * Complete the backup confirmation step
     */
    async completeBackupStep() {
        await this.confirmRecoveryPhrase();
        await this.clickContinueBackup();
    }

    /** Suites written before the account picker expect every account connected. */
    async enableAllAccounts() {
        const switches = this.page.locator(`${this.selectors.accountsScreen.marker} [role="switch"]`);
        for (let i = 0; i < (await switches.count()); i++) {
            const toggle = switches.nth(i);
            if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
        }
    }

    /**
     * Fill the recovery-phrase input on the Import Wallet screen and continue.
     */
    async enterImportMnemonic(mnemonic: string) {
        await this.waitFor(this.selectors.importScreen.mnemonicInput);
        // Do not pass a funded mnemonic to locator.fill(): Playwright reporters
        // can serialize action parameters even when trace/video are disabled.
        // A CDP DOM update still exercises the real React input and Continue
        // handler, but the secret is not a normal Playwright action parameter.
        const session = await this.page.context().newCDPSession(this.page);
        try {
            const result = await session.send('Runtime.evaluate', {
                expression: `(() => {
                    const input = document.querySelector(
                        ${JSON.stringify(this.selectors.importScreen.mnemonicInput)}
                    );
                    if (!(input instanceof HTMLInputElement)) return false;
                    const setter = Object.getOwnPropertyDescriptor(
                        HTMLInputElement.prototype,
                        "value"
                    )?.set;
                    setter?.call(input, ${JSON.stringify(mnemonic)});
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    input.dispatchEvent(new Event("change", { bubbles: true }));
                    return true;
                })()`,
                returnByValue: true,
            });
            if (result.result.value !== true) {
                throw new Error('Recovery-phrase input was not available');
            }
        } finally {
            await session.detach();
        }
        await this.page.locator(this.selectors.importScreen.continueButton).click();
        await this.page
            .locator(this.selectors.passwordScreen.passwordInput)
            .waitFor({ state: 'visible', timeout: 15000 });
        await this.waitShort();
    }

    /**
     * Complete entire onboarding flow via the Import Wallet path with an
     * existing mnemonic (used to onboard faucet-funded, single-use test
     * wallets). Flow: welcome → import → mnemonic → password → [passkey
     * (skip)] → [backup] → rln-opt-in (skip). Unlike the create path, the
     * passkey prompt can appear before (or instead of) the backup step.
     */
    /** `restoreRgbBackup` accepts the RGB cloud backup offer instead of skipping it. */
    async completeImportOnboarding(
        mnemonic: string,
        password: string,
        {
            restoreRgbBackup = false,
            testNetworks = false,
        }: { restoreRgbBackup?: boolean; testNetworks?: boolean } = {},
    ) {
        await this.waitForReadyState();

        const isOnWelcome = await this.isOnWelcomeScreen();
        if (isOnWelcome) {
            await this.clickImportWallet();
        }
        if (testNetworks) {
            await this.page
                .getByTestId("import-network-set")
                .getByRole("button", { name: /Test networks/ })
                .click();
        }

        await this.enterImportMnemonic(mnemonic);
        await this.setPassword(password);
        await this.page.locator(this.selectors.passwordScreen.continueButton).click();

        await this.advanceToDashboard(password, false, restoreRgbBackup);
    }

    /**
     * Complete the entire onboarding flow via the Create New Wallet path — the
     * wallet generates a fresh mnemonic, so this drives the backup step (reveal
     * + confirm) that import skips. Flow: welcome → create → password → backup
     * → [passkey/RGB-mode/RLN] → [lock] → dashboard. Shares the robust
     * post-password loop with the import path (advanceToDashboard).
     */
    /** Create flow: the accounts step's Advanced section turns test networks on. */
    async chooseTestNetworksOnCreate() {
        const row = this.page.getByTestId('onboarding-test-networks');
        if (!(await row.isVisible().catch(() => false))) {
            await this.page.getByTestId('onboarding-advanced-toggle').click();
        }
        const toggle = row.getByRole('switch');
        if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
    }

    async completeCreateOnboarding(
        password: string,
        stopAtLock = false,
        { testNetworks = false }: { testNetworks?: boolean } = {},
    ) {
        await this.waitForReadyState();
        if (await this.isOnWelcomeScreen()) {
            await this.clickCreateNewWallet();
        }
        await this.setPassword(password);
        await this.page.locator(this.selectors.passwordScreen.continueButton).click();

        // The create path deterministically shows the backup screen first (the
        // freshly generated phrase — mnemonic gen + Argon2id runs on Continue,
        // so allow a generous wait). Handle it explicitly, then hand off to the
        // shared loop for whatever follows (passkey / Nostr / RLN / lock).
        await this.waitFor(this.selectors.backupScreen.marker, 45000);
        await this.completeBackupStep();
        await this.advanceToDashboard(password, stopAtLock, false, testNetworks);
    }

    /**
     * Drive whatever post-password screens appear (in any order) until the
     * dashboard is reached. Shared by the import and create paths.
     *
     * Loop rather than a fixed if-chain: each screen's action is retried
     * until it's actually gone (verified, not assumed) before moving on —
     * a stale/slow-to-render click previously left the whole sequence
     * silently no-op'd on the RGB-setup screen while the caller still
     * returned as if onboarding had finished.
     */
    private async advanceToDashboard(
        password: string,
        stopAtLock = false,
        restoreRgbBackup = false,
        testNetworks = false,
    ) {
        const dashboardMarker = '[data-testid="dashboard-action-deposit"]';
        const isVis = (sel: string) =>
            this.page.locator(sel).first().isVisible().catch(() => false);

        // Post-password onboarding has drifted repeatedly (passkey, Nostr
        // identity, RGB-cloud-restore, "Wallet Ready!" steps have come and gone).
        // Rather than enumerate every screen — which breaks on the next added
        // step — handle only the few that need SPECIFIC input (backup, RGB-mode,
        // lock, and the terminal dashboard), and advance every other
        // informational step by clicking whichever primary control is present.
        const deadline = Date.now() + 120_000;
        while (Date.now() < deadline) {
            if (await isVis(dashboardMarker)) {
                await this.dismissBetaNotice();
                await this.waitShort(500);
                return;
            }
            // Onboarding locks the wallet once setup completes. Callers that
            // want the "just-onboarded, still locked" endpoint (the default
            // suite's contract) stop here; the rest unlock (Argon2id again) to
            // land on the dashboard.
            if (await isVis(this.selectors.lockScreen.unlockButton)) {
                if (stopAtLock) {
                    await this.waitShort(300);
                    return;
                }
                await this.page.locator(this.selectors.lockScreen.passwordInput).fill(password);
                await this.page.locator(this.selectors.lockScreen.unlockButton).click();
                await this.page
                    .locator(dashboardMarker)
                    .waitFor({ state: 'visible', timeout: 45000 });
                await this.dismissBetaNotice();
                await this.waitShort(500);
                return;
            }
            // Screens needing specific interaction before they'll advance.
            if (await isVis(this.selectors.backupScreen.marker)) {
                await this.completeBackupStep();
                await this.waitShort();
                continue;
            }
            if (await isVis(this.selectors.accountsScreen.marker)) {
                await this.enableAllAccounts();
                if (testNetworks) await this.chooseTestNetworksOnCreate();
                await this.page.locator(this.selectors.accountsScreen.continueButton).click();
                await this.waitShort();
                continue;
            }
            const restoreButton = 'button:has-text("Restore backup")';
            if (restoreRgbBackup && (await isVis(restoreButton))) {
                await this.page.locator(restoreButton).first().click();
                await this.page
                    .locator(restoreButton)
                    .waitFor({ state: 'detached', timeout: 180_000 })
                    .catch(() => undefined);
                continue;
            }
            // Informational steps (passkey, Nostr identity, RGB cloud
            // restore): click the primary advance control. Order matters —
            // prefer "skip"/"continue" over destructive choices ("Add Passkey",
            // "Import & Continue" are NOT listed, so they're never clicked).
            const advanceButtons = [
                'button:has-text("Skip for now")',
                'button:has-text("Get Started")',
                'button:has-text("Continue"):not(:has-text("Import"))',
            ];
            let advanced = false;
            for (const b of advanceButtons) {
                if (await isVis(b)) {
                    // A step can re-render or hand over to the next one while this
                    // click waits; the loop then re-reads the screen instead.
                    await this.page
                        .locator(b)
                        .first()
                        .click({ timeout: 5000 })
                        .catch(() => undefined);
                    await this.waitShort();
                    advanced = true;
                    break;
                }
            }
            if (advanced) continue;
            await this.page.waitForTimeout(300);
        }
        throw new Error('advanceToDashboard: never reached the dashboard within 120s');
    }

    /**
     * Complete the create-path onboarding flow through to the (unlocked)
     * dashboard. Robust to onboarding drift via the shared loop — the older
     * fixed if-chain silently broke once passkey / Nostr / RGB-mode / lock
     * screens were added. Callers that need the wallet locked lock it explicitly
     * afterwards (lockWallet / "force lock"), so ending on the dashboard is fine.
     */
    async completeOnboarding(password: string) {
        await this.completeCreateOnboarding(password);
    }

    /**
     * Check if onboarding is complete (shows lock screen or dashboard)
     */
    async isOnboardingComplete(): Promise<boolean> {
        const lockScreenExists = await this.exists('input[type="password"]');
        const dashboardExists = await this.exists('[data-testid="dashboard-action-deposit"]');
        return lockScreenExists || dashboardExists;
    }
}
