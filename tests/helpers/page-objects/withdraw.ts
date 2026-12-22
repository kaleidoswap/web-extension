import type { Page } from '@playwright/test'

import { BasePage } from './base'

export class WithdrawPage extends BasePage {
  constructor(page: Page) {
    super(page)
  }

  async waitForWithdraw() {
    await this.waitFor('header >> text=Send')
  }

  async enterDestination(value: string) {
    await this.fill('[data-testid="withdraw-destination-input"]', value)
  }

  async getDetectedNetworkLabel() {
    return this.getText('[data-testid="withdraw-detected-network"]')
  }

  async clickMax() {
    // Wait for address-type detection to resolve first — Max/Review can
    // render disabled for a moment while the destination is still decoding.
    await this.page.locator('[data-testid="withdraw-detected-network"]').waitFor({
      state: 'visible',
      timeout: 15000,
    })
    await this.click('button:has-text("Max")')
  }

  /**
   * Fill a specific sat amount instead of Max. For on-chain BTC sends, Max
   * fills 100% of the available balance and the tx then needs balance+fee —
   * always failing with "Insufficient bitcoin funds" by exactly the fee
   * amount (observed: needed = available + ~335 sats, regardless of how
   * much is funded). Use this with an amount comfortably under the funded
   * total when a real broadcast (not just UI mechanics) needs to succeed.
   */
  async fillAmount(sats: number) {
    await this.page.locator('[data-testid="withdraw-detected-network"]').waitFor({
      state: 'visible',
      timeout: 15000,
    })
    await this.fill('input[placeholder="0"]', String(sats))
  }

  async chooseRlnRoute(timeout = 30_000) {
    const route = this.page.locator('[data-testid="withdraw-route-rgb"]')
    await route.waitFor({ state: 'visible', timeout })
    await route.click()
  }

  async clickReviewPayment(timeout = 20000) {
    const button = this.page.locator('button:has-text("Review Payment")')
    await button.waitFor({ state: 'visible', timeout: 15000 })
    // Enabled only once amount + destination are both valid — Max fills the
    // amount asynchronously (and reads from the popup's OWN balance sync,
    // which needs an explicit refresh after an out-of-band deposit; see
    // DashboardPage.clickRefresh), so poll for the disabled attribute to
    // clear rather than clicking immediately.
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (await button.isEnabled()) break
      await this.page.waitForTimeout(250)
    }
    if (!(await button.isEnabled())) {
      throw new Error(
        'Review Payment stayed disabled — the amount is likely still 0. ' +
          'Call DashboardPage.clickRefresh() (possibly a few times) before clickWithdraw().',
      )
    }
    await button.click()
  }

  // RGB invoices get their own review (RgbSendReview); every other route
  // keeps the generic confirmation.
  async clickConfirmAndSend() {
    const button = this.page
      .locator('[data-testid="rgb-sign-and-send"], button:has-text("Confirm & Send")')
      .first()
    await button.waitFor({ state: 'visible', timeout: 15000 })
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline && !(await button.isEnabled())) {
      await this.page.waitForTimeout(250)
    }
    await button.click()
  }

  /**
   * Waits for the send to leave the "Sending.../Waiting for confirmation..."
   * state, then throws with the actual error text if it settled into a
   * failure banner (e.g. "Payment failed: Insufficient bitcoin funds...")
   * rather than silently returning — a swallowed failure here previously
   * surfaced only as a much more confusing "balance never arrived" error
   * several steps later.
   */
  async waitForSendSettled(timeout = 180_000) {
    // Matches every failure surface the withdraw screen can render: the legacy
    // "Payment failed: <reason>" banner, and the verdict system's localized
    // "Transfer failed" / "Transfer status unknown" / "Payment status unknown" copy.
    const failureBanner = this.page.locator(
      'text=/Payment failed|Transfer failed|Transfer status unknown|Payment status unknown/',
    )

    const rgbReview = this.page.locator('[data-testid="rgb-sign-and-send"]')
    if (await rgbReview.isVisible().catch(() => false)) {
      // The RGB review stays mounted until the send lands, then swaps to the
      // status screen; a failure leaves it mounted with a toast.
      await this.page
        .locator('[data-testid="rgb-send-status"]')
        .or(failureBanner)
        .first()
        .waitFor({ state: 'visible', timeout })
    } else {
      await this.page
        .locator('button:has-text("Sending..."), button:has-text("Waiting for confirmation...")')
        .waitFor({ state: 'detached', timeout })
        .catch(() => undefined)
    }

    if (await failureBanner.isVisible().catch(() => false)) {
      const detail = await failureBanner.first().textContent().catch(() => null)
      throw new Error(`Withdraw failed: ${detail ?? 'failure banner (no detail text found)'}`)
    }
  }
}
