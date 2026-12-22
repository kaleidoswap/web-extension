import type { Page } from "@playwright/test";

import { BasePage } from "./base";

export interface PopupSwapResult {
  paymentHash: string;
  fromTicker: string;
  toTicker: string;
  fromAmount: string;
  toAmount: string;
}

export class SwapPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  async waitForInput(timeout = 60_000) {
    await this.page
      .locator('[data-testid="swap-input-step"]')
      .waitFor({ state: "visible", timeout });
  }

  async selectVenue(venue: "kaleidoswap" | "flashnet") {
    const tab = this.page.getByRole("tab", {
      name: venue === "flashnet" ? /Flashnet/ : /KaleidoSwap/,
    });
    if (await tab.isVisible().catch(() => false)) {
      await tab.click();
    }
    await this.page
      .locator('[data-testid="swap-input-step"]')
      .waitFor({ state: "visible", timeout: 30_000 });
  }

  private async selectAsset(side: "from" | "to", ticker: string) {
    const inputStep = this.page.locator('[data-testid="swap-input-step"]');
    const attribute = side === "from" ? "data-from-ticker" : "data-to-ticker";
    const current = await inputStep.getAttribute(attribute);
    if (current?.toUpperCase() === ticker.toUpperCase()) return;

    const sectionLabel = side === "from" ? "You Pay" : "You Receive";
    const section = this.page.getByText(sectionLabel, { exact: true }).locator("..").locator("..");
    const trigger = section
      .getByRole("button")
      .filter({ hasText: current || "Select" })
      .first();
    await trigger.click();

    const modalLabel = side === "from" ? "From Asset" : "To Asset";
    await this.page.getByText(modalLabel, { exact: true }).waitFor({ state: "visible" });
    const search = this.page.locator('input[placeholder="Search..."]').last();
    await search.fill(ticker);
    const modal = this.page.getByText(modalLabel, { exact: true }).locator("../../../..");
    const option = modal.getByRole("button").filter({ hasText: ticker }).last();
    await option.click();
    await this.page
      .locator(`[data-testid="swap-input-step"][${attribute}="${ticker}"]`)
      .waitFor({ state: "visible", timeout: 15_000 });
  }

  async selectPair(fromTicker: string, toTicker: string) {
    await this.selectAsset("from", fromTicker);
    await this.selectAsset("to", toTicker);
  }

  async enterAmount(value: string) {
    await this.page.locator('[data-testid="swap-input-step"] input[placeholder="0"]').fill(value);
  }

  async waitForQuote(provider: RegExp, timeout = 60_000) {
    const inputStep = this.page.locator('[data-testid="swap-input-step"]');
    await inputStep.getByText("Provider", { exact: true }).waitFor({ state: "visible", timeout });
    await inputStep.getByText(provider).waitFor({ state: "visible", timeout });
    const submit = inputStep.getByRole("button", { name: "Review", exact: true }).last();
    await submit.waitFor({ state: "visible", timeout });
    await submit.click();
    await this.page.locator('[data-testid="swap-review"]').waitFor({
      state: "visible",
      timeout,
    });
  }

  async reviewQuoteId(): Promise<string> {
    return (
      (await this.page.locator('[data-testid="swap-review"]').getAttribute("data-quote-id")) || ""
    );
  }

  async confirmAndWaitForSettlement(timeout = 5 * 60_000): Promise<PopupSwapResult> {
    await this.page.getByRole("button", { name: "Confirm Swap" }).click();
    const success = this.page.locator('[data-testid="swap-success"]');
    await success.waitFor({ state: "visible", timeout });
    return {
      paymentHash: (await success.getAttribute("data-payment-hash")) || "",
      fromTicker: (await success.getAttribute("data-from-ticker")) || "",
      toTicker: (await success.getAttribute("data-to-ticker")) || "",
      fromAmount: (await success.getAttribute("data-from-amount")) || "",
      toAmount: (await success.getAttribute("data-to-amount")) || "",
    };
  }

  async backToWallet() {
    await this.page.getByRole("button", { name: "Back to Wallet" }).click();
  }
}
