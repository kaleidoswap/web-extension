import { test, expect, openPopup } from './fixtures/extension';

/**
 * Default RGB-L1 QA smoke sweep.
 *
 * This test is intentionally cheap and backend-free. It proves that the built
 * extension can be loaded by Playwright, that a clean profile reaches the
 * onboarding surface, and that boot-time console errors are not present.
 * Live/funded RGB-L1 receive/send/balance checks are opt-in through
 * `RGB_L1_LIVE=1 pnpm qa rgb-l1` and existing node-backed specs.
 */
test.describe('@qa-rgb-l1 RGB-L1 QA smoke sweep', () => {
  test('loads the extension and records clean-profile RGB-L1 prerequisites', async ({
    context,
    extensionId,
  }) => {
    const consoleMessages: string[] = [];
    const pageErrors: string[] = [];
    const page = await openPopup(context, extensionId, {
      beforeGoto: async (candidatePage) => {
        candidatePage.on('console', (message) => {
          if (['error', 'warning'].includes(message.type())) {
            consoleMessages.push(`${message.type()}: ${message.text()}`);
          }
        });
        candidatePage.on('pageerror', (error) => pageErrors.push(error.message));
      },
    });

    await expect(page.locator('body')).not.toBeEmpty();
    await expect(page.getByText(/create.*wallet/i).first()).toBeVisible();
    await expect(page.getByText(/import.*wallet/i).first()).toBeVisible();

    await page.screenshot({
      path: 'test-results/qa/rgb-l1-extension-popup.png',
      fullPage: true,
    });
    await test.info().attach('rgb-l1-extension-popup', {
      path: 'test-results/qa/rgb-l1-extension-popup.png',
      contentType: 'image/png',
    });

    const storage = await page.evaluate(() => chrome.storage.local.get(null));
    expect(storage).toBeDefined();

    await test.info().attach('rgb-l1-smoke-checklist', {
      body: [
        'pass: extension service worker loaded',
        'pass: popup body rendered',
        'pass: create/import wallet entry points visible',
        'blocked: live RGB-L1 balances require RGB_L1_LIVE=1 and RLN_NODE_URL',
        'blocked: live RGB-L1 send/receive require funded test setup',
      ].join('\n'),
      contentType: 'text/plain',
    });

    expect(pageErrors).toEqual([]);
    expect(consoleMessages.filter((entry) => /uncaught|failed to load/i.test(entry))).toEqual([]);

    await page.close();
  });
});
