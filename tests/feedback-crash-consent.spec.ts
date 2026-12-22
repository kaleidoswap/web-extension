import { chromium, expect, test } from "@playwright/test";
import path from "node:path";
import { createPrivateProfileDir, removePrivateProfileDir } from "./fixtures/extension";
import { openSettings } from "./helpers/settings-fixture";

type TestScope = typeof globalThis & { feedbackQaReports: string[] };

function captureReports() {
  const scope = globalThis as TestScope;
  scope.feedbackQaReports = [];
  const original = scope.fetch.bind(scope);
  scope.fetch = (url, init) => {
    if (String(url) !== "https://api.web3forms.com/submit") return original(url, init);
    const { message } = JSON.parse(String(init?.body));
    const marker = /\bconsent-qa-[\w-]+/.exec(message)?.[0];
    if (marker) scope.feedbackQaReports.push(marker);
    return Promise.resolve(Response.json({ success: true }));
  };
}

function emitError(value: string) {
  globalThis.dispatchEvent(
    new PromiseRejectionEvent("unhandledrejection", {
      promise: Promise.resolve(),
      reason: new Error(value),
    }),
  );
}

function reports() {
  return (globalThis as TestScope).feedbackQaReports;
}

test("automatic crash reports follow opt-in and opt-out in already-open contexts", async () => {
  const dist = process.env.FEEDBACK_QA_DIST;
  test.skip(!dist, "requires an extracted Store build with the feedback transport configured");
  const profile = await createPrivateProfileDir();
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      locale: "en-US",
      args: [
        "--headless=new",
        "--no-proxy-server",
        "--host-resolver-rules=MAP * ~NOTFOUND",
        `--disable-extensions-except=${path.resolve(dist!)}`,
        `--load-extension=${path.resolve(dist!)}`,
      ],
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const extensionId = new URL(worker.url()).host;
    const observer = await openSettings(context, extensionId);
    const settings = await openSettings(context, extensionId);
    await settings.getByRole("button", { name: /Send [Ff]eedback/ }).click();
    const toggle = settings.getByRole("switch", { name: /crash reporting/i });
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    await Promise.all([observer.evaluate(captureReports), worker.evaluate(captureReports)]);
    for (const state of ["initial", "enabled", "disabled"]) {
      if (state !== "initial") {
        await toggle.click();
        await expect(toggle).toBeChecked({ checked: state === "enabled" });
      }
      await Promise.all([
        observer.evaluate(emitError, `consent-qa-popup-${state}`),
        worker.evaluate(emitError, `consent-qa-worker-${state}`),
      ]);
      if (state === "enabled") {
        await expect.poll(() => observer.evaluate(reports)).toEqual(["consent-qa-popup-enabled"]);
        await expect.poll(() => worker.evaluate(reports)).toEqual(["consent-qa-worker-enabled"]);
      }
    }
    // Flush pending preference reads in both realms before checking the opt-out.
    const flush = () => chrome.storage.local.get("crashReportingPref").then(() => undefined);
    await Promise.all([observer.evaluate(flush), worker.evaluate(flush)]);
    expect(await observer.evaluate(reports)).toEqual(["consent-qa-popup-enabled"]);
    expect(await worker.evaluate(reports)).toEqual(["consent-qa-worker-enabled"]);
  } finally {
    await context?.close();
    await removePrivateProfileDir(profile);
  }
});
