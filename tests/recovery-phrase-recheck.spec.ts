import { expect, openPopup, test } from "./fixtures/extension";
import { DashboardPage } from "./helpers/page-objects/dashboard";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import { TEST_CREDENTIALS } from "./helpers/test-data";

test.use({ extensionOffline: true, trace: "off", video: "off", screenshot: "off" });

test.afterEach(async ({ context }) => {
  // Keep the recovery phrase out of the automatic failure snapshot as well.
  await Promise.all(context.pages().map((page) => page.close()));
});

test("hiding the recovery phrase requires a fresh password check", async ({
  context,
  extensionId,
}) => {
  test.setTimeout(150_000);
  const page = await openPopup(context, extensionId);
  await new OnboardingPage(page).completeOnboarding(TEST_CREDENTIALS.password);
  await new DashboardPage(page).openSettings();
  await page.getByRole("button", { name: /^Security/ }).click();
  const backup = page.getByText("Backup Wallet", { exact: true });
  await backup.click();

  const password = page.getByLabel("Wallet password", { exact: true });
  const decrypt = page.getByRole("button", { name: "Decrypt Recovery Phrase" });
  const hide = page.getByRole("button", { name: "Hide", exact: true });
  const secret = page.locator("p.font-mono.break-all");
  await expect.poll(() => secret.count()).toBe(0);
  await expect(decrypt).toBeDisabled();
  await password.fill(TEST_CREDENTIALS.password);
  await decrypt.click();
  await expect(hide).toBeVisible();

  expect(await secret.evaluate((node) => node.textContent?.trim().split(/\s+/).length)).toBe(12);

  await hide.click();
  await expect(password).toBeVisible();
  await expect(decrypt).toBeDisabled();
  await expect.poll(() => secret.count()).toBe(0);

  await password.fill(TEST_CREDENTIALS.invalidPassword);
  await decrypt.click();
  await expect(page.getByText("Incorrect password", { exact: true })).toBeVisible();
  await expect.poll(() => secret.count()).toBe(0);

  await password.fill(TEST_CREDENTIALS.password);
  await decrypt.click();
  await expect(hide).toBeVisible();
  await expect.poll(() => secret.isVisible()).toBe(true);

  await page.getByRole("button", { name: "Go back" }).click();
  await backup.click();
  await expect(decrypt).toBeDisabled();
  await expect.poll(() => secret.count()).toBe(0);
});
