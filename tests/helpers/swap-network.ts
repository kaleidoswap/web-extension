import type { Page } from "@playwright/test";

import { expect } from "../fixtures/extension";

/**
 * The Swap screen never asks for its network: mainnet by default, or the only
 * network the wallet's accounts use. A wallet with test accounts switches it in
 * the header; this helper does that when the header names another network.
 */
export async function chooseSwapNetwork(page: Page, network: string): Promise<void> {
  const badge = page.getByTestId("swap-network-badge");
  await expect(badge).toBeVisible({ timeout: 15_000 });
  if ((await badge.innerText()).trim().toLowerCase() !== network.toLowerCase()) {
    await badge.click();
    await page.getByRole("option", { name: network, exact: true }).click();
  }
  await expect(badge).toHaveText(network);
}
