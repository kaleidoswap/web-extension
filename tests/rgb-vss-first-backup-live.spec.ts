import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import path from "node:path";
import { createPrivateProfileDir, openPopup, removePrivateProfileDir } from "./fixtures/extension";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import { rgbWalletCall } from "./helpers/live-rgb-vss";
import { startLocalVss, type LocalVssEvent } from "./helpers/local-vss";
import type { WalletStatePayload } from "../src/lib/wallet/state";

const password = "DisposableRgbBackupTest!2026";
type Phase = "onboarding" | "account confirmation" | "dashboard" | "witness request";
test.use({ trace: "off", screenshot: "off", video: "off" });
test.describe.configure({ retries: 0 });

for (const flow of ["create", "import"] as const) {
  for (const setting of ["default", "disabled"] as const) {
    test(`first automatic VSS upload on a clean ${flow} profile (${setting})`, async () => {
      test.skip(
        process.env.RGB_VSS_FIRST_QA !== "1",
        "Opt-in Mutinynet test with a private local VSS server",
      );
      test.setTimeout(180_000);
      const profile = await createPrivateProfileDir();
      const dist = path.resolve(process.env.RGB_TEST_DIST || "dist");
      const vss = await startLocalVss();
      const started = Date.now();
      const elapsed = () => Date.now() - started;
      const marks: Array<{ phase: Phase; atMs: number }> = [{ phase: "onboarding", atMs: 0 }];
      const mark = (phase: Phase) => {
        marks.push({ phase, atMs: elapsed() });
      };
      const describeEvent = (event?: LocalVssEvent) => {
        if (!event) return;
        const atMs = event.at - started;
        const phase = [...marks].reverse().find((m) => m.atMs <= atMs)?.phase;
        return {
          phase,
          atMs,
          method: event.method,
          operation: event.operation,
          status: event.status,
        };
      };
      let context: BrowserContext | undefined;
      try {
        context = await chromium.launchPersistentContext(profile, {
          headless: false,
          locale: "en-US",
          args: [
            ...vss.args,
            "--headless=new",
            `--disable-extensions-except=${dist}`,
            `--load-extension=${dist}`,
          ],
        });
        await vss.verifyRouting(context);
        const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
        const page = await openPopup(context, new URL(worker.url()).host);
        const onboarding = new OnboardingPage(page);
        await onboarding.waitForReadyState();
        if (flow === "create") {
          await onboarding.clickCreateNewWallet();
          await onboarding.completePasswordSetup(password);
          await onboarding.completeBackupStep();
        } else {
          await onboarding.clickImportWallet();
          await onboarding.enterImportMnemonic(generateMnemonic(wordlist));
          await onboarding.setPassword(password);
          await page.getByRole("button", { name: "Continue", exact: true }).click();
        }
        await page.getByRole("button", { name: "Skip for now" }).click();
        const accounts = page.getByTestId("onboarding-accounts-continue");
        await accounts.waitFor();
        if (setting === "disabled") {
          const toggle = page.getByRole("switch", { name: /cloud backup/i });
          await expect(toggle).toHaveAttribute("aria-checked", "true");
          await expect(toggle).toHaveAccessibleDescription(/vss\.kaleidoswap\.com/);
          await toggle.click();
          await expect(toggle).toHaveAttribute("aria-checked", "false");
        }
        // Hold the final account selector longer than the worker's 4s debounce.
        await page.waitForTimeout(6_000);
        expect(vss.events).toHaveLength(0);
        mark("account confirmation");
        await accounts.click();
        await page.getByTestId("dashboard-action-deposit").waitFor({ timeout: 90_000 });
        mark("dashboard");
        const { network, enabled } = await page.evaluate(async () => {
          const { protocols } = await chrome.storage.local.get("protocols");
          return {
            network: protocols?.rgbL1?.network,
            enabled: protocols?.rgbL1?.vssEnabled !== false,
          };
        });
        expect(network).toBe("mutinynet");
        expect(enabled).toBe(setting === "default");

        // Leave the dashboard untouched. Do not query VSS status here, as the
        // query itself would produce a getObject and bias the first-read timing.
        await page.waitForTimeout(15_000);
        const uploaded = () =>
          vss.events.some(
            (r) => r.method === "POST" && r.operation === "putObjects" && r.status === 200,
          );
        if (setting === "disabled") {
          expect(vss.events).toHaveLength(0);
          await expect
            .poll(
              async () => {
                const state = await rgbWalletCall<WalletStatePayload>(page, "GET_WALLET_STATE");
                return state.protocols.rgbL1;
              },
              { timeout: 45_000 },
            )
            .toBe("connected");
          mark("witness request");
          const invoice = await rgbWalletCall<{ invoice: string }>(
            page,
            "CREATE_RGB_INVOICE_INTERNAL",
            {
              witness: true,
              durationSeconds: 3600,
              minConfirmations: 1,
            },
          );
          expect(Boolean(invoice?.invoice)).toBe(true);
          await page.waitForTimeout(8_000);
          expect(vss.events).toHaveLength(0);
          console.log(
            JSON.stringify({ flow, setting, network, marks, vssRequests: vss.events.length }),
          );
          return;
        }
        await expect.poll(uploaded, { timeout: 45_000 }).toBe(true);
        const events = [...vss.events].sort((a, b) => a.at - b.at);
        const firstRead = events.find((r) => r.method === "POST" && r.operation === "getObject");
        const firstWrite = events.find((r) => r.method === "POST" && r.operation === "putObjects");
        expect(firstRead).toBeDefined();
        expect(firstWrite?.status).toBe(200);
        const info = await rgbWalletCall<{ backupExists: boolean; serverVersion: number }>(
          page,
          "VSS_BACKUP_INFO",
        );
        expect(info.backupExists).toBe(true);
        expect(info.serverVersion).toBe(1);
        console.log(
          JSON.stringify({
            flow,
            network,
            marks,
            setting,
            firstRequest: describeEvent(events[0]),
            firstRead: describeEvent(firstRead),
            firstWrite: describeEvent(firstWrite),
            serverVersion: info.serverVersion,
          }),
        );
      } finally {
        try {
          await context?.close();
        } finally {
          await vss.close();
          await removePrivateProfileDir(profile);
        }
      }
    });
  }
}
