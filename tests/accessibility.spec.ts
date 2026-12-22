import { mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import AxeBuilder from '@axe-core/playwright';
import type { Result } from 'axe-core';
import type { Page } from '@playwright/test';
import { test, expect, openPopup, lockWallet, clearExtensionStorage } from './fixtures/extension';
import { OnboardingPage } from './helpers/page-objects/onboarding';
import { TEST_CREDENTIALS } from './helpers/test-data';

/**
 * Accessibility audit — axe-core run against the popup's reachable screens.
 *
 * WCAG 2.1 A/AA rules are evaluated on each screen. Per-screen violations are
 * attached to the test report as JSON and logged to the console. The suite
 * gates on serious/critical violations whose rule id is NOT in ACCEPTED_RULES.
 *
 * Navigation here is intentionally self-contained (button text + input
 * placeholders) rather than going through the shared onboarding page object,
 * whose `h2:has-text(...)` waits no longer match the kaleido-ui PageHeader
 * (it renders titles as <div>, not headings — see docs/accessibility.md).
 */

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/**
 * Node-level waivers for violations that originate in the kaleido-ui design
 * system (shipped as a dependency, not editable here) rather than this repo.
 * A serious/critical violation node is waived only if its `html` contains the
 * signature for a matching rule. Anything else, at serious/critical impact,
 * fails the build. See docs/accessibility.md for the upstream tracking notes.
 *
 * Keep this list tight and signature-specific — it must NOT mask new issues in
 * our own components (e.g. a blanket `color-contrast` waiver would).
 */
type Waiver = { rule: string; htmlIncludes: string; reason: string };

const ACCEPTED: Waiver[] = [
  {
    rule: 'color-contrast',
    htmlIncludes: 'Total Balance',
    reason: 'kaleido-ui BalanceCard label (text-white/40) — fix upstream.',
  },
  {
    rule: 'color-contrast',
    htmlIncludes: 'text-white/45',
    reason: 'kaleido-ui FilterDropdown trigger label (text-white/45) — fix upstream.',
  },
  {
    rule: 'button-name',
    htmlIncludes: 'rounded-full bg-white/[0.08]',
    reason: 'kaleido-ui icon button missing aria-label — fix upstream.',
  },
];

function isWaived(rule: string, html: string): boolean {
  return ACCEPTED.some((w) => w.rule === rule && html.includes(w.htmlIncludes));
}

type ScanResult = {
  screen: string;
  violations: Result[];
};

/**
 * Disable CSS animations/transitions so axe measures the settled visual state.
 * Without this, entrance fade-ins report false-positive color-contrast (axe
 * samples the element mid-fade, blending the text toward the background).
 */
async function freezeAnimations(page: Page) {
  await page.addStyleTag({
    content: `*, *::before, *::after {
      animation-duration: 0s !important;
      animation-delay: 0s !important;
      transition-duration: 0s !important;
      transition-delay: 0s !important;
    }`,
  });
  await page.waitForTimeout(50);
}

async function scan(page: Page, screen: string): Promise<ScanResult> {
  await freezeAnimations(page);
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();

  const body = JSON.stringify(results.violations, null, 2);
  await test.info().attach(`axe-${screen}.json`, { body, contentType: 'application/json' });

  // Also write to a stable folder for offline triage (gitignored).
  const dir = path.join(process.cwd(), 'test-results', 'a11y');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${screen}.json`), body);

  if (results.violations.length > 0) {
    const summary = results.violations
      .map((v) => `  [${v.impact}] ${v.id} (${v.nodes.length}) — ${v.help}`)
      .join('\n');
    console.log(`\n♿ ${screen}: ${results.violations.length} violation rule(s)\n${summary}`);
  } else {
    console.log(`\n♿ ${screen}: no violations 🎉`);
  }

  return { screen, violations: results.violations };
}

/**
 * Build-failing violations: serious/critical, after dropping waived nodes.
 * A rule only fails if it has at least one non-waived offending node.
 */
function gating(violations: Result[]): Result[] {
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({ ...v, nodes: v.nodes.filter((n) => !isWaived(v.id, n.html)) }))
    .filter((v) => v.nodes.length > 0);
}

function describeViolations(violations: Result[]): string {
  return violations
    .map((v) => {
      const targets = v.nodes
        .slice(0, 5)
        .map((n) => `      ${n.target.join(' ')}`)
        .join('\n');
      return `  [${v.impact}] ${v.id} — ${v.help}\n    ${v.helpUrl}\n${targets}`;
    })
    .join('\n');
}

/** Drive the create-wallet flow to completion (dashboard or lock screen). */
async function createWallet(page: Page) {
  // Use the shared flow, including the required RGB-mode selection. Stop at
  // the first lock screen so the dashboard audit can scan the unacknowledged notice.
  await new OnboardingPage(page).completeCreateOnboarding(TEST_CREDENTIALS.password, true);
}

async function advancePastOptionalPasskey(page: Page, collected?: ScanResult[]) {
  const passkeySkip = page.getByRole('button', { name: 'Skip for now' });
  const backupReveal = page.getByRole('button', { name: 'Reveal' });

  const nextStep = await Promise.race([
    passkeySkip.waitFor({ state: 'visible', timeout: 10000 }).then(() => 'passkey' as const),
    backupReveal.waitFor({ state: 'visible', timeout: 10000 }).then(() => 'backup' as const),
  ]);

  if (nextStep === 'passkey') {
    if (collected) {
      collected.push(await scan(page, 'onboarding-passkey'));
    }
    await passkeySkip.click();
    await backupReveal.waitFor({ state: 'visible' });
  }
}

test.describe('Accessibility (axe-core)', () => {
  test.setTimeout(120000);

  test('onboarding flow is accessible', async ({ context, extensionId }) => {
    await clearExtensionStorage(context);
    const page = await openPopup(context, extensionId);

    const collected: ScanResult[] = [];

    // Welcome screen
    await page.getByRole('button', { name: 'Create New Wallet' }).waitFor({ state: 'visible' });
    collected.push(await scan(page, 'onboarding-welcome'));

    // Password screen
    await page.getByRole('button', { name: 'Create New Wallet' }).click();
    collected.push(await scan(page, 'onboarding-passkey-wallet'));
    await page.getByRole('button', { name: 'Use a recovery phrase and password' }).click();
    await page.getByPlaceholder('Enter password').waitFor({ state: 'visible' });
    collected.push(await scan(page, 'onboarding-password'));

    // Backup / recovery-phrase screen
    await page.getByPlaceholder('Enter password').fill(TEST_CREDENTIALS.password);
    await page.getByPlaceholder('Confirm password').fill(TEST_CREDENTIALS.password);
    await page.getByRole('button', { name: 'Continue' }).click();
    await advancePastOptionalPasskey(page, collected);
    await page.getByRole('button', { name: 'Reveal' }).waitFor({ state: 'visible' });
    collected.push(await scan(page, 'onboarding-backup'));

    const failing = collected.flatMap((c) => gating(c.violations));
    expect(failing, `\n${describeViolations(failing)}`).toEqual([]);
  });

  test('lock screen is accessible', async ({ context, extensionId }) => {
    await clearExtensionStorage(context);

    let page = await openPopup(context, extensionId);
    await createWallet(page);
    await page.waitForTimeout(800);
    await lockWallet(page);
    await page.close();

    page = await openPopup(context, extensionId);
    await page.locator('input[type="password"]').waitFor({ state: 'visible' });

    await expect(page.getByRole('link', { name: 'KaleidoSwap', exact: true })).toBeVisible();
    const { violations } = await scan(page, 'lock-screen');
    const failing = gating(violations);
    expect(failing, `\n${describeViolations(failing)}`).toEqual([]);
  });

  test('dashboard is accessible', async ({ context, extensionId }) => {
    await clearExtensionStorage(context);
    const collectedNoticeScan: ScanResult[] = [];

    let page = await openPopup(context, extensionId);
    await createWallet(page);
    await page.waitForTimeout(800);
    await lockWallet(page);
    await page.close();

    page = await openPopup(context, extensionId);
    await page.locator('input[type="password"]').waitFor({ state: 'visible' });
    await page.locator('input[type="password"]').fill(TEST_CREDENTIALS.password);
    await page.getByRole('button', { name: /Unlock/i }).click();

    // Wait for unlock to complete (Argon2id can take several seconds cold).
    await page.waitForFunction(
      () => !document.querySelector('input[type="password"]'),
      undefined,
      { timeout: 30000 },
    );
    await page.waitForTimeout(1500);

    // Scan the beta risk notice in its own right, then clear it so the
    // dashboard behind it is what the dashboard scan actually sees.
    const notice = page.getByRole('button', { name: 'I understand' });
    if (await notice.isVisible().catch(() => false)) {
      collectedNoticeScan.push(await scan(page, 'beta-notice'));
      await page.getByRole('checkbox', { name: /accept the Terms of Use/ }).check();
      await notice.click();
      await notice.waitFor({ state: 'hidden', timeout: 10000 });
    }

    const { violations } = await scan(page, 'dashboard');
    const failing = gating([...violations, ...collectedNoticeScan.flatMap((s) => s.violations)]);
    expect(failing, `\n${describeViolations(failing)}`).toEqual([]);
  });
});

test.describe('Keyboard navigation', () => {
  test.setTimeout(120000);

  test('lock screen is keyboard operable with a visible focus indicator', async ({
    context,
    extensionId,
  }) => {
    await clearExtensionStorage(context);

    let page = await openPopup(context, extensionId);
    await createWallet(page);
    await page.waitForTimeout(800);
    await lockWallet(page);
    await page.close();

    page = await openPopup(context, extensionId);
    await freezeAnimations(page);
    const passwordInput = page.locator('input[type="password"]');
    await passwordInput.waitFor({ state: 'visible' });

    // The password field is auto-focused on load.
    await expect(passwordInput).toBeFocused();

    // Fill the password so the (otherwise disabled) Unlock button is focusable,
    // then Tab forward — focus must reach it (no keyboard trap) with a visible
    // focus indicator (kaleido-ui applies focus-visible:ring on keyboard focus).
    await passwordInput.fill(TEST_CREDENTIALS.password);
    await passwordInput.focus();

    let reachedUnlock = false;
    let focusedRingOk = false;
    for (let i = 0; i < 6 && !reachedUnlock; i += 1) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return null;
        const style = getComputedStyle(el);
        const hasRing =
          (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) ||
          (style.boxShadow !== 'none' && style.boxShadow !== '');
        return {
          text: (el.textContent || '').trim(),
          type: el.getAttribute('type'),
          hasRing,
        };
      });
      if (!info) continue;
      if (info.type === 'submit' || /unlock/i.test(info.text)) {
        reachedUnlock = true;
        focusedRingOk = info.hasRing;
      }
    }

    expect(reachedUnlock, 'Tab order should reach the Unlock button').toBe(true);
    expect(focusedRingOk, 'Focused Unlock button should have a visible focus indicator').toBe(true);

    // Enter submits the form from the password field (keyboard-only unlock):
    // the lock screen reacts — either the button flips to "Unlocking…" or the
    // password field is torn down as the unlock proceeds.
    await passwordInput.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () =>
        /unlocking/i.test(document.body.innerText) ||
        !document.querySelector('input[type="password"]'),
      undefined,
      { timeout: 10000 },
    );
  });
});
