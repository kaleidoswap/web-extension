import type { BrowserContext, Page } from "@playwright/test";
import { hexToBytes } from "@noble/hashes/utils.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer, type Server } from "node:https";
import { connect as connectTcp } from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import {
  decrypt as nip44Decrypt,
  encrypt as nip44Encrypt,
  getConversationKey,
} from "nostr-tools/nip44";
import {
  finalizeEvent,
  getEventHash,
  getPublicKey,
  verifyEvent,
  type Event,
} from "nostr-tools/pure";

import { test, expect, openPopup } from "../fixtures/extension";
import { clickPopupAction, CONFIRMATION_POPUP_PATH } from "../helpers/confirmation-popup";
import { DashboardPage } from "../helpers/page-objects/dashboard";
import { LockScreenPage } from "../helpers/page-objects/lock-screen";
import { OnboardingPage } from "../helpers/page-objects/onboarding";
import { TEST_CREDENTIALS } from "../helpers/test-data";

// The document is fulfilled entirely by Playwright; no request reaches the
// real host. This origin is already production-permitted, avoiding Chrome's
// unautomatable native permission dialog while retaining the full extension
// connect confirmation and sender-origin checks.
const DAPP_ORIGIN = "https://kaleidoswap.me";
const NWC_TLS_ROOT = path.resolve(process.cwd(), ".qa-state/nwc-relay");
const UNSIGNED_EVENT = {
  kind: 31991,
  content: "KaleidoSwap NIP-07 integration test",
  tags: [
    ["d", "kaleidoswap-e2e"],
    ["client", "kaleidoswap"],
  ],
  created_at: 1_700_000_000,
} as const;

type DappResult = { ok: true; value: unknown } | { ok: false; error: string; code?: string };
type NwcPairing = {
  servicePubkey: string;
  clientPubkey: string;
  clientSecret: Uint8Array;
  conversationKey: Uint8Array;
};
type NwcResponse = {
  result_type: string;
  result: Record<string, unknown> | null;
  error: { code: string; message: string } | null;
};

test.use({
  trace: "off",
  screenshot: "off",
  video: "off",
});

async function onboardWallet(context: BrowserContext, extensionId: string): Promise<Page> {
  const popup = await openPopup(context, extensionId);
  const onboarding = new OnboardingPage(popup);
  await onboarding.completeOnboarding(TEST_CREDENTIALS.password);

  const lockScreen = new LockScreenPage(popup);
  if (await lockScreen.isLocked()) {
    await lockScreen.unlock(TEST_CREDENTIALS.password);
  }
  await new DashboardPage(popup).waitForDashboard(30_000);
  return popup;
}

async function openDeterministicNostrDapp(context: BrowserContext): Promise<Page> {
  await context.route(`${DAPP_ORIGIN}/**`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      body: `<!doctype html>
        <html>
          <head><title>KaleidoSwap NIP-07 test dApp</title></head>
          <body>
            <button id="get-public-key" type="button">Get public key</button>
            <button id="sign-event" type="button">Sign event</button>
            <pre id="result" data-state="idle"></pre>
            <script>
              const unsignedEvent = ${JSON.stringify(UNSIGNED_EVENT)};
              const result = document.querySelector("#result");

              async function run(operation) {
                result.dataset.state = "pending";
                result.textContent = "";
                try {
                  const value = await operation();
                  result.textContent = JSON.stringify({ ok: true, value });
                } catch (error) {
                  result.textContent = JSON.stringify({
                    ok: false,
                    error: error instanceof Error ? error.message : String(error),
                    code: error && typeof error === "object" && "code" in error
                      ? String(error.code)
                      : undefined,
                  });
                } finally {
                  result.dataset.state = "settled";
                }
              }

              document.querySelector("#get-public-key").addEventListener("click", () => {
                void run(() => window.nostr.getPublicKey());
              });
              document.querySelector("#sign-event").addEventListener("click", () => {
                void run(() => window.nostr.signEvent(unsignedEvent));
              });
            </script>
          </body>
        </html>`,
    });
  });

  const page = await context.newPage();
  await page.goto(`${DAPP_ORIGIN}/nip07.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => typeof window.nostr?.signEvent === "function", null, {
    timeout: 15_000,
  });
  return page;
}

async function triggerConfirmation(
  context: BrowserContext,
  dappPage: Page,
  button: "#get-public-key" | "#sign-event",
): Promise<Page> {
  const popupPromise = context.waitForEvent("page", {
    predicate: (page) => page.url().includes(CONFIRMATION_POPUP_PATH),
    timeout: 20_000,
  });
  await dappPage.locator(button).click();
  let popup: Page;
  try {
    popup = await popupPromise;
  } catch (error) {
    const result = await dappPage
      .locator("#result")
      .textContent()
      .catch(() => "");
    const openPages = context.pages().map((page) => page.url());
    throw new Error(
      `Confirmation popup did not open (dApp result: ${result || "<pending>"}; pages: ${openPages.join(", ")})`,
      { cause: error },
    );
  }
  await popup.waitForLoadState("domcontentloaded");
  return popup;
}

async function readDappResult(page: Page): Promise<DappResult> {
  const result = page.locator("#result");
  await expect(result).toHaveAttribute("data-state", "settled", { timeout: 20_000 });
  return JSON.parse((await result.textContent()) || "{}") as DappResult;
}

async function clickAndRequirePopupClosed(
  popup: Page,
  action: "Allow" | "Connect" | "Sign" | "Pay" | "Deny",
) {
  await clickPopupAction(popup.getByRole("button", { name: action, exact: true }));
  try {
    await expect.poll(() => popup.isClosed(), { timeout: 10_000 }).toBe(true);
  } catch (error) {
    const visibleText = await popup
      .locator("body")
      .innerText()
      .catch(() => "<unavailable>");
    throw new Error(`Confirmation '${action}' did not close the popup: ${visibleText}`, {
      cause: error,
    });
  }
}

async function restartExtensionServiceWorker(
  context: BrowserContext,
  extensionId: string,
  wakePage: Page,
) {
  const backgroundUrl = `chrome-extension://${extensionId}/background-protocol.js`;
  const worker = context.serviceWorkers().find((candidate) => candidate.url() === backgroundUrl);
  if (!worker) {
    throw new Error(`No live MV3 service worker found at ${backgroundUrl}`);
  }

  const cdp = await context.newCDPSession(wakePage);
  try {
    const versions = new Map<
      string,
      {
        versionId: string;
        scriptURL: string;
        runningStatus: string;
        targetId?: string;
      }
    >();
    const stoppedVersions = new Set<string>();
    cdp.on("ServiceWorker.workerVersionUpdated", ({ versions: updatedVersions }) => {
      for (const version of updatedVersions) {
        versions.set(version.versionId, version);
        if (version.runningStatus === "stopped") stoppedVersions.add(version.versionId);
      }
    });
    await cdp.send("ServiceWorker.enable");
    await expect
      .poll(
        () =>
          [...versions.values()].find((candidate) => candidate.scriptURL === backgroundUrl)
            ?.runningStatus,
        { timeout: 10_000 },
      )
      .toBe("running");

    const version = [...versions.values()].find(
      (candidate) => candidate.scriptURL === backgroundUrl,
    );
    if (!version) {
      throw new Error(`CDP did not expose the running MV3 worker at ${backgroundUrl}`);
    }

    // Popup traffic can wake the worker again before the next polling tick.
    // Record the stop event so an immediate restart cannot erase its evidence.
    stoppedVersions.delete(version.versionId);
    await cdp.send("ServiceWorker.stopWorker", { versionId: version.versionId });
    await expect.poll(() => stoppedVersions.has(version.versionId), { timeout: 10_000 }).toBe(true);
    await cdp.send("ServiceWorker.startWorker", {
      scopeURL: `chrome-extension://${extensionId}/`,
    });
    await expect
      .poll(() => versions.get(version.versionId)?.runningStatus, { timeout: 30_000 })
      .toBe("running");

    // Re-render the real popup against the restarted worker. No storage is
    // seeded and no background function is invoked directly.
    await wakePage.reload({ waitUntil: "domcontentloaded" });
  } finally {
    await cdp.send("ServiceWorker.disable").catch(() => {});
    await cdp.detach().catch(() => {});
  }
}

class DeterministicNwcRelay {
  private server?: Server;
  private proxyServer?: HttpServer;
  private certificateDir?: string;
  private readonly sockets = new Set<Duplex>();
  private readonly proxySockets = new Set<Duplex>();
  private readonly subscriptions = new Map<Duplex, Set<string>>();
  private readonly incoming = new Map<Duplex, Buffer>();
  private readonly publishedEvents: Event[] = [];
  private tcpConnections = 0;
  private tlsErrors = 0;

  get connectionCount() {
    return this.sockets.size;
  }

  get transportDiagnostics() {
    return { tcpConnections: this.tcpConnections, tlsErrors: this.tlsErrors };
  }

  async start(): Promise<string> {
    await mkdir(NWC_TLS_ROOT, { recursive: true, mode: 0o700 });
    this.certificateDir = await mkdtemp(path.join(NWC_TLS_ROOT, "cert-"));
    const keyPath = path.join(this.certificateDir, "key.pem");
    const certificatePath = path.join(this.certificateDir, "certificate.pem");

    try {
      await new Promise<void>((resolve, reject) => {
        execFile(
          "openssl",
          [
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            keyPath,
            "-out",
            certificatePath,
            "-days",
            "1",
            "-subj",
            "/CN=kaleidoswap.me",
            "-addext",
            "subjectAltName=DNS:kaleidoswap.me",
          ],
          (error) => (error ? reject(error) : resolve()),
        );
      });
      const [key, certificate] = await Promise.all([readFile(keyPath), readFile(certificatePath)]);
      this.server = createServer({ key, cert: certificate }, (_request, response) => {
        response.writeHead(404);
        response.end();
      });
      this.server.on("connection", () => {
        this.tcpConnections += 1;
      });
      this.server.on("tlsClientError", () => {
        this.tlsErrors += 1;
      });
      this.server.on("upgrade", (request, socket, head) => {
        const webSocketKey = request.headers["sec-websocket-key"];
        if (request.url !== "/nwc" || typeof webSocketKey !== "string") {
          socket.destroy();
          return;
        }

        const accept = createHash("sha1")
          .update(`${webSocketKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
          .digest("base64");
        socket.write(
          [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
            "",
            "",
          ].join("\r\n"),
        );

        this.sockets.add(socket);
        this.subscriptions.set(socket, new Set());
        this.incoming.set(socket, Buffer.alloc(0));
        socket.on("data", (data) => this.readFrames(socket, data));
        socket.on("close", () => this.removeSocket(socket));
        socket.on("error", () => this.removeSocket(socket));
        if (head.length > 0) this.readFrames(socket, head);
      });

      await new Promise<void>((resolve, reject) => {
        const server = this.server!;
        server.once("error", reject);
        server.listen(3_001, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });

      this.proxyServer = createHttpServer((_request, response) => {
        response.writeHead(502);
        response.end();
      });
      this.proxyServer.on("connect", (request, clientSocket, head) => {
        if (request.url !== "kaleidoswap.me:443") {
          clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
          return;
        }

        const upstream = connectTcp(3_001, "127.0.0.1");
        this.proxySockets.add(clientSocket);
        this.proxySockets.add(upstream);
        const cleanup = () => {
          this.proxySockets.delete(clientSocket);
          this.proxySockets.delete(upstream);
        };
        clientSocket.on("close", cleanup);
        upstream.on("close", cleanup);
        clientSocket.on("error", () => upstream.destroy());
        upstream.on("error", () => clientSocket.destroy());
        upstream.on("connect", () => {
          clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) upstream.write(head);
          clientSocket.pipe(upstream);
          upstream.pipe(clientSocket);
        });
      });
      await new Promise<void>((resolve, reject) => {
        const server = this.proxyServer!;
        server.once("error", reject);
        server.listen(3_002, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
    } catch (error) {
      await this.close();
      throw error;
    }

    const address = this.server.address();
    if (!address || typeof address === "string") {
      throw new Error("The deterministic NWC relay did not bind a local TCP port");
    }
    return "wss://kaleidoswap.me/nwc";
  }

  async close() {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.subscriptions.clear();
    this.incoming.clear();
    for (const socket of this.proxySockets) socket.destroy();
    this.proxySockets.clear();
    const proxyServer = this.proxyServer;
    this.proxyServer = undefined;
    if (proxyServer?.listening) {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    }
    const server = this.server;
    this.server = undefined;
    if (server?.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const certificateDir = this.certificateDir;
    this.certificateDir = undefined;
    if (certificateDir) {
      const resolvedCertificateDir = path.resolve(certificateDir);
      if (!resolvedCertificateDir.startsWith(`${NWC_TLS_ROOT}${path.sep}`)) {
        throw new Error(`Refusing to remove NWC TLS state outside ${NWC_TLS_ROOT}`);
      }
      await rm(resolvedCertificateDir, { recursive: true, force: true });
    }
  }

  private removeSocket(socket: Duplex) {
    this.sockets.delete(socket);
    this.subscriptions.delete(socket);
    this.incoming.delete(socket);
  }

  private readFrames(socket: Duplex, chunk: Buffer) {
    let buffer = Buffer.concat([this.incoming.get(socket) ?? Buffer.alloc(0), chunk]);

    while (buffer.length >= 2) {
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let payloadLength = buffer[1] & 0x7f;
      let offset = 2;

      if (payloadLength === 126) {
        if (buffer.length < 4) break;
        payloadLength = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLength === 127) {
        if (buffer.length < 10) break;
        const largeLength = buffer.readBigUInt64BE(2);
        if (largeLength > BigInt(Number.MAX_SAFE_INTEGER)) {
          socket.destroy();
          return;
        }
        payloadLength = Number(largeLength);
        offset = 10;
      }

      const maskLength = masked ? 4 : 0;
      if (buffer.length < offset + maskLength + payloadLength) break;
      const mask = masked ? buffer.subarray(offset, offset + 4) : undefined;
      offset += maskLength;
      const payload = Buffer.from(buffer.subarray(offset, offset + payloadLength));
      buffer = buffer.subarray(offset + payloadLength);

      if (mask) {
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= mask[index % 4];
        }
      }

      if (opcode === 0x1) this.handleMessage(socket, payload.toString("utf8"));
      if (opcode === 0x8) socket.end();
      if (opcode === 0x9) this.sendFrame(socket, payload, 0x0a);
    }

    this.incoming.set(socket, buffer);
  }

  private handleMessage(socket: Duplex, text: string) {
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return;
    }
    if (!Array.isArray(payload)) return;

    if (payload[0] === "REQ" && typeof payload[1] === "string") {
      this.subscriptions.get(socket)?.add(payload[1]);
      this.sendJson(socket, ["EOSE", payload[1]]);
      return;
    }

    if (payload[0] === "CLOSE" && typeof payload[1] === "string") {
      this.subscriptions.get(socket)?.delete(payload[1]);
      return;
    }

    if (payload[0] !== "EVENT" || !payload[1] || typeof payload[1] !== "object") {
      return;
    }

    const event = payload[1] as Event;
    let signatureValid: boolean;
    try {
      signatureValid = verifyEvent(event);
    } catch {
      signatureValid = false;
    }

    if (!signatureValid) {
      this.sendJson(socket, ["OK", event.id || "", false, "invalid event"]);
      return;
    }

    this.publishedEvents.push(event);
    this.sendJson(socket, ["OK", event.id, true, ""]);
  }

  private sendJson(socket: Duplex, payload: unknown[]) {
    this.sendFrame(socket, Buffer.from(JSON.stringify(payload)), 0x1);
  }

  private sendFrame(socket: Duplex, payload: Buffer, opcode: number) {
    let header: Buffer;
    if (payload.length < 126) {
      header = Buffer.from([0x80 | opcode, payload.length]);
    } else if (payload.length <= 0xffff) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    socket.write(Buffer.concat([header, payload]));
  }

  async waitForEvent(predicate: (event: Event) => boolean, timeout = 30_000): Promise<Event> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const event = this.publishedEvents.find(predicate);
      if (event) return event;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("Timed out waiting for the deterministic NWC relay event");
  }

  /**
   * Wait until the wallet service has an active subscription on this relay.
   *
   * The extension subscribes asynchronously after unlock, so publishing
   * immediately raced it: `publishToWallet` throws when no subscription exists
   * *at that instant*, and under CI load the SW had not subscribed yet. That
   * made this suite fail intermittently on unrelated MRs, and Playwright's own
   * retries did not help because each attempt re-raced from scratch.
   *
   * `publishToWallet` deliberately keeps throwing — one test asserts that a
   * revoked client can no longer be reached — so the wait is explicit at the
   * call sites that expect delivery to succeed.
   */
  async waitForWalletSubscription(timeout = 30_000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      for (const socket of this.sockets) {
        if ((this.subscriptions.get(socket)?.size ?? 0) > 0) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(
      "Timed out waiting for the wallet service to subscribe to the deterministic NWC relay",
    );
  }

  publishToWallet(event: Event) {
    let deliveries = 0;
    for (const socket of this.sockets) {
      for (const subscriptionId of this.subscriptions.get(socket) ?? []) {
        this.sendJson(socket, ["EVENT", subscriptionId, event]);
        deliveries += 1;
      }
    }
    if (deliveries === 0) {
      throw new Error("The deterministic NWC relay has no wallet subscription");
    }
  }
}

function parseNwcPairingUri(uri: string): NwcPairing {
  const parsed = new URL(uri);
  const servicePubkey = parsed.hostname;
  const clientSecretHex = parsed.searchParams.get("secret") || "";
  if (
    parsed.protocol !== "nostr+walletconnect:" ||
    !/^[0-9a-f]{64}$/.test(servicePubkey) ||
    !/^[0-9a-f]{64}$/.test(clientSecretHex)
  ) {
    throw new Error("The extension returned an invalid NWC pairing URI");
  }

  const clientSecret = hexToBytes(clientSecretHex);
  return {
    servicePubkey,
    clientPubkey: getPublicKey(clientSecret),
    clientSecret,
    conversationKey: getConversationKey(clientSecret, servicePubkey),
  };
}

function createNwcRequest(
  pairing: NwcPairing,
  method: string,
  params: Record<string, unknown>,
  nonceSeed: number,
): Event {
  const nonce = new Uint8Array(32);
  nonce.fill(nonceSeed);
  const content = nip44Encrypt(JSON.stringify({ method, params }), pairing.conversationKey, nonce);

  return finalizeEvent(
    {
      kind: 23194,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ["p", pairing.servicePubkey],
        ["encryption", "nip44_v2"],
        ["v", "1.0"],
      ],
      content,
    },
    pairing.clientSecret,
  );
}

function decodeNwcResponse(pairing: NwcPairing, request: Event, response: Event): NwcResponse {
  expect(verifyEvent(response)).toBe(true);
  expect(response.kind).toBe(23195);
  expect(response.pubkey).toBe(pairing.servicePubkey);
  expect(response.tags).toContainEqual(["p", pairing.clientPubkey]);
  expect(response.tags).toContainEqual(["e", request.id]);
  expect(response.tags).toContainEqual(["encryption", "nip44_v2"]);
  return JSON.parse(nip44Decrypt(response.content, pairing.conversationKey)) as NwcResponse;
}

test.describe("dApp connections — real NIP-07", () => {
  test("approves, signs and verifies, rejects, then revokes the connected site", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(120_000);

    const walletPopup = await onboardWallet(context, extensionId);
    const dappPage = await openDeterministicNostrDapp(context);

    const connectPopup = await triggerConfirmation(context, dappPage, "#get-public-key");
    await expect(
      connectPopup.getByText("wants to connect to your KaleidoSwap wallet"),
    ).toBeVisible();
    await connectPopup.getByText("Ask every time", { exact: true }).click();
    const allowConnect = connectPopup.getByRole("button", { name: "Connect" });
    await expect(allowConnect).toBeEnabled({ timeout: 5_000 });
    await clickAndRequirePopupClosed(connectPopup, "Connect");

    const publicKeyResult = await readDappResult(dappPage);
    expect(publicKeyResult.ok).toBe(true);
    if (!publicKeyResult.ok) throw new Error(publicKeyResult.error);
    expect(publicKeyResult.value).toMatch(/^[0-9a-f]{64}$/);
    const publicKey = String(publicKeyResult.value);

    await restartExtensionServiceWorker(context, extensionId, walletPopup);
    await new DashboardPage(walletPopup).waitForDashboard(30_000);

    const signingPopup = await triggerConfirmation(context, dappPage, "#sign-event");
    await expect(
      signingPopup.getByText("wants to sign a Nostr event with your identity"),
    ).toBeVisible();
    await expect(signingPopup.getByText("Sign kind 31991", { exact: true })).toBeVisible();
    const approveSigning = signingPopup.getByRole("button", { name: "Sign" });
    await expect(approveSigning).toBeEnabled({ timeout: 5_000 });
    await clickAndRequirePopupClosed(signingPopup, "Sign");

    const signedResult = await readDappResult(dappPage);
    expect(signedResult.ok).toBe(true);
    if (!signedResult.ok) throw new Error(signedResult.error);
    const signedEvent = signedResult.value as Event;

    expect(signedEvent).toMatchObject({
      ...UNSIGNED_EVENT,
      pubkey: publicKey,
    });
    expect(signedEvent.id).toMatch(/^[0-9a-f]{64}$/);
    expect(signedEvent.sig).toMatch(/^[0-9a-f]{128}$/);
    expect(getEventHash(signedEvent)).toBe(signedEvent.id);
    expect(verifyEvent(signedEvent)).toBe(true);

    const rejectedSigningPopup = await triggerConfirmation(context, dappPage, "#sign-event");
    await expect(
      rejectedSigningPopup.getByText("wants to sign a Nostr event with your identity"),
    ).toBeVisible();
    await clickAndRequirePopupClosed(rejectedSigningPopup, "Deny");

    const rejectedSigning = await readDappResult(dappPage);
    expect(rejectedSigning).toMatchObject({
      ok: false,
      code: "USER_REJECTED",
    });
    if (rejectedSigning.ok) throw new Error("Signing unexpectedly succeeded");
    expect(rejectedSigning.error).toContain("cancelled by user");

    const dashboard = new DashboardPage(walletPopup);
    await dashboard.openSettings();
    await walletPopup.getByText("Connected Apps", { exact: true }).click();
    await expect(walletPopup.getByText("Connected apps (1)", { exact: true })).toBeVisible();
    await walletPopup.getByText("kaleidoswap.me", { exact: true }).first().click();
    await walletPopup.getByRole("button", { name: "Revoke", exact: true }).click();
    await walletPopup
      .getByRole("dialog")
      .getByRole("button", { name: "Continue", exact: true })
      .click();
    await expect(walletPopup.getByText("No apps connected yet", { exact: true })).toBeVisible();

    const reconnectPopup = await triggerConfirmation(context, dappPage, "#get-public-key");
    await expect(
      reconnectPopup.getByText("wants to connect to your KaleidoSwap wallet"),
    ).toBeVisible();
    await clickAndRequirePopupClosed(reconnectPopup, "Deny");

    const rejectedReconnect = await readDappResult(dappPage);
    expect(rejectedReconnect).toMatchObject({
      ok: false,
      code: "USER_REJECTED",
    });
    if (rejectedReconnect.ok) throw new Error("Reconnect unexpectedly succeeded");
    expect(rejectedReconnect.error).toContain("cancelled by user");

    // A client retrying after the deny — on the same page or after a
    // reload, even from a click — is rejected without a fresh prompt. Past
    // the page's own short hold-off the background answers with its back-off.
    const openedPopups: string[] = [];
    const recordPopup = (page: Page) => {
      if (page.url().includes(CONFIRMATION_POPUP_PATH)) openedPopups.push(page.url());
    };
    context.on("page", recordPopup);
    await dappPage.waitForTimeout(2_500);
    for (const reload of [false, true]) {
      if (reload) await dappPage.reload();
      await dappPage.locator("#get-public-key").click();
      expect(await readDappResult(dappPage)).toMatchObject({ ok: false, code: "CONNECT_BACKOFF" });
    }
    await dappPage.waitForTimeout(1_000);
    context.off("page", recordPopup);
    expect(openedPopups).toEqual([]);
  });
});

test.describe("dApp connections — real Nostr Wallet Connect", () => {
  test.use({ extensionAllowLocalNwcRelay: true });

  const activeRelays = new Set<DeterministicNwcRelay>();
  test.afterEach(async () => {
    await Promise.all([...activeRelays].map((relay) => relay.close()));
    activeRelays.clear();
  });

  test("pairs, serves get_balance, approves and rejects payment prompts, and manages the client", async ({
    context,
    extensionId,
  }) => {
    test.setTimeout(180_000);

    const relay = new DeterministicNwcRelay();
    const relayUrl = await relay.start();
    activeRelays.add(relay);
    const walletPopup = await onboardWallet(context, extensionId);
    expect(
      await walletPopup.evaluate(() =>
        chrome.permissions.contains({
          origins: ["https://kaleidoswap.me/*"],
        }),
      ),
    ).toBe(true);
    const relayProbe = await walletPopup.evaluate(
      (url) =>
        new Promise<string>((resolve) => {
          const socket = new WebSocket(url);
          const timeout = window.setTimeout(() => resolve("timeout"), 5_000);
          socket.addEventListener("open", () => {
            window.clearTimeout(timeout);
            socket.close();
            resolve("open");
          });
          socket.addEventListener("error", () => {
            window.clearTimeout(timeout);
            resolve("error");
          });
        }),
      relayUrl,
    );
    if (relayProbe !== "open") {
      throw new Error(
        `The extension page could not reach the deterministic relay (${JSON.stringify(
          relay.transportDiagnostics,
        )})`,
      );
    }
    await expect.poll(() => relay.connectionCount).toBe(0);

    const dashboard = new DashboardPage(walletPopup);
    await dashboard.openAccountSettings("nostr");
    await walletPopup.getByText("Wallet Connect", { exact: true }).click();

    await walletPopup.locator("#nwc-relay").fill(relayUrl);
    await walletPopup.getByRole("button", { name: "Create Connection", exact: true }).click();

    try {
      await expect.poll(() => relay.connectionCount, { timeout: 10_000 }).toBeGreaterThan(0);
    } catch (error) {
      await walletPopup.waitForTimeout(750);
      const visibleText = await walletPopup.locator("body").innerText();
      throw new Error(
        `The real NWC UI did not open its relay socket (${JSON.stringify(
          relay.transportDiagnostics,
        )}): ${visibleText}`,
        { cause: error },
      );
    }
    try {
      await expect(walletPopup.getByText("Pairing URI", { exact: true })).toBeVisible({
        timeout: 20_000,
      });
    } catch (error) {
      const visibleText = (await walletPopup.locator("body").innerText()).replace(
        /nostr\+walletconnect:\/\/\S+/g,
        "<REDACTED>",
      );
      throw new Error(
        `NWC pairing did not complete: ${JSON.stringify(relay.transportDiagnostics)}; ${visibleText}`,
        { cause: error },
      );
    }

    const uriElement = walletPopup
      .locator("p")
      .filter({ hasText: "nostr+walletconnect://" })
      .first();
    const uri = (await uriElement.textContent()) || "";
    const pairing = parseNwcPairingUri(uri);
    // Keep later failure snapshots free of the client secret. The value is
    // retained only in this test process long enough to exercise NIP-47.
    await uriElement.evaluate((element) => {
      element.textContent = "nostr+walletconnect://<REDACTED>";
    });

    const infoEvent = await relay.waitForEvent((event) => event.kind === 13194);
    expect(verifyEvent(infoEvent)).toBe(true);
    expect(infoEvent.pubkey).toBe(pairing.servicePubkey);
    expect(infoEvent.tags).toContainEqual(["encryption", "nip04 nip44_v2"]);
    expect(infoEvent.content.split(" ")).toContain("get_balance");

    const balanceRequest = createNwcRequest(pairing, "get_balance", {}, 1);
    expect(verifyEvent(balanceRequest)).toBe(true);
    const balanceResponsePromise = relay.waitForEvent(
      (event) =>
        event.kind === 23195 &&
        event.tags.some((tag) => tag[0] === "e" && tag[1] === balanceRequest.id),
    );
    await relay.waitForWalletSubscription();
    relay.publishToWallet(balanceRequest);
    const balanceResponseEvent = await balanceResponsePromise;
    expect(decodeNwcResponse(pairing, balanceRequest, balanceResponseEvent)).toEqual({
      result_type: "get_balance",
      result: { balance: 0 },
      error: null,
    });

    const connectionsBeforeRestart = relay.transportDiagnostics.tcpConnections;
    await restartExtensionServiceWorker(context, extensionId, walletPopup);
    await expect
      .poll(() => relay.transportDiagnostics.tcpConnections, { timeout: 30_000 })
      .toBeGreaterThan(connectionsBeforeRestart);

    const restoredBalanceRequest = createNwcRequest(pairing, "get_balance", {}, 4);
    expect(verifyEvent(restoredBalanceRequest)).toBe(true);
    const restoredBalanceResponsePromise = relay.waitForEvent(
      (event) =>
        event.kind === 23195 &&
        event.tags.some((tag) => tag[0] === "e" && tag[1] === restoredBalanceRequest.id),
    );
    await relay.waitForWalletSubscription();
    relay.publishToWallet(restoredBalanceRequest);
    expect(
      decodeNwcResponse(pairing, restoredBalanceRequest, await restoredBalanceResponsePromise),
    ).toEqual({
      result_type: "get_balance",
      result: { balance: 0 },
      error: null,
    });

    const approvedPaymentRequest = createNwcRequest(
      pairing,
      "pay_keysend",
      {
        pubkey: "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
        amount: 1_000,
      },
      2,
    );
    const approvedPaymentPopupPromise = context.waitForEvent("page", {
      predicate: (page) => page.url().includes(CONFIRMATION_POPUP_PATH),
      timeout: 20_000,
    });
    const approvedPaymentResponsePromise = relay.waitForEvent(
      (event) =>
        event.kind === 23195 &&
        event.tags.some((tag) => tag[0] === "e" && tag[1] === approvedPaymentRequest.id),
    );
    await relay.waitForWalletSubscription();
    relay.publishToWallet(approvedPaymentRequest);

    const approvedPaymentPopup = await approvedPaymentPopupPromise;
    await expect(
      approvedPaymentPopup.getByText("wants to send a payment from your wallet"),
    ).toBeVisible();
    await expect(approvedPaymentPopup.getByText("1 sat", { exact: true })).toBeVisible();
    await clickAndRequirePopupClosed(approvedPaymentPopup, "Pay");

    // This deterministic wallet deliberately has no Lightning backend or
    // funds. Approval must therefore reach the real adapter boundary and
    // return its truthful capability error; it must not be mistaken for a
    // funded successful payment.
    expect(
      decodeNwcResponse(pairing, approvedPaymentRequest, await approvedPaymentResponsePromise),
    ).toEqual({
      result_type: "pay_keysend",
      result: null,
      error: {
        code: "NOT_IMPLEMENTED",
        message: "Keysend not supported by active protocol",
      },
    });

    const rejectedPaymentRequest = createNwcRequest(
      pairing,
      "pay_keysend",
      {
        pubkey: "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
        amount: 1_000,
      },
      3,
    );
    const paymentPopupPromise = context.waitForEvent("page", {
      predicate: (page) => page.url().includes(CONFIRMATION_POPUP_PATH),
      timeout: 20_000,
    });
    const rejectedPaymentResponsePromise = relay.waitForEvent(
      (event) =>
        event.kind === 23195 &&
        event.tags.some((tag) => tag[0] === "e" && tag[1] === rejectedPaymentRequest.id),
    );
    await relay.waitForWalletSubscription();
    relay.publishToWallet(rejectedPaymentRequest);

    const paymentPopup = await paymentPopupPromise;
    await expect(paymentPopup.getByText("wants to send a payment from your wallet")).toBeVisible();
    await expect(paymentPopup.getByText("1 sat", { exact: true })).toBeVisible();
    await clickAndRequirePopupClosed(paymentPopup, "Deny");

    const rejectedPaymentResponse = decodeNwcResponse(
      pairing,
      rejectedPaymentRequest,
      await rejectedPaymentResponsePromise,
    );
    expect(rejectedPaymentResponse).toEqual({
      result_type: "pay_keysend",
      result: null,
      error: {
        code: "RESTRICTED",
        message: "Payment declined by user",
      },
    });

    await dashboard.returnToDashboard(4, 30_000, TEST_CREDENTIALS.password);
    await dashboard.openSettings();
    await walletPopup.getByText("Connected Apps", { exact: true }).click();
    await expect(walletPopup.getByText("Nostr Wallet Connect (1)", { exact: true })).toBeVisible();

    await walletPopup.getByText("Unnamed NWC connection", { exact: true }).click();
    await walletPopup.getByRole("button", { name: "Edit", exact: true }).click();
    await walletPopup.locator('input[id^="nwc-label-"]').fill("E2E NWC client");
    await walletPopup.getByRole("button", { name: "Save", exact: true }).click();
    await expect(walletPopup.getByText("E2E NWC client", { exact: true })).toBeVisible();

    await walletPopup.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(walletPopup.getByText("Nostr Wallet Connect (0)", { exact: true })).toBeVisible();
    await expect(walletPopup.getByText("No NWC connections", { exact: true })).toBeVisible();
    await expect.poll(() => relay.connectionCount).toBe(0);
    expect(() => relay.publishToWallet(restoredBalanceRequest)).toThrow(
      "The deterministic NWC relay has no wallet subscription",
    );
    await relay.close();
    activeRelays.delete(relay);
  });
});
