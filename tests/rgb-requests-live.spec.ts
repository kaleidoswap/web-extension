import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import path from "node:path";
import {
  backupServerBlockArgs,
  createPrivateProfileDir,
  removePrivateProfileDir,
  openPopup,
} from "./fixtures/extension";
import { OnboardingPage } from "./helpers/page-objects/onboarding";
import {
  restoreMutinynetVssState,
  rgbWalletCall as call,
  uploadMutinynetVssState,
} from "./helpers/live-rgb-vss";
import type { RgbRequestsView } from "../src/lib/transfers/rgb-requests";

test.use({ trace: "off", screenshot: "off", video: "off" });
test("live unfunded RGB request survives clean-profile backup restore and cancels", async () => {
  test.skip(
    process.env.RGB_REQUESTS_LIVE !== "1",
    "public Mutinynet indexer opt-in; disposable unfunded wallets only",
  );
  test.setTimeout(360_000);
  const mnemonic = generateMnemonic(wordlist);
  const profiles: string[] = [];
  const contexts: BrowserContext[] = [];
  const useVss = process.env.E2E_ALLOW_BACKUP_SERVER === "1";
  const freshWallet = async () => {
    const profile = await createPrivateProfileDir();
    profiles.push(profile);
    const dist = path.resolve(process.env.RGB_TEST_DIST || "dist");
    const context = await chromium.launchPersistentContext(profile, {
      headless: false,
      locale: "en-US",
      args: [
        "--headless=new",
        `--disable-extensions-except=${dist}`,
        `--load-extension=${dist}`,
        "--no-sandbox",
        ...backupServerBlockArgs(),
      ],
    });
    contexts.push(context);
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const page = await openPopup(context, worker.url().split("/")[2]);
    await new OnboardingPage(page).completeImportOnboarding(mnemonic, "RgbRequestQA!2026");
    await call(page, "CONNECT_PROTOCOL", {
      protocol: "RGB_L1",
      config: {
        protocol: "RGB_L1",
        network: "mutinynet",
        indexerUrl: "https://esplora.mutinynet.kaleidoswap.com",
        vssEnabled: false,
        transportEndpoints: ["rpcs://proxy.kaleidoswap.com/0.4/json-rpc"],
      },
    });
    return { context, page };
  };
  try {
    const first = await freshWallet();
    const invoice = await call<{ invoice: string; recipientId: string }>(
      first.page,
      "CREATE_RGB_INVOICE_INTERNAL",
      { witness: true, durationSeconds: 3600, minConfirmations: 1 },
    );
    const before = await call<RgbRequestsView>(first.page, "RGB_LIST_RECEIVE_REQUESTS");
    expect(before.requests.find((r) => r.recipientId === invoice.recipientId)?.invoice).toBe(
      invoice.invoice,
    );
    const backup = useVss
      ? { source: "vss" as const, snapshot: await uploadMutinynetVssState(first.page) }
      : {
          source: "file" as const,
          bytes: await call<string>(first.page, "RGB_BACKUP", { password: "RgbStateQA!2026" }),
        };
    await first.context.close();
    contexts.splice(contexts.indexOf(first.context), 1);
    const restored = await freshWallet();
    expect(
      (await call<RgbRequestsView>(restored.page, "RGB_LIST_RECEIVE_REQUESTS")).requests,
    ).toHaveLength(0);
    if (backup.source === "vss") {
      await restoreMutinynetVssState(restored.page, backup.snapshot);
    } else {
      await call(restored.page, "RGB_RESTORE_BACKUP", {
        backupBase64: backup.bytes,
        password: "RgbStateQA!2026",
      });
    }
    const recovered = await call<RgbRequestsView>(restored.page, "RGB_LIST_RECEIVE_REQUESTS", {
      sync: true,
    });
    const request = recovered.requests.find((r) => r.recipientId === invoice.recipientId);
    expect(request?.status).toBe("waiting");
    const originalInvoiceRecovered = request?.invoice === invoice.invoice;
    if (backup.source === "vss") {
      expect(originalInvoiceRecovered).toBe(true);
    } else {
      // Older local backups may only contain the transfer. Never reconstruct
      // a different URI when the original is absent.
      expect(request?.invoice === null || originalInvoiceRecovered).toBe(true);
    }
    const cancelled = await call<RgbRequestsView>(restored.page, "RGB_UPDATE_RECEIVE_REQUEST", {
      scope: recovered.scope,
      recipientId: invoice.recipientId,
      operation: "cancel",
    });
    expect(cancelled.requests.find((r) => r.recipientId === invoice.recipientId)?.status).toBe(
      "cancelled",
    );
    const deleted = await call<RgbRequestsView>(restored.page, "RGB_UPDATE_RECEIVE_REQUEST", {
      scope: recovered.scope,
      recipientId: invoice.recipientId,
      operation: "delete",
    });
    expect(deleted.requests.some((r) => r.recipientId === invoice.recipientId)).toBe(false);
    console.log(
      JSON.stringify({
        backupRestored: true,
        backupSource: backup.source,
        ...(backup.source === "vss" ? { serverVersion: backup.snapshot.serverVersion } : {}),
        originalInvoiceRecovered,
        cancelled: true,
        deleted: true,
        funded: false,
      }),
    );
  } finally {
    for (const context of contexts) await context.close();
    for (const profile of profiles) await removePrivateProfileDir(profile);
  }
});
