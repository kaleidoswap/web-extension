import { test, expect, openPopup, lockWallet, clearExtensionStorage } from './fixtures/extension'
import { DashboardPage } from './helpers/page-objects/dashboard'
import { DepositPage } from './helpers/page-objects/deposit'
import { LockScreenPage } from './helpers/page-objects/lock-screen'
import { OnboardingPage } from './helpers/page-objects/onboarding'
import { WithdrawPage } from './helpers/page-objects/withdraw'
import { openDashboard } from './helpers/dashboard-fixture'
import { lightningBolt11Fixture } from './unit/fixtures/lightning-bolt11'
import { TEST_ADDRESSES, TEST_CREDENTIALS } from './helpers/test-data'

async function createLockedWallet(context: Parameters<typeof clearExtensionStorage>[0], extensionId: string) {
  await clearExtensionStorage(context)

  const page = await openPopup(context, extensionId)
  const onboarding = new OnboardingPage(page)

  await onboarding.completeOnboarding(TEST_CREDENTIALS.password)
  await page.waitForTimeout(500)
  await lockWallet(page)
  await page.close()
}

async function openUnlockedWallet(context: Parameters<typeof clearExtensionStorage>[0], extensionId: string) {
  const page = await openPopup(context, extensionId)
  const lockScreen = new LockScreenPage(page)

  await lockScreen.unlock(TEST_CREDENTIALS.password)
  await page.waitForTimeout(1000)

  return page
}

test.describe('Transfer Paths', () => {
  test.setTimeout(90000)

  test('shows the deposit asset picker with BTC and new wallet-family entries', async ({ context, extensionId }) => {
    // Account availability is explicit for the asset-picker rendering test.
    const page = await openDashboard(context, extensionId, { connectSpark: true })
    const dashboard = new DashboardPage(page)
    const deposit = new DepositPage(page)

    await dashboard.clickDeposit()
    await deposit.waitForDeposit()

    await expect(page.locator('[data-testid="deposit-asset-btc"]')).toBeVisible()
    await page.getByTestId("deposit-add-asset").click()
    await expect(page.locator('[data-testid="deposit-new-asset-rgb"]')).toBeVisible()
    await expect(page.locator('[data-testid="deposit-new-asset-spark"]')).toBeVisible()
    await expect(page.locator('[data-testid="deposit-new-asset-arkade"]')).toBeVisible()

    expect(await deposit.hasBitcoinAsset()).toBe(true)
    expect(await deposit.hasNewAssetOption('spark')).toBe(true)
  })

  test('detects Bitcoin withdraw destinations without requiring route execution', async ({ context, extensionId }) => {
    await createLockedWallet(context, extensionId)
    const page = await openUnlockedWallet(context, extensionId)
    const dashboard = new DashboardPage(page)
    const withdraw = new WithdrawPage(page)

    await dashboard.clickWithdraw()
    await withdraw.waitForWithdraw()
    // An empty destination just disables Review; no hint text is shown.
    await expect(page.getByRole('button', { name: 'Review Payment' })).toBeDisabled()
    await expect(page.locator('#review-payment-help')).toHaveCount(0)
    await withdraw.enterDestination(TEST_ADDRESSES.bitcoin.legacy)

    await expect(page.locator('[data-testid="withdraw-detected-network"]')).toHaveText('Detected: On-chain')
    // A fresh wallet has no BTC: the neutral empty-account notice replaces the
    // review help and describes the still-disabled button (8bb059da).
    const reviewButton = page.getByRole('button', { name: 'Review Payment' })
    const emptyNotice = page.locator('#withdraw-empty-account-notice')
    await expect(emptyNotice).toBeVisible()
    await expect(emptyNotice).toHaveAttribute('role', 'status')
    await expect(emptyNotice).toContainText(/account has no BTC yet\. Receive some to send from it\./)
    await expect(page.locator('#review-payment-help')).toHaveCount(0)
    await expect(reviewButton).toBeDisabled()
    await expect(reviewButton).toHaveAttribute('aria-describedby', 'withdraw-empty-account-notice')
    await page.screenshot({ path: '.qa-state/ux-review-payment-help.png' })
  })

  test('empty-account notice on a valid destination links to Receive for that asset', async ({ context, extensionId }) => {
    await createLockedWallet(context, extensionId)
    const page = await openUnlockedWallet(context, extensionId)
    const dashboard = new DashboardPage(page)
    const withdraw = new WithdrawPage(page)

    await dashboard.clickWithdraw()
    await withdraw.waitForWithdraw()
    await withdraw.enterDestination(TEST_ADDRESSES.bitcoin.legacy)
    await expect(page.locator('[data-testid="withdraw-detected-network"]')).toHaveText('Detected: On-chain')

    const emptyNotice = page.locator('#withdraw-empty-account-notice')
    await expect(emptyNotice).toBeVisible()
    await emptyNotice.getByRole('button', { name: 'Receive BTC' }).click()

    // Receive opens with BTC preselected, skipping the asset picker.
    await expect(page.getByRole('banner').getByText('Receive BTC', { exact: true })).toBeVisible()
    await expect(page.locator('[data-testid="deposit-asset-btc"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="withdraw-detected-network"]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Review Payment' })).toHaveCount(0)
    await page.screenshot({ path: '.qa-state/ux-empty-account-receive.png' })
  })

  test('detects Lightning withdraw destinations without requiring route execution', async ({ context, extensionId }) => {
    await createLockedWallet(context, extensionId)
    const page = await openUnlockedWallet(context, extensionId)
    const dashboard = new DashboardPage(page)
    const withdraw = new WithdrawPage(page)

    await dashboard.clickWithdraw()
    await withdraw.waitForWithdraw()
    await withdraw.enterDestination(lightningBolt11Fixture({ hrp: "lnbc10n", timestamp: Math.floor(Date.now() / 1000) }))

    await expect(page.locator('[data-testid="withdraw-detected-network"]')).toHaveText('Detected: Lightning')
  })
})
