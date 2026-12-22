import { expect, type Locator, type Page } from "@playwright/test";
import { BasePage } from "./base";

/**
 * Page Object for the Dashboard
 */
export class DashboardPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  // Selectors
  private selectors = {
    header: {
      logo: "text=KaleidoSwap",
      settingsButton: '[data-testid="bottom-nav-settings"]',
      networkSelector: "[data-network-selector]",
    },
    balance: {
      totalBalance: "[data-total-balance]",
      btcBalance: "[data-btc-balance]",
      visibilityToggle: 'button[aria-label*="visibility"]',
    },
    actionButtons: {
      deposit: '[data-testid="dashboard-action-deposit"]',
      withdraw: '[data-testid="dashboard-action-withdraw"]',
      swap: '[data-testid="dashboard-action-swap"]',
    },
    tabs: {
      // bottom-nav-items.ts ids: "dashboard" (Wallet tab) / "activity-list"
      // (Activity tab) — NOT "wallet"/"activity".
      wallet: '[data-testid="bottom-nav-dashboard"]',
      activity: '[data-testid="bottom-nav-activity-list"]',
    },
  };

  get assetsHeading(): Locator {
    return this.page.getByTestId("dashboard-assets-heading");
  }

  /** Wrapper around kaleido-ui's WalletAssetList (Dashboard.tsx). */
  get assetList(): Locator {
    return this.page.getByTestId("dashboard-asset-list");
  }

  /**
   * Children of WalletAssetList's wrapper: the AssetCards, plus loading
   * skeletons and empty states, which never match a name or ticker.
   */
  get assetRows(): Locator {
    return this.assetList.locator(":scope > div > div");
  }

  /**
   * The asset card whose name or ticker is exactly `nameOrTicker`. Scoped to
   * the asset list so the USDT home card above it ("USDT · Dollars on
   * Bitcoin") and look-alike tickers such as L-USDT never match.
   */
  assetRow(nameOrTicker: string): Locator {
    return this.assetRows
      .filter({ has: this.page.getByText(nameOrTicker, { exact: true }) })
      .first();
  }

  actionButton(action: "deposit" | "withdraw" | "swap"): Locator {
    return this.page.locator(this.selectors.actionButtons[action]);
  }

  /**
   * Wait until the unlocked dashboard is rendered and usable: the three
   * action tiles and the assets heading are all visible. Unlock (Argon2id in
   * a cold popup) and the first dashboard paint have no fixed duration, so
   * callers wait on this instead of sleeping.
   */
  async waitForReady(timeout = 30000) {
    await expect(this.page.locator('input[type="password"]')).toHaveCount(0, { timeout });
    for (const action of ["deposit", "swap", "withdraw"] as const) {
      await expect(this.actionButton(action)).toBeVisible({ timeout });
    }
    await expect(this.assetsHeading).toBeVisible({ timeout });
  }

  /**
   * Check if on dashboard
   */
  async isOnDashboard(): Promise<boolean> {
    // Look for multiple dashboard indicators
    const hasDepositButton = await this.exists(this.selectors.actionButtons.deposit);
    const hasWithdrawButton = await this.exists(this.selectors.actionButtons.withdraw);
    const hasSwapButton = await this.exists(this.selectors.actionButtons.swap);

    return hasDepositButton && hasWithdrawButton && hasSwapButton;
  }

  /**
   * Get total balance (if visible)
   */
  async getTotalBalance(): Promise<string | null> {
    try {
      const balanceElement = this.page.locator("[data-total-balance]").first();
      return await balanceElement.textContent();
    } catch {
      return null;
    }
  }

  /**
   * Force a balance refresh (BalanceBreakdown's refresh icon, kaleido-ui).
   * The popup's own protocol connection has independent sync state from
   * any out-of-band SDK balance check — confirming a deposit arrived via
   * a separate reader does NOT mean the popup's own wallet has picked it
   * up yet. Call this (on the dashboard) before navigating to Withdraw,
   * or "0 sats avail." blocks the Review Payment button indefinitely.
   */
  async clickRefresh(settleMs = 3000) {
    const button = this.page.locator('button[title="Refresh balances"]');
    // Disabled while a refresh is already in flight (isRefreshing) —
    // don't fight Playwright's own actionability retry over a button
    // that may legitimately be mid-spin; just skip this round.
    if (await button.isEnabled().catch(() => false)) {
      await button.click();
    }
    await this.page.waitForTimeout(settleMs);
  }

  /**
   * Click Deposit button (receive funds into wallet)
   */
  async clickDeposit() {
    await this.click(this.selectors.actionButtons.deposit);
    await this.waitShort();
  }

  /**
   * Click Withdraw button (send funds out of wallet)
   */
  async clickWithdraw() {
    await this.click(this.selectors.actionButtons.withdraw);
    await this.waitShort();
  }

  /**
   * Click Swap button
   */
  async clickSwap() {
    await this.click(this.selectors.actionButtons.swap);
    await this.waitShort();
  }

  // Backward-compatible aliases for older tests.
  async clickReceive() {
    await this.clickDeposit();
  }

  async clickSend() {
    await this.clickWithdraw();
  }

  /**
   * Navigate to Assets tab
   */
  async goToAssetsTab() {
    await this.page.locator(this.selectors.tabs.wallet).click();
    await this.waitShort();
  }

  /**
   * Navigate to Activity tab
   */
  async goToActivityTab() {
    await this.page.locator(this.selectors.tabs.activity).click();
    await this.waitShort();
  }

  /**
   * Select an asset from the list
   */
  async selectAsset(assetName: string) {
    await this.assetRow(assetName).click();
    await this.waitShort();
  }

  /**
   * Check if asset exists in list
   */
  async hasAsset(assetName: string): Promise<boolean> {
    return this.assetRow(assetName)
      .isVisible()
      .catch(() => false);
  }

  /**
   * Get asset count
   */
  async getAssetCount(): Promise<number> {
    return this.assetRows.count();
  }

  /**
   * Poll the dashboard until an asset row whose name or ticker is exactly
   * `nameOrTicker` is listed, refreshing between attempts.
   *
   * This is the ONLY valid way to observe an RGB receive that the popup
   * itself requested. An RGB invoice records a pending transfer in the
   * *generating wallet's own DB* (see RgbLibWasmAdapter.receive: "Generating
   * an invoice records a pending transfer in the wallet DB"), and for a
   * blinded receive the blinding secret lives only there. A second wallet
   * instance built from the same mnemonic — an out-of-band SDK reader, say —
   * has no such row, so its `refresh` never fetches the consignment and its
   * asset balance stays 0 forever. RGB-L1 state is not seed-recoverable;
   * that is exactly why the product ships VSS/local state backup.
   *
   * The popup reopens on the last view (e.g. Receive), so every attempt first
   * navigates back to the dashboard. Returns the row's text (name, displayed
   * balance and ticker) so a caller can assert on the amount; throws with the
   * listed rows when it never appears.
   */
  async waitForAssetVisible(
    nameOrTicker: string,
    {
      timeoutMs = 600_000,
      password,
      settled = false,
    }: {
      timeoutMs?: number;
      password?: string;
      /** Also wait until the row no longer carries the Pending status badge. */
      settled?: boolean;
    } = {},
  ): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    const row = this.assetRow(nameOrTicker);
    let lastSeen: string | null = null;
    while (Date.now() < deadline) {
      const navTimeout = Math.max(1_000, Math.min(30_000, deadline - Date.now()));
      await this.returnToDashboard(8, navTimeout, password).catch(() => undefined);
      if (await row.isVisible().catch(() => false)) {
        const text = await this.readRow(row);
        lastSeen = text;
        if (!settled || !(await this.isRowPending(row))) return text;
      }
      if (Date.now() >= deadline) break;
      await this.clickRefresh(Math.min(5_000, Math.max(0, deadline - Date.now())));
    }
    const listed = await this.assetRows
      .evaluateAll((rows) =>
        rows.map((r) => (r as HTMLElement).innerText.replace(/\s+/g, " ").trim()),
      )
      .catch(() => [] as string[]);
    throw new Error(
      `Asset ${nameOrTicker} never appeared${settled ? " settled" : ""} on the dashboard ` +
        `within ${timeoutMs}ms` +
        (lastSeen ? ` (last seen: ${lastSeen.replace(/\s+/g, " ").trim()})` : "") +
        `. Asset list showed: ${listed.length ? listed.join(" | ") : "(no asset rows rendered)"}`,
    );
  }

  private async readRow(row: Locator): Promise<string> {
    return row
      .innerText()
      .catch(() => row.textContent())
      .then((text) => text ?? "")
      .catch(() => "");
  }

  private async isRowPending(row: Locator): Promise<boolean> {
    const badges = await row
      .locator('[data-slot="status-badge"]')
      .allInnerTexts()
      .catch(() => [] as string[]);
    return badges.some((text) => /pending/i.test(text));
  }

  /**
   * Toggle balance visibility
   */
  async toggleBalanceVisibility() {
    const toggleBtn = this.page.locator('button[aria-label*="visibility"]').first();
    const exists = (await toggleBtn.count()) > 0;

    if (exists) {
      await toggleBtn.click();
      await this.waitShort();
    }
  }

  /**
   * Open settings
   */
  async openSettings() {
    const settingsBtn = this.page.locator(this.selectors.header.settingsButton);
    await settingsBtn.click();
    await this.waitShort();
  }

  async openAccountSettings(account: "rgb" | "bark" | "nostr") {
    await this.openSettings();
    await this.page.getByTestId("settings-accounts-toggle").click();
    await this.page.getByTestId(`settings-protocol-${account}`).click();
  }

  /** Moves the RGB account to `network` (its radio label) from its settings page. */
  async switchRgbNetwork(network: string, password?: string) {
    await this.openAccountSettings("rgb");
    const region = this.page.getByRole("region", { name: "Network" });
    const toggle = region.locator('button[aria-controls="rgb-network-panel"]');
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await region.getByRole("radio", { name: network, exact: true }).click();
    const apply = region.getByRole("button", {
      name: new RegExp(`^(Switch to|Connect on) ${network}$`),
    });
    if (await apply.isVisible()) await apply.click();
    await apply.waitFor({ state: "hidden", timeout: 5 * 60_000 });
    await this.returnToDashboard(6, 30_000, password);
  }

  /**
   * Wait for dashboard to load
   */
  async waitForDashboard(timeout = 10000) {
    await this.waitFor(this.selectors.actionButtons.deposit, timeout);
  }

  /**
   * Recover a dead/blank popup. After a long test-side idle (e.g. a
   * multi-minute Node-side balance-wait between UI steps), Chrome MV3 can
   * terminate the extension's idle service worker; the already-open popup is
   * then left blank/unresponsive (nothing to message). A reload restarts the
   * SW, but the in-memory unlocked session may have died with it — so after
   * reloading, if the lock screen appears, re-unlock with the wallet
   * password before proceeding.
   */
  async recoverPopup(password: string, timeout = 30000) {
    await this.page.reload({ waitUntil: "domcontentloaded" }).catch(() => undefined);
    const passwordInput = this.page.locator('input[placeholder="Password"]');
    const unlockButton = this.page.locator('button:has-text("Unlock Wallet")');
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      // Already back on a live view (any known marker) — done.
      if (
        (await this.exists(this.selectors.actionButtons.deposit)) ||
        (await this.page
          .locator('button[aria-label="Go back"]')
          .first()
          .isVisible()
          .catch(() => false))
      ) {
        return;
      }
      if (
        await passwordInput
          .first()
          .isVisible()
          .catch(() => false)
      ) {
        await passwordInput.first().fill(password);
        await unlockButton.first().click();
        await this.waitShort();
      } else {
        await this.page.waitForTimeout(500);
      }
    }
  }

  /**
   * Navigate back to the dashboard from wherever the popup currently is
   * (Deposit, Withdraw, ...) by repeatedly clicking the header's back
   * arrow. Prefer this over `page.reload()` — a reload resumes whatever
   * view was open (navigation state persists across reload), it does NOT
   * reset to the dashboard.
   *
   * Pass `password` to also survive a dead popup: if the navigation loop
   * finds no live UI at all (no dashboard, no back arrow, no tabs — the
   * post-idle blank state described on recoverPopup), it reloads and
   * re-unlocks once, then resumes navigating.
   */
  async returnToDashboard(maxClicks = 4, timeout = 30000, password?: string) {
    const backButton = this.page.locator('button[aria-label="Go back"]');
    const walletTab = this.page.locator(this.selectors.tabs.wallet);
    const deadline = Date.now() + timeout;
    let recovered = false;
    for (let i = 0; i < maxClicks && Date.now() < deadline; i++) {
      if (await this.exists(this.selectors.actionButtons.deposit)) return;
      if (
        await backButton
          .first()
          .isVisible()
          .catch(() => false)
      ) {
        await backButton.first().click();
        await this.waitShort();
      } else if (await walletTab.isVisible().catch(() => false)) {
        // Activity/other bottom-nav tabs are siblings of Dashboard, not
        // stacked views — no back arrow, switch tabs instead.
        await walletTab.click();
        await this.waitShort();
      } else if (password && !recovered) {
        // No live UI at all — likely the SW idle-terminated during a
        // long wait and the popup is blank. Reload + re-unlock once.
        recovered = true;
        await this.recoverPopup(password);
        i--; // the recovery attempt shouldn't consume a nav click
      } else {
        await this.page.waitForTimeout(500);
      }
    }
    await this.waitForDashboard(timeout);
  }
}
