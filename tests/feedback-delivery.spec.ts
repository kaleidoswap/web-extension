import { chromium, expect, test, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { createPrivateProfileDir, removePrivateProfileDir } from "./fixtures/extension";
import { openSettings } from "./helpers/settings-fixture";

const endpoint = "https://api.web3forms.com/submit";
const replyAddress = "qa-feedback@example.com";
const dummyAddress = `tb1${"q".repeat(30)}`;
const dummyHex = "a".repeat(64);
const dummyUrl =
  "https://qa-fixture-user:qa-fixture-pass@filter.example.test/probe?token=qa-fixture-query#qa-fixture-fragment";

async function seedLog(page: Page, marker: string) {
  await page.evaluate(async (message) => {
    await chrome.storage.session.set({
      "kaleidoswap:recentLogs": [
        { ts: Date.now(), context: "background", level: "info", scope: "FeedbackQA", message },
      ],
    });
  }, `${marker} ${dummyAddress} ${dummyHex} ${dummyUrl}`);
}

function verifyDiagnostics(text: string, marker: string, clientId: string | undefined) {
  expect(text).toContain("KaleidoSwap diagnostics export");
  expect(text).toMatch(/^Report:\s+\S+/m);
  expect(text).toMatch(/^Extension:\s+\S+/m);
  expect(text).toContain("User-Agent:");
  expect(text).toContain("Wallet:");
  expect(text).toContain("Protocols:");
  expect(text).toContain(
    `[FeedbackQA] ${marker} tb1…<REDACTED> <REDACTED-HEX> https://filter.example.test/probe`,
  );
  expect(text).not.toContain(dummyAddress);
  expect(text).not.toContain(dummyHex);
  expect(text).not.toContain("qa-fixture-");
  const actualClient = /^Client:\s+(\S+)$/m.exec(text)?.[1];
  expect(actualClient).toBe(clientId);
}

test.use({ trace: "off", screenshot: "off", video: "off" });
test("Store feedback respects automatic diagnostics and the attachment choice", async () => {
  const dist = process.env.FEEDBACK_QA_DIST;
  test.skip(!dist, "requires an extracted Store candidate with the feedback transport configured");
  test.setTimeout(240_000);
  const live = process.env.FEEDBACK_QA_LIVE === "1";
  const batch = process.env.FEEDBACK_QA_BATCH ?? randomBytes(4).toString("hex");
  expect(batch).toMatch(/^[A-Za-z0-9-]{3,32}$/);
  const requested = process.env.FEEDBACK_QA_CASE;
  const cases = ["D0L0", "D1L0", "D1L1", "D0L1"].filter((id) => !requested || id === requested);
  expect(cases.length, "FEEDBACK_QA_CASE must be D0L0, D1L0, D1L1, or D0L1").toBeGreaterThan(0);
  // Retrying after an uncertain response can deliver a second real email.
  if (live) expect(test.info().retry).toBe(0);
  const profile = await createPrivateProfileDir();
  const extension = path.resolve(dist!);
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      locale: "en-US",
      args: [
        "--headless=new",
        "--no-proxy-server",
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        live
          ? "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE api.web3forms.com"
          : "--host-resolver-rules=MAP * ~NOTFOUND",
      ],
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const page = await openSettings(context, new URL(worker.url()).hostname);
    // Even unrelated errors in the service worker cannot mail the support inbox.
    await page.evaluate(async () => {
      const tab = await chrome.tabs.getCurrent();
      if (tab?.id === undefined) throw new Error("Feedback test requires an extension tab");
      await chrome.declarativeNetRequest.updateSessionRules({
        addRules: [
          {
            id: 1810005,
            priority: 1,
            action: { type: chrome.declarativeNetRequest.RuleActionType.BLOCK },
            condition: { requestDomains: ["api.web3forms.com"], excludedTabIds: [tab.id] },
          },
        ],
      });
    });
    const submitted: string[] = [];
    let permitted:
      | { name: string; message: string; marker: string; attach: boolean; clientId?: string }
      | undefined;
    let validationError: unknown;
    await page.route(endpoint, async (route) => {
      const current = permitted;
      permitted = undefined;
      try {
        if (!current) throw new Error("Unexpected feedback submission");
        expect(route.request().method()).toBe("POST");
        expect(route.request().headers()["content-type"]).toMatch(/^application\/json\b/);
        const payload = route.request().postDataJSON();
        expect(Object.keys(payload).sort()).toEqual([
          "access_key",
          "botcheck",
          "email",
          "from_name",
          "message",
          "name",
          "subject",
        ]);
        expect(Boolean(payload.access_key)).toBe(true);
        expect(payload.email).toBe(replyAddress);
        expect(payload.from_name).toBe("KaleidoSwap Extension");
        expect(payload.botcheck).toBe("");
        expect(payload.name).toBe(current.name);
        expect(payload.subject).toBe(`KaleidoSwap feedback from ${current.name}`);
        if (current.attach) {
          expect(payload.message).toMatch(/^.*\n\n--- diagnostics \(already redacted\) ---\n/);
          expect(payload.message.split("\n")[0]).toBe(current.message);
          verifyDiagnostics(payload.message, current.marker, current.clientId);
        } else {
          expect(payload.message).toBe(current.message);
        }
        submitted.push(current.name);
        console.log(
          JSON.stringify({
            name: current.name,
            bodySha256: createHash("sha256").update(payload.message).digest("hex"),
          }),
        );
        if (live) await route.continue();
        else await route.fulfill({ json: { success: true } });
      } catch (error) {
        validationError = error;
        await route.abort();
      }
    });

    // Cover both the clean default and opting out again after an identifier existed.
    let priorReporting = false;
    for (const id of cases) {
      const diagnostics = id.startsWith("D1");
      const attach = id.endsWith("L1");
      const name = `KSQA-050-${batch}-${id}`;
      const message = `Store 0.5.0 feedback QA ${name}. Synthetic delivery check. No response requested.`;
      const marker = `QA-LOG-${batch}`;
      await seedLog(page, marker);
      await page.getByRole("button", { name: /^Send Feedback/i }).click();
      const reporting = page.getByRole("switch", { name: "Toggle crash reporting" });
      await expect(reporting).toBeVisible();
      await expect(reporting).toHaveAttribute("aria-checked", String(priorReporting));
      if (requested === "D0L1") {
        // Reproduce the same opt-out history even when this case runs alone.
        await reporting.click();
        await expect(reporting).toHaveAttribute("aria-checked", "true");
        priorReporting = true;
      }
      if (priorReporting !== diagnostics) await reporting.click();
      priorReporting = diagnostics;
      await expect(reporting).toHaveAttribute("aria-checked", String(diagnostics));
      const clientId = await page.evaluate(async () => {
        const { crashReportingPref } = await chrome.storage.local.get("crashReportingPref");
        return crashReportingPref?.enabled ? String(crashReportingPref.clientId) : undefined;
      });
      expect(Boolean(clientId)).toBe(diagnostics);
      const attachment = page.getByRole("checkbox", { name: /Append diagnostics/ });
      await expect(attachment).not.toBeChecked();
      if (attach) {
        await attachment.check();
        await page.getByRole("button", { name: /Preview diagnostics/ }).click();
        const preview = page.locator("pre");
        await expect(preview).toContainText(marker);
        verifyDiagnostics(await preview.innerText(), marker, clientId);
      }
      await page.getByLabel("Name (optional)").fill(name);
      await page.getByLabel("Email", { exact: true }).fill(replyAddress);
      await page.getByLabel("What happened?").fill(message);
      permitted = { name, message, attach, marker, clientId };
      const responsePromise = page.waitForResponse((r) => r.url() === endpoint, {
        timeout: 30_000,
      });
      await page.getByRole("button", { name: /Send feedback$/i }).click();
      const response = await responsePromise.catch((error) => {
        throw validationError ?? error;
      });
      const result = await response.json().catch(() => null);
      const accepted = response.ok() && result?.success === true;
      if (live) console.log(JSON.stringify({ name, status: response.status(), accepted }));
      expect.soft(accepted, `${name}: provider returned HTTP ${response.status()}`).toBe(true);
      if (accepted) {
        await expect(page.getByText("Feedback sent", { exact: true })).toBeVisible();
        await expect(page.getByLabel("What happened?")).toHaveValue("");
      } else {
        await expect(page.getByText("Couldn't send feedback", { exact: true })).toBeVisible();
        await expect(page.getByLabel("What happened?")).toHaveValue(message);
      }
      await page.getByRole("banner").getByRole("button", { name: /back/i }).click();
    }
    expect(submitted).toEqual(cases.map((id) => `KSQA-050-${batch}-${id}`));
    if (validationError) throw validationError;
  } finally {
    await context?.close();
    await removePrivateProfileDir(profile);
  }
});
