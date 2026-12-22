import { expect } from '@playwright/test'

import { clearExtensionStorage, lockWallet, openPopup, test } from './fixtures/extension'
import { DashboardPage } from './helpers/page-objects/dashboard'
import { DepositPage } from './helpers/page-objects/deposit'
import { LockScreenPage } from './helpers/page-objects/lock-screen'
import { OnboardingPage } from './helpers/page-objects/onboarding'
import { TEST_CREDENTIALS } from './helpers/test-data'

const RUN_EXTERNAL_SPARK_FAUCET_TESTS = process.env.RUN_EXTERNAL_SPARK_FAUCET_TESTS === '1'
const SPARK_FAUCET_URL = process.env.SPARK_FAUCET_URL ?? 'https://app.lightspark.com/regtest-faucet'
const SPARK_FAUCET_AMOUNT_SATS = process.env.SPARK_FAUCET_AMOUNT_SATS ?? '500'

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

test.describe('Transfer Integrations', () => {
  test.skip('[integration][external] generates a Spark BTC deposit address against the local wallet environment', async () => {})

  test.skip('[integration][external] settles a Spark BTC withdraw against a local maker Spark wallet', async () => {})

  test('[integration][external] settles a Spark BTC deposit from the Lightspark regtest faucet into the extension', async ({ context, extensionId }) => {
    test.skip(!RUN_EXTERNAL_SPARK_FAUCET_TESTS, 'Set RUN_EXTERNAL_SPARK_FAUCET_TESTS=1 to enable the external faucet flow.')

    await createLockedWallet(context, extensionId)

    const extensionPage = await openUnlockedWallet(context, extensionId)
    const dashboard = new DashboardPage(extensionPage)
    const deposit = new DepositPage(extensionPage)

    await dashboard.clickDeposit()
    await deposit.waitForDeposit()
    await deposit.selectBitcoin()

    const hasSparkRoute = await deposit.chooseSparkRouteIfVisible()
    test.skip(!hasSparkRoute, 'Spark receive route is not available in this local wallet state.')

    await deposit.waitForGeneratedAddress()
    const sparkAddress = await deposit.getGeneratedAddress()

    expect(sparkAddress).toBeTruthy()
    expect(sparkAddress).toMatch(/^sparkrt1/i)

    const faucetPage = await context.newPage()
    await faucetPage.goto(SPARK_FAUCET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await faucetPage.getByPlaceholder('500').fill(SPARK_FAUCET_AMOUNT_SATS)
    await faucetPage.getByPlaceholder('bcrt1... or sparkrt1...').fill(sparkAddress!)
    await faucetPage.getByRole('button', { name: 'Send Funds' }).click()

    await expect(extensionPage.getByText('Payment Received!', { exact: true })).toBeVisible({ timeout: 120000 })
  })

  test.skip('[integration][blocked] settles an Arkade BTC withdraw once maker-side Arkade wallet support exists', async () => {})

  test.skip('[integration][blocked] settles an Arkade BTC deposit once Arkade receive/send flows are wired end-to-end', async () => {})

  test.skip('[integration][blocked] supports BIP21 withdraw parsing and route selection', async () => {})

  test.skip('[integration][blocked] exposes RGB, Spark, and Arkade choices for compatible Lightning invoice withdrawals', async () => {})

  test.skip('[integration][external] swaps BTC into a Spark-native asset through the live local environment', async () => {})

  test.skip('[integration][blocked] swaps a Spark-native asset back into BTC once the reverse path is available in the UI', async () => {})
})
