/**
 * URI intent → send flow.
 *
 * The background parks `bitcoin:`/`lightning:` URIs from page clicks and deep
 * links in `chrome.storage.session`. Until this was fixed nothing read that
 * key, so clicking a payment link did nothing at all. These tests cover the
 * consuming half: the popup picks the URI up, routes to Withdraw, prefills the
 * destination, and clears the key so it can't fire twice.
 */
import { test, expect, openPopup, lockWallet, clearExtensionStorage } from './fixtures/extension'
import type { BrowserContext } from '@playwright/test'
import { LockScreenPage } from './helpers/page-objects/lock-screen'
import { OnboardingPage } from './helpers/page-objects/onboarding'
import { WithdrawPage } from './helpers/page-objects/withdraw'
import { TEST_CREDENTIALS } from './helpers/test-data'

// BIP-173 test vector on testnet/signet: new wallets default to Mutinynet (signet).
const ONCHAIN_ADDRESS = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'
const ONCHAIN_URI = `bitcoin:${ONCHAIN_ADDRESS}`
/** 0.00005 BTC — exercises the BIP-21 amount → sats prefill. */
const ONCHAIN_URI_WITH_AMOUNT = `${ONCHAIN_URI}?amount=0.00005`

async function createLockedWallet(context: BrowserContext, extensionId: string) {
  await clearExtensionStorage(context)

  const page = await openPopup(context, extensionId)
  const onboarding = new OnboardingPage(page)

  await onboarding.completeOnboarding(TEST_CREDENTIALS.password)
  await page.waitForTimeout(500)
  await lockWallet(page)
  await page.close()
}

/** Park a URI the way the background does on a page-link click. */
async function parkUri(context: BrowserContext, uri: string, ageMs = 0) {
  const background = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  await background.evaluate(
    async ({ uri, ageMs }) => {
      await chrome.storage.session.set({ pendingUri: uri, pendingUriAt: Date.now() - ageMs })
    },
    { uri, ageMs },
  )
}

async function readPendingUri(context: BrowserContext) {
  const background = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  return background.evaluate(async () => {
    const stored = await chrome.storage.session.get(['pendingUri', 'pendingUriAt'])
    return stored
  })
}

test.describe('URI intent handoff', () => {
  test.setTimeout(90000)

  test.beforeEach(async ({ context, extensionId }) => {
    await createLockedWallet(context, extensionId)
  })

  test('a parked URI opens Withdraw with the destination prefilled', async ({
    context,
    extensionId,
  }) => {
    await parkUri(context, ONCHAIN_URI)

    const page = await openPopup(context, extensionId)
    await new LockScreenPage(page).unlock(TEST_CREDENTIALS.password)

    const withdraw = new WithdrawPage(page)
    await withdraw.waitForWithdraw()

    await expect(page.locator('[data-testid="withdraw-destination-input"]')).toHaveValue(
      ONCHAIN_URI,
    )
    await expect(page.locator('[data-testid="withdraw-detected-network"]')).toHaveText(
      'Detected: On-chain',
    )
  })

  test('carries the BIP-21 amount into the send form', async ({ context, extensionId }) => {
    await parkUri(context, ONCHAIN_URI_WITH_AMOUNT)

    const page = await openPopup(context, extensionId)
    await new LockScreenPage(page).unlock(TEST_CREDENTIALS.password)
    await new WithdrawPage(page).waitForWithdraw()

    await expect(page.locator('[data-testid="withdraw-detected-network"]')).toHaveText(
      'Detected: On-chain',
    )
    await expect(page.locator('input[placeholder="0"]')).toHaveValue('5,000')
  })

  test('consumes the URI so it does not fire again on the next open', async ({
    context,
    extensionId,
  }) => {
    await parkUri(context, ONCHAIN_URI)

    const page = await openPopup(context, extensionId)
    await new LockScreenPage(page).unlock(TEST_CREDENTIALS.password)
    await new WithdrawPage(page).waitForWithdraw()

    await expect.poll(() => readPendingUri(context)).toEqual({})
  })

  test('ignores a URI parked longer ago than the TTL', async ({ context, extensionId }) => {
    // 5 min TTL + 1s.
    await parkUri(context, ONCHAIN_URI, 5 * 60 * 1000 + 1000)

    const page = await openPopup(context, extensionId)
    await new LockScreenPage(page).unlock(TEST_CREDENTIALS.password)

    // Lands on the dashboard, not Withdraw.
    await expect(page.locator('header >> text=Send')).toHaveCount(0)
    await expect.poll(() => readPendingUri(context)).toEqual({})
  })
})
