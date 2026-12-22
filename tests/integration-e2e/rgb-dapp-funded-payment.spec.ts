import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { openPopup } from "../fixtures/extension";
import { clickPopupAction } from "../helpers/confirmation-popup";
import { rgbWalletCall as call } from "../helpers/live-rgb-vss";
import { LockScreenPage } from "../helpers/page-objects/lock-screen";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import type { RgbRequestsView } from "../../src/lib/transfers/rgb-requests";

const protocol = "RGB_L1";
const indexer = "https://esplora.mutinynet.kaleidoswap.com";
const endpoint = "rpcs://proxy.kaleidoswap.com/0.4/json-rpc";
const origin = "http://localhost:37653";
const password = "RgbDappTest!2026";
const amount = 1;
const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

test.use({ trace: "off", screenshot: "off", video: "off" });
test.describe.configure({ retries: 0, timeout: 20 * 60_000 });

test("a funded Mutinynet dApp payment settles at both RGB wallets", async () => {
  test.skip(process.env.RGB_DAPP_FUNDED !== "1", "opts in to spending one dedicated QA asset unit");
  if (!process.env.RGB_QA_STATE || !process.env.RGB_TEST_DIST)
    throw new Error("Select the dedicated funded-roundtrip checkpoint and extracted store ZIP");
  const original = path.resolve(process.env.RGB_QA_STATE);
  const out = original + "-dapp";
  await mkdir(out, { recursive: true, mode: 0o700 });
  const keys = JSON.parse(await readFile(path.join(original, "private.json"), "utf8"));
  const prior = JSON.parse(await readFile(path.join(original, "report.json"), "utf8"));
  expect(prior.network).toBe("mutinynet");
  expect(prior.assetId).toBe(keys.assetId);
  expect(prior.restored).toBe(true);
  expect(keys.sentBack).toBe(true);
  const assetId: string = prior.assetId;
  const attempt = path.join(out, "send-attempt.json");
  const invoicePath = path.join(out, "invoice.json");
  const hasAttempt = await exists(attempt);
  const dist = path.resolve(process.env.RGB_TEST_DIST);
  const contexts: BrowserContext[] = [];

  async function open(role: "receiver" | "issuer") {
    const context = await chromium.launchPersistentContext(path.join(out, role), {
      headless: false,
      locale: "en-US",
      args: [
        "--headless=new",
        `--disable-extensions-except=${dist}`,
        `--load-extension=${dist}`,
        "--no-proxy-server",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE esplora.mutinynet.kaleidoswap.com, EXCLUDE proxy.kaleidoswap.com",
      ],
    });
    contexts.push(context);
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const wallet = await openPopup(context, new URL(worker.url()).host);
    const initialized = await wallet.evaluate(async () =>
      Boolean((await chrome.storage.local.get("password_hash")).password_hash),
    );
    if (initialized) {
      await new LockScreenPage(wallet).unlock(password);
    } else {
      if (hasAttempt) throw new Error("Cannot reinitialize a wallet after a send attempt");
      const phrase = keys[role + "Mnemonic"];
      if (!phrase) throw new Error("Both dedicated test wallets need local recovery material");
      await new OnboardingPage(wallet).completeImportOnboarding(phrase, password);
      await call(wallet, "CONNECT_PROTOCOL", {
        protocol,
        config: {
          protocol,
          network: "mutinynet",
          indexerUrl: indexer,
          transportEndpoints: [endpoint],
          vssEnabled: false,
        },
      });
    }
    const config = await wallet.evaluate(async () => {
      const rgb = (await chrome.storage.local.get("protocols")).protocols?.rgbL1;
      return { network: rgb?.network, server: rgb?.indexerUrl, backup: rgb?.vssEnabled };
    });
    expect(config).toEqual({ network: "mutinynet", server: indexer, backup: false });
    const assets = await call<{ id: string }[]>(wallet, "LIST_ASSETS", { protocol });
    if (!assets.some((a) => a.id === assetId)) {
      if (hasAttempt) throw new Error("Cannot roll back wallet state after a send attempt");
      const backupName = role === "issuer" ? "issuer.backup" : "receiver-after-send.backup";
      await call(wallet, "RGB_RESTORE_BACKUP", {
        backupBase64: await readFile(path.join(original, backupName), "utf8"),
        password: "RGBRoundTripState!2026",
      });
    }
    return wallet;
  }
  const balance = async (page: Page) =>
    Number(
      (await call<{ spendable: number }>(page, "GET_ASSET_BALANCE", { protocol, assetId }))
        .spendable,
    );
  const sync = (page: Page) =>
    call<RgbRequestsView>(page, "RGB_LIST_RECEIVE_REQUESTS", { sync: true });
  try {
    const sender = await open("receiver");
    const receiver = await open("issuer");
    await Promise.all([sync(sender), sync(receiver)]);
    if (!hasAttempt) {
      expect(await balance(sender)).toBe(prior.receiverSpendable);
      expect(await balance(receiver)).toBe(prior.issuerSpendable);
      console.log(
        `Mutinynet preflight: sender ${prior.receiverSpendable}, recipient ${prior.issuerSpendable}`,
      );
    }
    if (process.env.RGB_DAPP_PREFLIGHT === "1") return;
    if (!(await exists(invoicePath))) {
      if (hasAttempt) throw new Error("Missing recipient invoice for an existing send attempt");
      const created = await call<{ invoice: string; recipientId?: string; recipient_id?: string }>(
        receiver,
        "CREATE_RGB_INVOICE_INTERNAL",
        {
          assetId,
          assignment: { type: "Fungible", value: amount },
          witness: false,
          durationSeconds: 86400,
          minConfirmations: 1,
        },
      );
      expect(created.invoice).toContain(assetId);
      const recipientId = created.recipientId || created.recipient_id;
      expect(recipientId).toBeTruthy();
      await writeFile(invoicePath, JSON.stringify({ invoice: created.invoice, recipientId }), {
        mode: 0o600,
        flag: "wx",
      });
    }
    const { invoice, recipientId } = JSON.parse(await readFile(invoicePath, "utf8")) as {
      invoice: string;
      recipientId: string;
    };
    if (!hasAttempt) {
      const context = sender.context();
      await sender.evaluate(
        (origin) =>
          chrome.storage.local.set({
            webappPermissions: {
              [origin]: { origin, approvedAt: Date.now(), methods: ["sendPayment"] },
            },
          }),
        origin,
      );
      await context.route(origin + "/", (r) =>
        r.fulfill({
          contentType: "text/html",
          body: "<!doctype html><title>Mutinynet checkout</title><button>Pay</button><output></output>",
        }),
      );
      const dapp = await context.newPage();
      await dapp.goto(origin);
      await dapp.waitForFunction(() => Boolean(window.rgb));
      await dapp.evaluate(async (invoice) => {
        const provider = window.rgb!;
        await provider.enable();
        const info = await provider.getInfo();
        if (
          !info.ready ||
          info.protocol !== "RGB_L1" ||
          !["mutinynet", "signet"].includes(info.network)
        )
          throw new Error("The connected provider is not the Mutinynet RGB wallet");
        document.querySelector("button")!.onclick = async () => {
          const output = document.querySelector("output")!;
          try {
            output.textContent = JSON.stringify(await provider.sendAsset({ invoice, feeRate: 1 }));
          } catch (err) {
            output.textContent = JSON.stringify({ error: String(err) });
          }
        };
      }, invoice);
      const next = context.waitForEvent("page");
      await dapp.getByRole("button", { name: "Pay" }).click();
      const popup = await next;
      await expect(popup.getByText("wants to send RGB assets from your wallet")).toBeVisible();
      await expect(popup.getByText(new URL(origin).host, { exact: true })).toBeVisible();
      await expect(popup.getByText("1", { exact: true })).toBeVisible();
      await expect(popup.getByText("1 sat/vB", { exact: true })).toBeVisible();
      await expect(
        popup.getByText(assetId.slice(0, 12) + "…" + assetId.slice(-10), { exact: true }),
      ).toBeVisible();
      await expect(
        popup.getByText(recipientId.slice(0, 12) + "…" + recipientId.slice(-10), { exact: true }),
      ).toBeVisible();
      const send = popup.getByRole("button", { name: "Send", exact: true });
      await expect(send).toBeEnabled();
      await writeFile(attempt, JSON.stringify({ assetId, amount, at: Date.now() }), {
        mode: 0o600,
        flag: "wx",
      });
      await clickPopupAction(send);
      await expect(dapp.locator("output")).not.toBeEmpty({ timeout: 120_000 });
      const result = JSON.parse(await dapp.locator("output").innerText());
      await writeFile(path.join(out, "provider-result.json"), JSON.stringify(result), {
        mode: 0o600,
      });
      expect(result.error).toBeUndefined();
      expect(result.txid).toMatch(/^[a-f0-9]{64}$/);
      console.log("Mutinynet: payment approved and the provider replied");
    }
    let txid: string | undefined;
    await expect
      .poll(
        async () => {
          await sync(sender);
          const history = await sync(receiver);
          const received = history.requests.find((r) => r.invoice === invoice);
          txid = received?.txid;
          return [
            received?.status,
            String(received?.receivedAmount),
            await balance(sender),
            await balance(receiver),
          ];
        },
        { timeout: 15 * 60_000, intervals: [8_000] },
      )
      .toEqual([
        "received",
        String(amount),
        prior.receiverSpendable - amount,
        prior.issuerSpendable + amount,
      ]);
    expect(txid).toMatch(/^[a-f0-9]{64}$/);
    const provider = JSON.parse(await readFile(path.join(out, "provider-result.json"), "utf8"));
    expect(provider.txid).toBe(txid);
    const chain = await sender.evaluate(
      async (url) => (await fetch(url)).json(),
      indexer + "/tx/" + txid + "/status",
    );
    expect(chain.confirmed).toBe(true);
    const delivered = {
      network: "mutinynet",
      assetId,
      amount,
      txid,
      block: chain.block_height,
      senderSpendable: await balance(sender),
      receiverSpendable: await balance(receiver),
    };
    await writeFile(path.join(out, "report.json"), JSON.stringify(delivered, null, 2), {
      mode: 0o600,
    });
    console.log(JSON.stringify(delivered));
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
  }
});
