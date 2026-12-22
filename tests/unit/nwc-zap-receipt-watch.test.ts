/**
 * NIP-57 zap receipt validation (ClickUp item 11: "validate whether 9735 zap
 * receipts are published on relays... and whether the receipt references our
 * signed 9734"). `validateZapReceiptForRequest` already existed and was unit
 * tested in isolation, but nothing ever actually subscribed to a relay for
 * the receipt — `watchForZapReceipt` (wired into nwc.ts's pay_invoice/
 * pay_keysend success paths) is the piece that closes that gap. These tests
 * drive it end-to-end through a fake relay socket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The site wallet checks are covered in nwc-site-wallet.test.ts.
vi.mock("@/background/site-wallet-restore", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSiteWalletRestore(await importOriginal()),
);
vi.mock("@/background/webln-messages", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSitePayableInvoice(await importOriginal()),
);
import { finalizeEvent, generateSecretKey } from "nostr-tools/pure";
import { clearStorage } from "./setup";
import { dispatchRequest } from "@/protocols/nostr/nwc";
import { setSpendingAllowance, approveWebAppOrigin } from "@/background/permission-store";
import { recordSignedZapRequest, zapRequestDescriptionHashes } from "@/protocols/nostr/zap-context";
import { getNostrDappActivity } from "@/protocols/nostr/dapp-activity";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { setWalletMnemonic } from "@/background/session";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";

import { makeBolt11 } from "../helpers/bolt11-fixture";

const CLIENT_PUBKEY = "02".repeat(32);
const DITTO_ORIGIN = "https://ditto.pub";
const ZAP_RECIPIENT = "03".repeat(32);
const ZAP_REQUEST_ID = "04".repeat(32);
const ZAP_SENDER_PUBKEY = "05".repeat(32);
const RELAY_URL = "wss://relay.example";

function fakeManager() {
  const sendPayment = vi.fn().mockResolvedValue({
    preimage: "aa".repeat(32),
    paymentHash: "ph-1",
    fee: 1,
    amount: 21,
    status: "confirmed",
    timestamp: 0,
  });
  const adapter = { protocolName: "RGB_LN" };
  const manager = {
    getActiveAdapter: () => adapter,
    decodeInvoice: vi
      .fn()
      .mockResolvedValue({ paymentHash: "", amount: 21, expiresAt: 0, destination: INVOICE }),
    sendPayment,
  } as unknown as ProtocolManager;
  return manager;
}

/** Minimal fake relay socket standing in for `WebSocket` inside connectRelay. */
class FakeRelaySocket {
  static OPEN = 1;
  static instances: FakeRelaySocket[] = [];

  readyState = 0;
  sent: unknown[][] = [];
  private listeners: Record<string, Array<(ev: { data?: string }) => void>> = {};
  private shouldFailToOpen: boolean;

  constructor(
    public url: string,
    shouldFailToOpen = false,
  ) {
    this.shouldFailToOpen = shouldFailToOpen;
    FakeRelaySocket.instances.push(this);
    queueMicrotask(() => {
      if (this.shouldFailToOpen) {
        this.dispatch("error", {});
        return;
      }
      this.readyState = FakeRelaySocket.OPEN;
      this.dispatch("open", {});
    });
  }

  addEventListener(type: string, handler: (ev: { data?: string }) => void) {
    (this.listeners[type] ??= []).push(handler);
  }
  removeEventListener(type: string, handler: (ev: { data?: string }) => void) {
    this.listeners[type] = (this.listeners[type] || []).filter((h) => h !== handler);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.dispatch("close", {});
  }
  private dispatch(type: string, ev: { data?: string }) {
    for (const handler of this.listeners[type] || []) handler(ev);
  }
  emit(payload: unknown[]) {
    this.dispatch("message", { data: JSON.stringify(payload) });
  }
}

async function seedZapRequestAndConnection() {
  await approveWebAppOrigin(DITTO_ORIGIN, ["sendPayment"]);
  await chrome.storage.local.set({
    [STORAGE_KEYS.NWC_CONNECTIONS]: [
      {
        pubkey: "06".repeat(32),
        clientPubkey: CLIENT_PUBKEY,
        relay: RELAY_URL,
        secret: "07".repeat(32),
        connectedAt: Date.now(),
        attributedOrigin: DITTO_ORIGIN,
      },
    ],
  });
  await recordSignedZapRequest(DITTO_ORIGIN, DEFAULT_ZAP_REQUEST);
}

const DEFAULT_ZAP_REQUEST = {
  id: ZAP_REQUEST_ID,
  pubkey: ZAP_SENDER_PUBKEY,
  kind: 9734,
  content: "zap!",
  tags: [
    ["relays", RELAY_URL],
    ["amount", "21000"],
    ["lnurl", "lnurl1example"],
    ["p", ZAP_RECIPIENT],
  ],
};

// A NIP-57 invoice commits to the zap request through its description hash.
const INVOICE = makeBolt11({
  amount: "210n",
  preimage: "aa".repeat(32),
  descriptionHash: zapRequestDescriptionHashes(DEFAULT_ZAP_REQUEST)[0],
});

/**
 * Build a real, SIGNED kind-9735 receipt event. The relay transport verifies
 * the event signature before dispatching (a compromised relay can't inject
 * forged events), so tests must emit properly finalized events — the zapper
 * identity itself is not checked, so any generated key is fine.
 */
function makeSignedReceipt(descriptionRequest: Record<string, unknown>) {
  return finalizeEvent(
    {
      kind: 9735,
      created_at: Math.floor(Date.now() / 1000),
      content: "",
      tags: [
        ["p", ZAP_RECIPIENT],
        ["bolt11", INVOICE],
        ["description", JSON.stringify(descriptionRequest)],
      ],
    },
    generateSecretKey(),
  );
}

function validReceiptEvent() {
  return makeSignedReceipt(DEFAULT_ZAP_REQUEST);
}

async function paidActivityEntry() {
  const activity = await getNostrDappActivity();
  return activity.find((entry) => entry.type === "nwc_payment_paid");
}

describe("watchForZapReceipt (NIP-57 receipt validation)", () => {
  const g = globalThis as unknown as { WebSocket: unknown };
  let originalWebSocket: unknown;

  beforeEach(() => {
    clearStorage();
    setWalletMnemonic(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
    FakeRelaySocket.instances.length = 0;
    originalWebSocket = g.WebSocket;
  });

  afterEach(() => {
    g.WebSocket = originalWebSocket;
  });

  it("marks the receipt verified once a matching, well-formed kind-9735 arrives", async () => {
    g.WebSocket = FakeRelaySocket;
    await setSpendingAllowance(DITTO_ORIGIN, "BTC", 100);
    await seedZapRequestAndConnection();

    await dispatchRequest({
      method: "pay_invoice",
      params: { invoice: INVOICE },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: fakeManager(),
      showUserConfirmation: vi.fn().mockResolvedValue({ approved: true }),
    });

    const beforeReceipt = await paidActivityEntry();
    expect(beforeReceipt?.zap?.requestId).toBe(ZAP_REQUEST_ID);
    expect(beforeReceipt?.zap?.receiptStatus).toBeUndefined();

    let socket: FakeRelaySocket | undefined;
    await vi.waitFor(() => {
      socket = FakeRelaySocket.instances[0];
      expect(socket?.sent[0]?.[0]).toBe("REQ");
    });
    const subId = socket!.sent[0][1] as string;
    socket!.emit(["EVENT", subId, validReceiptEvent()]);

    await vi.waitFor(async () => {
      const entry = await paidActivityEntry();
      expect(entry?.zap?.receiptStatus).toBe("verified");
    });
  });

  it("ignores a receipt that doesn't validate against our signed request", async () => {
    g.WebSocket = FakeRelaySocket;
    await setSpendingAllowance(DITTO_ORIGIN, "BTC", 100);
    await seedZapRequestAndConnection();

    await dispatchRequest({
      method: "pay_invoice",
      params: { invoice: INVOICE },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: fakeManager(),
      showUserConfirmation: vi.fn().mockResolvedValue({ approved: true }),
    });

    let socket: FakeRelaySocket | undefined;
    await vi.waitFor(() => {
      socket = FakeRelaySocket.instances[0];
      expect(socket?.sent[0]?.[0]).toBe("REQ");
    });
    const subId = socket!.sent[0][1] as string;

    // Signed receipt whose embedded request id differs — must not validate
    // (rejected by the validation logic, not the signature gate).
    const mismatched = makeSignedReceipt({ ...DEFAULT_ZAP_REQUEST, id: "ff".repeat(32) });
    socket!.emit(["EVENT", subId, mismatched]);

    // Give the (would-be) update a tick to land, then confirm it didn't.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const entry = await paidActivityEntry();
    expect(entry?.zap?.receiptStatus).toBeUndefined();
  });

  it("marks the receipt missing when the relay connection fails", async () => {
    class FailingSocket extends FakeRelaySocket {
      constructor(url: string) {
        super(url, true);
      }
    }
    g.WebSocket = FailingSocket;
    await setSpendingAllowance(DITTO_ORIGIN, "BTC", 100);
    await seedZapRequestAndConnection();

    await dispatchRequest({
      method: "pay_invoice",
      params: { invoice: INVOICE },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: fakeManager(),
      showUserConfirmation: vi.fn().mockResolvedValue({ approved: true }),
    });

    await vi.waitFor(async () => {
      const entry = await paidActivityEntry();
      expect(entry?.zap?.receiptStatus).toBe("missing");
    });
  });
});
