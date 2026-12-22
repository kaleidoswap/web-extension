/**
 * UI smoke test — fast, backend-free coverage that gates every MR.
 *
 * Covers startup, the welcome screen and the legal links without a live
 * node, maker or website. CI selects it with `--grep @smoke`.
 */
import { openDashboard } from "./helpers/dashboard-fixture";
import { checkLegalDocuments } from "./helpers/legal-documents";
import { test, expect, openPopup } from "./fixtures/extension";
import { OnboardingPage } from "./helpers/page-objects/onboarding";

test.describe("@smoke extension UI", () => {
  test("background service worker boots", async ({ context }) => {
    let background = context.serviceWorkers()[0];
    if (!background) {
      background = await context.waitForEvent("serviceworker", { timeout: 30000 });
    }
    expect(background).toBeDefined();
    expect(background.url()).toContain("chrome-extension://");
  });

  test("popup renders the onboarding welcome screen (no backend)", async ({
    context,
    extensionId,
  }) => {
    const page = await openPopup(context, extensionId);

    // The popup must paint actual UI, not a blank/error page.
    await expect(page.locator("body")).not.toBeEmpty();

    const onboarding = new OnboardingPage(page);
    await onboarding.waitForReadyState();
    expect(await onboarding.isOnWelcomeScreen()).toBe(true);

    // Both primary entry points into the wallet must be present.
    await expect(page.getByText(/create.*wallet/i).first()).toBeVisible();
    await expect(page.getByText(/import.*wallet/i).first()).toBeVisible();

    await page.close();
  });

  test("opens the website legal documents from welcome", async ({ context, extensionId }) => {
    await checkLegalDocuments(await openPopup(context, extensionId));
  });

  test("opens the website legal documents without accepting the beta notice", async ({
    context,
    extensionId,
  }) => {
    const page = await openDashboard(context, extensionId, { showBetaNotice: true });
    const checkbox = page.getByRole("checkbox", { name: /accept the Terms of Use/ });
    const confirm = page.getByRole("button", { name: "I understand" });
    await expect(checkbox).toBeVisible();
    await checkLegalDocuments(page);
    await expect(checkbox).not.toBeChecked();
    await expect(confirm).toBeDisabled();
    await checkbox.check();
    await expect(confirm).toBeEnabled();
  });
});
