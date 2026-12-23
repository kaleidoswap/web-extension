/**
 * Turning the bark account on, the way a user does: onboard, open Settings,
 * pick the Bark row, press Connect.
 *
 * The service-worker spec proves the wasm runs; this proves the account is
 * reachable at all. Everything between the button and the adapter — the store
 * action, the background route, the storage branch that records
 * `protocols.bark.connected`, and the wallet-state payload that carries the
 * status back — only exists on this path, and each of those was missing at
 * some point while it was built.
 *
 * Opt-in (BARK_INTEGRATION=true): the connect reaches Second's signet server.
 */

import { test, expect, openPopup } from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import { isIntegrationEnabled, TEST_PASSWORD } from "./helpers/_helpers";

const integrationEnabled = isIntegrationEnabled("BARK_INTEGRATION");

// Never capture traces/screenshots/videos — this spec may use a funded signet mnemonic.
test.use({ trace: "off", screenshot: "off", video: "off" });

test.describe("Bark (signet) — connecting the account from Settings", () => {
  test.skip(
    !integrationEnabled,
    "BARK_INTEGRATION is not set to true — see tests/integration-e2e/README.md",
  );

  test("connects from the settings page and reports the account connected", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(3 * 60_000);

    const page = await openPopup(context, extensionId);
    const funded = process.env.BARK_TEST_MNEMONIC?.trim();
    const onboarding = new OnboardingPage(page);
    // A funded seed also proves the balance reaches the popup through the
    // background's GET_ONCHAIN_BALANCE branch, which syncs bark before reading.
    if (funded) {
      await onboarding.completeImportOnboarding(funded, TEST_PASSWORD);
    } else {
      await onboarding.completeCreateOnboarding(TEST_PASSWORD);
    }

    const dashboard = new DashboardPage(page);
    await dashboard.waitForDashboard(60_000);
    await dashboard.openAccountSettings("bark");
    // PageHeader renders its title as plain text, not a heading.
    await expect(page.getByText("Bark", { exact: true }).first()).toBeVisible();

    const connect = page.getByRole("button", { name: "Connect", exact: true });
    await expect(connect).toBeVisible();
    await connect.click();

    // The page swaps Connect for Disconnect off the wallet-state broadcast, so
    // seeing it means the status actually made the round trip from the worker.
    await expect(page.getByRole("button", { name: "Disconnect" })).toBeVisible({
      timeout: 60_000,
    });

    const background =
      context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));

    const stored = await background.evaluate(async () => {
      const result = await chrome.storage.local.get("protocols");
      return (result.protocols as Record<string, { connected?: boolean; network?: string }>)?.bark;
    });
    // Persisted, so the next unlock reconnects it without the user going back
    // to Settings.
    expect(stored?.connected).toBe(true);
    expect(stored?.network).toBe("signet");

    // Read the balance the way the dashboard does — the message route, not the
    // adapter — so the sync-before-read branch is covered too.
    const balance = await page.evaluate(
      async () =>
        await chrome.runtime.sendMessage({
          action: "GET_ONCHAIN_BALANCE",
          data: { protocol: "BARK" },
        }),
    );
    // The background resolves the payload itself — no envelope to unwrap.
    const payload = balance as { confirmed?: number; error?: string };
    expect(payload?.error, `GET_ONCHAIN_BALANCE failed: ${payload?.error}`).toBeUndefined();
    const confirmed = payload?.confirmed ?? 0;
    if (funded) {
      expect(confirmed, "a funded seed should report its VTXO balance").toBeGreaterThan(0);
    } else {
      expect(confirmed).toBe(0);
    }

    // Receive: both rails the account serves, against the live server.
    await page.getByTestId("bark-receive-open").click();
    const shown = page.getByTestId("bark-receive-value");
    await expect(shown).toBeVisible({ timeout: 30_000 });
    expect(await shown.textContent(), "the address rail should show a tark1 address").toMatch(
      /^tark1[0-9a-z]+$/,
    );

    await page.getByRole("button", { name: "Lightning", exact: true }).click();
    await page.getByLabel("Amount in sats").fill("1000");
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(shown).toBeVisible({ timeout: 30_000 });
    expect(
      await shown.textContent(),
      "the Lightning rail should show a signet bolt11 from the Bark server",
    ).toMatch(/^lntbs[0-9a-z]+$/);

    await page.getByRole("button", { name: "On-chain", exact: true }).click();
    await expect(shown).toBeVisible({ timeout: 30_000 });
    expect(
      await shown.textContent(),
      "the on-chain rail should show a signet funding address",
    ).toMatch(/^tb1[0-9a-z]+$/);
    // The minimum and the confirmation count travel with the address: a board
    // under the minimum is money the server keeps.
    await expect(page.getByText(/Send at least .* sats here/)).toBeVisible();

    const adapterConnected = await background.evaluate(() => {
      const pm = (
        globalThis as {
          getProtocolManager: () => { getAdapter(p: string): { isConnected(): boolean } };
        }
      ).getProtocolManager();
      return pm.getAdapter("BARK").isConnected();
    });
    expect(adapterConnected).toBe(true);
  });
});
