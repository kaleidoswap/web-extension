/**
 * An existing wallet must survive the extension being replaced underneath it.
 *
 * Every other spec in this directory starts from a fresh profile and onboards a
 * brand-new wallet, so nothing proved that a wallet with *existing* state comes
 * back after an update. That is the defining risk of a closed-beta release:
 * testers install the new build over the old one, with real funds, and a
 * regression here locks them out rather than merely breaking a feature.
 *
 * The test models an update the way Chrome sees one — the profile
 * (`chrome.storage.local`) stays put while the extension code is swapped. The
 * extension ID is stable across launches because `manifest.json` ships a `key`
 * for non-store builds, so storage genuinely carries over.
 *
 * Deterministic and fundless: no faucet, mnemonic, or external service, so it
 * can gate the same pipelines as smoke. By default both launches use the
 * current `dist/`, which proves restart persistence. Point
 * `UPGRADE_FROM_DIST` at a previously built version's `dist/` to exercise a
 * real cross-version upgrade:
 *
 *   UPGRADE_FROM_DIST=/path/to/v0.1.0/dist pnpm run test:integration-e2e -- upgrade-persistence
 */

import { existsSync } from "node:fs";

import {
  test,
  expect,
  openPopup,
  launchExtensionContextAt,
  createPrivateProfileDir,
  removePrivateProfileDir,
} from "../fixtures/extension";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { TEST_PASSWORD } from "./helpers/_helpers";

// Storage keys the wallet's identity lives under — mirrored from
// src/lib/runtime/storage-keys.ts. If either drifts this test fails loudly,
// which is the point: they are the bytes an upgrade must not disturb.
const MASTER_MNEMONIC_ENCRYPTED = "master_mnemonic_encrypted";
const FIRST_TIME_SETUP = "firstTimeSetup";

/** Read keys out of the extension's chrome.storage.local from a popup page. */
async function readStorage(page: import("@playwright/test").Page, keys: string[]) {
  return page.evaluate(
    (k) => new Promise<Record<string, unknown>>((resolve) => chrome.storage.local.get(k, resolve)),
    keys,
  );
}

test.describe("Upgrade / persistence — an existing wallet survives a build swap", () => {
  const oldDist = process.env.UPGRADE_FROM_DIST;

  test("onboards on one build, then unlocks with the same profile on the next", async () => {
    test.setTimeout(5 * 60_000);

    if (oldDist && !existsSync(oldDist)) {
      throw new Error(`UPGRADE_FROM_DIST is set but "${oldDist}" does not exist.`);
    }

    // One profile directory, reused across both launches — this is the whole
    // point of the test, so it is created here rather than by the fixture. It
    // goes in the ignored 0700 QA area, not the system tmpdir: the profile holds
    // real wallet state (the encrypted mnemonic) once onboarding completes.
    const userDataDir = await createPrivateProfileDir();
    let identityBefore: Record<string, unknown> = {};

    // A single outer try guarantees the profile is removed even if launch 1
    // throws — it holds a real encrypted mnemonic once onboarding completes, so
    // leaking it into the QA area on every failed run is not acceptable.
    try {
      // ---- launch 1: the "old" build — onboard a wallet ---------------------
      const first = await launchExtensionContextAt({ userDataDir, distPath: oldDist });
      try {
        const page = await openPopup(first.context, first.extensionId);
        const onboarding = new OnboardingPage(page);

        await onboarding.waitForReadyState();
        // Auto-retrying assertion rather than a one-shot isOnWelcomeScreen():
        // that boolean samples the DOM once, so it reports "not onboarding" for
        // a render that simply has not landed yet — and first-paint timing
        // varies with disk and machine load.
        await expect(
          page.locator('button:has-text("Create New Wallet")').first(),
          "a brand-new profile should start at onboarding",
        ).toBeVisible({ timeout: 60_000 });

        await onboarding.completeCreateOnboarding(TEST_PASSWORD);

        identityBefore = await readStorage(page, [MASTER_MNEMONIC_ENCRYPTED, FIRST_TIME_SETUP]);
        expect(
          identityBefore[MASTER_MNEMONIC_ENCRYPTED],
          "onboarding should have persisted an encrypted mnemonic",
        ).toBeTruthy();
      } finally {
        await first.context.close();
      }

      // ---- launch 2: the "new" build, same profile --------------------------
      const second = await launchExtensionContextAt({ userDataDir });
      try {
        const page = await openPopup(second.context, second.extensionId);

        // The wallet must come back locked, NOT as a fresh install. Landing on
        // onboarding here would mean the update orphaned the user's wallet —
        // the exact failure this guards.
        const passwordInput = page.locator('input[placeholder="Password"]');
        await expect(
          passwordInput.first(),
          "after the swap the wallet should ask to unlock, not re-onboard",
        ).toBeVisible({ timeout: 60_000 });

        expect(
          await page
            .locator('button:has-text("Create New Wallet")')
            .first()
            .isVisible()
            .catch(() => false),
          "an upgraded profile must not be treated as a fresh install",
        ).toBe(false);

        // The stored identity must be byte-identical: an upgrade may migrate
        // schema around it, but it must never re-key or drop the mnemonic.
        const identityAfter = await readStorage(page, [
          MASTER_MNEMONIC_ENCRYPTED,
          FIRST_TIME_SETUP,
        ]);
        expect(
          JSON.stringify(identityAfter[MASTER_MNEMONIC_ENCRYPTED]),
          "the encrypted mnemonic must survive the build swap unchanged",
        ).toBe(JSON.stringify(identityBefore[MASTER_MNEMONIC_ENCRYPTED]));

        // And the old password must still open it — proving the encryption key
        // derivation (salt, purpose bytes, Argon2id params) is unchanged.
        await passwordInput.first().fill(TEST_PASSWORD);
        await page.locator('button:has-text("Unlock Wallet")').first().click();

        // Anchored on the testid, not the label: the dashboard action reads
        // "Receive" now and read "Deposit" before, and a persistence test has no
        // stake in the wording.
        await expect(
          page.locator('[data-testid="dashboard-action-deposit"]').first(),
          "the pre-upgrade password should unlock through to a usable dashboard",
        ).toBeVisible({ timeout: 120_000 });
      } finally {
        await second.context.close();
      }
    } finally {
      await removePrivateProfileDir(userDataDir);
    }
  });
});
