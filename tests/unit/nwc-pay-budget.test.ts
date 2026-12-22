import { describe, it, expect, beforeEach, vi } from "vitest";
// The site wallet checks are covered in nwc-site-wallet.test.ts.
vi.mock("@/background/site-wallet-restore", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSiteWalletRestore(await importOriginal()),
);
vi.mock("@/background/webln-messages", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSitePayableInvoice(await importOriginal()),
);
import { clearStorage } from "./setup";
import {
  dispatchRequest,
  nwcPermissionScope,
  publishMultiPayInvoiceResponses,
} from "@/protocols/nostr/nwc";
import {
  setSpendingAllowance,
  getOriginPermission,
  approveWebAppOrigin,
} from "@/background/permission-store";
import { recordSignedZapRequest, zapRequestDescriptionHashes } from "@/protocols/nostr/zap-context";
import { getNostrDappActivity } from "@/protocols/nostr/dapp-activity";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { Event } from "nostr-tools/core";
import { setWalletMnemonic } from "@/background/session";
import { makeBolt11, paymentHashOf } from "../helpers/bolt11-fixture";

const PREIMAGE = "aa".repeat(32);

// 21-sat invoice fields as the WDK Spark adapter reports them: amount in SATS
// via `amount`, never `amountMsat` — the shape that originally broke the NWC
// popup ("Amount unknown") and the budget reserve (saw 0).
const INVOICE = makeBolt11({ preimage: PREIMAGE, amount: "210n" });
const CLIENT_PUBKEY = "02".repeat(32);
const NWC_SCOPE = nwcPermissionScope(CLIENT_PUBKEY);
const DITTO_ORIGIN = "https://ditto.pub";
const ZAP_RECIPIENT = "03".repeat(32);

function fakeManager(overrides: Partial<Record<string, unknown>> = {}) {
  const sendPayment = vi.fn().mockResolvedValue({
    preimage: "aa".repeat(32),
    paymentHash: "ph-1",
    fee: 1,
    amount: 21,
    status: "confirmed",
    timestamp: 0,
  });
  const adapter = { protocolName: "SPARK", getPaymentStatus: overrides.getPaymentStatus };
  const manager = {
    getActiveAdapter: () => adapter,
    decodeInvoice: vi
      .fn()
      .mockResolvedValue({ paymentHash: "", amount: 21, expiresAt: 0, destination: INVOICE }),
    sendPayment,
    ...overrides,
  } as unknown as ProtocolManager;
  return { manager, sendPayment };
}

describe("NWC pay_invoice — spending budget", () => {
  beforeEach(async () => {
    clearStorage();
    await approveWebAppOrigin(NWC_SCOPE, ["sendPayment"]);
    await approveWebAppOrigin(DITTO_ORIGIN, ["sendPayment"]);
    setWalletMnemonic(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
  });

  it("rejects a promptless budget payment while the wallet is locked", async () => {
    setWalletMnemonic(null);
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager, sendPayment } = fakeManager();

    await expect(
      dispatchRequest({
        method: "pay_invoice",
        params: { invoice: INVOICE },
        clientPubkey: CLIENT_PUBKEY,
        protocolManager: manager,
        showUserConfirmation: vi.fn().mockResolvedValue({ approved: true }),
      }),
    ).rejects.toMatchObject({ code: "RESTRICTED", message: "Wallet is locked" });
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("caps the route fee and charges the principal plus the known fee", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager, sendPayment } = fakeManager();
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    const result = (await dispatchRequest({
      method: "pay_invoice",
      params: { invoice: INVOICE },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: manager,
      showUserConfirmation: confirm,
    })) as { preimage: string };

    expect(confirm).not.toHaveBeenCalled();
    expect(sendPayment).toHaveBeenCalledWith({ invoice: INVOICE, maxFeeSats: 1000 });
    expect(result.preimage).toBe("aa".repeat(32));
    const perm = await getOriginPermission(NWC_SCOPE);
    expect(perm?.allowances?.BTC?.spent).toBe(22);
  });

  it("uses the signed principal even when the adapter rounded it down", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager } = fakeManager({ decodeInvoice: vi.fn().mockResolvedValue({ amount: 1 }) });
    const confirm = vi.fn();
    await dispatchRequest({
      method: "pay_invoice",
      params: { invoice: makeBolt11({ preimage: PREIMAGE, amount: "19990p" }) },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: manager,
      showUserConfirmation: confirm,
    });
    expect((await getOriginPermission(NWC_SCOPE))?.allowances?.BTC?.spent).toBe(3);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("prompts when the principal fits but the full fee cap does not", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 21);
    const { manager, sendPayment } = fakeManager();
    sendPayment.mockResolvedValue({
      preimage: "aa".repeat(32),
      paymentHash: "ph-1",
      fee: 0,
      feeKnown: true,
      status: "confirmed",
    });
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    const result = await dispatchRequest({
      method: "pay_invoice",
      params: { invoice: INVOICE },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: manager,
      showUserConfirmation: confirm,
    });

    expect(sendPayment).toHaveBeenCalledWith({ invoice: INVOICE });
    expect(confirm).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ fees_paid: 0 });
  });

  it("retains the fee cap when a payment has no verified fee", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager, sendPayment } = fakeManager();
    sendPayment.mockResolvedValue({
      preimage: "aa".repeat(32),
      paymentHash: "ph-1",
      fee: 0,
      status: "confirmed",
    });

    const result = await dispatchRequest({
      method: "pay_invoice",
      params: { invoice: INVOICE },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: manager,
      showUserConfirmation: vi.fn(),
    });

    expect(sendPayment).toHaveBeenCalledWith({ invoice: INVOICE, maxFeeSats: 1000 });
    expect(result).toHaveProperty("fees_paid", undefined);
    expect((await getOriginPermission(NWC_SCOPE))?.allowances?.BTC?.spent).toBe(1021);
  });

  it("asks for confirmation despite the budget when the adapter cannot cap the fee", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const adapter = { protocolName: "RGB_LN" };
    const { manager, sendPayment } = fakeManager({ getActiveAdapter: () => adapter });
    const confirm = vi.fn().mockResolvedValue({ approved: false, timedOut: true });

    await expect(
      dispatchRequest({
        method: "pay_invoice",
        params: { invoice: INVOICE },
        clientPubkey: CLIENT_PUBKEY,
        protocolManager: manager,
        showUserConfirmation: confirm,
      }),
    ).rejects.toMatchObject({ code: "OTHER", message: "Payment confirmation timed out" });
    expect(confirm).toHaveBeenCalledOnce();
    expect(sendPayment).not.toHaveBeenCalled();
    expect((await getOriginPermission(NWC_SCOPE))?.allowances?.BTC?.spent).toBe(0);
    const activity = await getNostrDappActivity();
    expect(activity[0]).toMatchObject({
      type: "nwc_payment_cancelled",
      error: { code: "OTHER", message: "Payment confirmation timed out" },
    });
  });

  it("does not send against a newly selected payment adapter", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const spark = { protocolName: "SPARK" };
    const rgb = { protocolName: "RGB_LN" };
    const getActiveAdapter = vi.fn().mockReturnValueOnce(spark).mockReturnValue(rgb);
    const { manager, sendPayment } = fakeManager({ getActiveAdapter });

    await expect(
      dispatchRequest({
        method: "pay_invoice",
        params: { invoice: INVOICE },
        clientPubkey: CLIENT_PUBKEY,
        protocolManager: manager,
        showUserConfirmation: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: "RESTRICTED" });
    expect(sendPayment).not.toHaveBeenCalled();
    expect((await getOriginPermission(NWC_SCOPE))?.allowances?.BTC?.spent).toBe(0);
  });

  it("prompts with the decoded sats amount when over budget", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 10);
    const { manager } = fakeManager();
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    await dispatchRequest({
      method: "pay_invoice",
      params: { invoice: INVOICE },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: manager,
      showUserConfirmation: confirm,
    });

    expect(confirm).toHaveBeenCalledTimes(1);
    const popup = confirm.mock.calls[0][0];
    expect(popup.params.amountSats).toBe(21);
    expect(popup.params.allowance).toMatchObject({ assetId: "BTC" });
  });

  it("uses NIP-47 params.amount for amountless invoices", async () => {
    const invoice = makeBolt11({ preimage: PREIMAGE });
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager, sendPayment } = fakeManager({
      decodeInvoice: vi.fn().mockResolvedValue({
        paymentHash: "",
        amount: 0,
        amountMsat: 0,
        expiresAt: 0,
        destination: INVOICE,
      }),
    });
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    await dispatchRequest({
      method: "pay_invoice",
      params: { invoice, amount: 21_000 },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: manager,
      showUserConfirmation: confirm,
    });

    expect(confirm).not.toHaveBeenCalled();
    expect(sendPayment).toHaveBeenCalledWith({ invoice, amount: 21, maxFeeSats: 1000 });
    const perm = await getOriginPermission(NWC_SCOPE);
    expect(perm?.allowances?.BTC?.spent).toBe(22);
    const activity = await getNostrDappActivity();
    expect(activity[0]).toMatchObject({
      type: "nwc_payment_paid",
      method: "pay_invoice",
      amountMsat: 21_000,
      amountSats: 21,
      budget: { scope: NWC_SCOPE, reserved: true, hasAllowance: true },
      result: { paymentHash: paymentHashOf(PREIMAGE), feesPaidMsat: 1000 },
    });
  });

  it("rejects amountless invoices without a NIP-47 amount", async () => {
    const invoice = makeBolt11({ preimage: PREIMAGE });
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager, sendPayment } = fakeManager({
      decodeInvoice: vi.fn().mockResolvedValue({
        paymentHash: "",
        amount: 0,
        amountMsat: 0,
        expiresAt: 0,
        destination: INVOICE,
      }),
    });
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    await expect(
      dispatchRequest({
        method: "pay_invoice",
        params: { invoice },
        clientPubkey: CLIENT_PUBKEY,
        protocolManager: manager,
        showUserConfirmation: confirm,
      }),
    ).rejects.toMatchObject({
      code: "OTHER",
      message: "pay_invoice requires an invoice amount or params.amount",
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("rounds msat payments up for budget enforcement", async () => {
    const invoice = makeBolt11({ preimage: PREIMAGE, amount: "15000p" });
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1);
    const { manager } = fakeManager({
      decodeInvoice: vi.fn().mockResolvedValue({
        paymentHash: "",
        amount: 0,
        amountMsat: 1_500,
        expiresAt: 0,
        destination: INVOICE,
      }),
    });
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    await dispatchRequest({
      method: "pay_invoice",
      params: { invoice },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: manager,
      showUserConfirmation: confirm,
    });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0].params.amountSats).toBe(2);
  });

  it("attaches a recent signed NIP-57 zap request to the over-budget prompt", async () => {
    await setSpendingAllowance(DITTO_ORIGIN, "BTC", 10);
    await chrome.storage.local.set({
      [STORAGE_KEYS.NWC_CONNECTIONS]: [
        {
          pubkey: "06".repeat(32),
          clientPubkey: CLIENT_PUBKEY,
          relay: "wss://relay.example",
          secret: "07".repeat(32),
          connectedAt: Date.now(),
          attributedOrigin: DITTO_ORIGIN,
        },
      ],
    });
    const zapRequest = {
      id: "04".repeat(32),
      pubkey: "05".repeat(32),
      kind: 9734,
      content: "zap!",
      tags: [
        ["relays", "wss://relay.example"],
        ["amount", "21000"],
        ["lnurl", "lnurl1example"],
        ["p", ZAP_RECIPIENT],
      ],
    };
    await recordSignedZapRequest(DITTO_ORIGIN, zapRequest);
    // The invoice commits to the zap request through its description hash.
    const zapInvoice = makeBolt11({
      preimage: PREIMAGE,
      amount: "210n",
      descriptionHash: zapRequestDescriptionHashes(zapRequest)[0],
    });
    const { manager } = fakeManager();
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    await dispatchRequest({
      method: "pay_invoice",
      params: { invoice: zapInvoice },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: manager,
      showUserConfirmation: confirm,
    });

    const popup = confirm.mock.calls[0][0];
    expect(popup.params.zapRequest).toMatchObject({
      recipient: ZAP_RECIPIENT,
      amountSats: 21,
      relays: ["wss://relay.example"],
    });
    const activity = await getNostrDappActivity();
    expect(activity.some((entry) => entry.type === "nwc_payment_prompted")).toBe(true);
    expect(activity[0]).toMatchObject({
      type: "nwc_payment_paid",
      origin: DITTO_ORIGIN,
      zap: {
        requestId: "04".repeat(32),
        recipient: ZAP_RECIPIENT,
      },
    });
  });

  it("prompts (never silently pays) when no budget is set", async () => {
    const { manager, sendPayment } = fakeManager();
    const confirm = vi.fn().mockResolvedValue({ approved: false });

    // RESTRICTED (not QUOTA_EXCEEDED) — a plain user decline is not the same
    // thing as hitting a spending quota, and NIP-47 clients (Primal/Ditto)
    // branch on this code to decide what message to show.
    await expect(
      dispatchRequest({
        method: "pay_invoice",
        params: { invoice: INVOICE },
        clientPubkey: CLIENT_PUBKEY,
        protocolManager: manager,
        showUserConfirmation: confirm,
      }),
    ).rejects.toMatchObject({ code: "RESTRICTED", message: /declined/ });
    expect(sendPayment).not.toHaveBeenCalled();

    const activity = await getNostrDappActivity();
    expect(activity[0]).toMatchObject({
      type: "nwc_payment_cancelled",
      error: { code: "RESTRICTED" },
    });
  });

  it("releases the reservation when the payment fails", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager } = fakeManager({
      sendPayment: vi.fn().mockRejectedValue(new Error("Lightning payment failed")),
      decodeInvoice: vi
        .fn()
        .mockResolvedValue({ paymentHash: "ph-1", amount: 21, expiresAt: 0, destination: INVOICE }),
      getPaymentStatus: vi.fn().mockResolvedValue({ paymentHash: "ph-1", status: "failed" }),
    });
    const confirm = vi.fn();

    await expect(
      dispatchRequest({
        method: "pay_invoice",
        params: { invoice: INVOICE },
        clientPubkey: CLIENT_PUBKEY,
        protocolManager: manager,
        showUserConfirmation: confirm,
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_FAILED", message: "Lightning payment failed" });

    const perm = await getOriginPermission(NWC_SCOPE);
    expect(perm?.allowances?.BTC?.spent).toBe(0);
    const activity = await getNostrDappActivity();
    expect(activity[0]).toMatchObject({
      type: "nwc_payment_failed",
      error: { code: "PAYMENT_FAILED", message: "Lightning payment failed" },
    });
  });
});

describe("NWC payments — asset invoices and final status", () => {
  beforeEach(async () => {
    clearStorage();
    await approveWebAppOrigin(NWC_SCOPE, ["sendPayment"]);
    setWalletMnemonic(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
  });

  const pay = (manager: ProtocolManager, confirm = vi.fn().mockResolvedValue({ approved: true })) =>
    dispatchRequest({
      method: "pay_invoice",
      params: { invoice: INVOICE },
      clientPubkey: CLIENT_PUBKEY,
      protocolManager: manager,
      showUserConfirmation: confirm,
    });

  it("refuses an invoice that carries an RGB asset before the budget or a prompt", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager, sendPayment } = fakeManager({
      decodeInvoice: vi.fn().mockResolvedValue({
        amount: 21,
        asset_id: "rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd",
        asset_amount: 42,
      }),
    });
    const confirm = vi.fn();

    await expect(pay(manager, confirm)).rejects.toMatchObject({
      code: "NOT_IMPLEMENTED",
      message: expect.stringContaining("RGB asset"),
    });
    expect(sendPayment).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect((await getOriginPermission(NWC_SCOPE))?.allowances?.BTC?.spent).toBe(0);
  });

  it("refunds the reservation when the wallet returns a failed payment", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager } = fakeManager({
      sendPayment: vi.fn().mockResolvedValue({
        paymentHash: "ph-1",
        preimage: "",
        fee: 0,
        amount: 21,
        status: "failed",
        timestamp: 0,
      }),
    });

    await expect(pay(manager)).rejects.toMatchObject({ code: "PAYMENT_FAILED" });
    expect((await getOriginPermission(NWC_SCOPE))?.allowances?.BTC?.spent).toBe(0);
  });

  it("waits for a pending payment and answers with its preimage", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const getPaymentStatus = vi
      .fn()
      .mockResolvedValue({ paymentHash: "ph-1", status: "confirmed" });
    const listPayments = vi
      .fn()
      .mockResolvedValue([{ payment_hash: "ph-1", inbound: false, preimage: PREIMAGE }]);
    const adapter = { protocolName: "SPARK", listPayments };
    const { manager } = fakeManager({
      getActiveAdapter: () => adapter,
      getPaymentStatus,
      sendPayment: vi.fn().mockResolvedValue({
        paymentHash: "ph-1",
        preimage: "",
        fee: 0,
        amount: 21,
        status: "pending",
        timestamp: 0,
      }),
    });

    await expect(pay(manager)).resolves.toMatchObject({ preimage: PREIMAGE });
    expect(getPaymentStatus).toHaveBeenCalledWith("ph-1");
  });

  it("does not report a failed keysend as paid", async () => {
    const payKeysend = vi.fn().mockResolvedValue({
      paymentHash: "ph-1",
      preimage: "",
      fee: 0,
      amount: 21,
      status: "failed",
      timestamp: 0,
    });
    const { manager } = fakeManager({ payKeysend });

    await expect(
      dispatchRequest({
        method: "pay_keysend",
        params: { pubkey: ZAP_RECIPIENT, amount: 21_000 },
        clientPubkey: CLIENT_PUBKEY,
        protocolManager: manager,
        showUserConfirmation: vi.fn().mockResolvedValue({ approved: true }),
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_FAILED" });
  });
});

describe("NWC pay_invoice — refunds only provably unsent payments", () => {
  beforeEach(async () => {
    clearStorage();
    await approveWebAppOrigin(NWC_SCOPE, ["sendPayment"]);
    await approveWebAppOrigin(DITTO_ORIGIN, ["sendPayment"]);
    setWalletMnemonic(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
  });

  async function payWith(overrides: Partial<Record<string, unknown>>) {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    const { manager } = fakeManager(overrides);
    await expect(
      dispatchRequest({
        method: "pay_invoice",
        params: { invoice: INVOICE },
        clientPubkey: CLIENT_PUBKEY,
        protocolManager: manager,
        showUserConfirmation: vi.fn(),
      }),
    ).rejects.toThrow();
    return (await getOriginPermission(NWC_SCOPE))?.allowances?.BTC?.spent;
  }

  it("keeps the reservation after an ambiguous timeout", async () => {
    const getPaymentStatus = vi.fn().mockResolvedValue({ paymentHash: "ph-1", status: "pending" });
    expect(
      await payWith({
        sendPayment: vi.fn().mockRejectedValue(new Error("request timed out")),
        decodeInvoice: vi.fn().mockResolvedValue({
          paymentHash: "ph-1",
          amount: 21,
          expiresAt: 0,
          destination: INVOICE,
        }),
        getPaymentStatus,
      }),
    ).toBe(1021);
    expect(getPaymentStatus).toHaveBeenCalledWith("ph-1");
  });

  it("keeps the reservation when the status lookup itself fails", async () => {
    expect(
      await payWith({
        sendPayment: vi.fn().mockRejectedValue(new Error("Lightning payment failed")),
        decodeInvoice: vi.fn().mockResolvedValue({
          paymentHash: "ph-1",
          amount: 21,
          expiresAt: 0,
          destination: INVOICE,
        }),
        getPaymentStatus: vi.fn().mockRejectedValue(new Error("offline")),
      }),
    ).toBe(1021);
  });

  it("releases the reservation on a pre-send engine rejection", async () => {
    const { ProtocolError } = await import("@/protocols/types/base");
    expect(
      await payWith({
        sendPayment: vi
          .fn()
          .mockRejectedValue(
            new ProtocolError("Insufficient balance", "SPARK", "INSUFFICIENT_BALANCE"),
          ),
      }),
    ).toBe(0);
  });
});

describe("NWC multi_pay_invoice — per-invoice amount forwarding", () => {
  beforeEach(async () => {
    clearStorage();
    await approveWebAppOrigin(NWC_SCOPE, ["sendPayment"]);
  });

  it("pays an amountless invoice using the per-invoice amount from the batch", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1100);
    // The signed invoice is amountless; the batch supplies the amount.
    const { manager, sendPayment } = fakeManager({
      decodeInvoice: vi.fn().mockResolvedValue({ paymentHash: "", destination: INVOICE }),
    });

    const invoice = makeBolt11({ preimage: PREIMAGE });
    const fakeEvent = { id: "req-event-id", pubkey: CLIENT_PUBKEY, tags: [] } as unknown as Event;

    await publishMultiPayInvoiceResponses({
      event: fakeEvent,
      encryption: "nip04",
      secretBytes: new Uint8Array(32),
      clientPubkey: CLIENT_PUBKEY,
      params: { invoices: [{ id: "inv-1", invoice, amount: 21000 }] },
      protocolManager: manager,
      showUserConfirmation: vi.fn().mockResolvedValue({ approved: true }),
    });

    expect(sendPayment).toHaveBeenCalledWith(expect.objectContaining({ invoice, amount: 21 }));
    const activity = await getNostrDappActivity();
    expect(activity[0]).toMatchObject({ type: "nwc_payment_paid" });
  });
});

describe("NWC get_info", () => {
  const servicePubkey = "ab".repeat(32);
  const chainHash = "01".repeat(32);

  function getInfo(adapter: Record<string, unknown>) {
    const manager = { getActiveAdapter: () => adapter } as unknown as ProtocolManager;
    return dispatchRequest({
      method: "get_info",
      params: {},
      servicePubkey,
      protocolManager: manager,
      showUserConfirmation: vi.fn(),
    });
  }

  it("uses the node identity, height and block hash when the adapter reports them", async () => {
    const pubkey = "02" + "ab".repeat(32);
    const result = await getInfo({
      getNodeInfo: async () => ({ node_pubkey: pubkey, block_hash: chainHash }),
      getConnectionInfo: async () => ({ network: "regtest", blockHeight: 123 }),
    });
    expect(result).toMatchObject({
      pubkey,
      network: "regtest",
      block_height: 123,
      block_hash: chainHash,
    });
  });

  it("uses the service identity and coalesces chain-tip requests on the same network", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(chainHash))
      .mockResolvedValueOnce(Response.json({ height: 1_000_000 }));
    const adapter = {
      getNodeInfo: async () => ({}),
      getConnectionInfo: async () => ({ network: "mainnet" }),
    };
    try {
      const results = await Promise.all([getInfo(adapter), getInfo(adapter)]);
      for (const result of results) {
        expect(result).toMatchObject({
          pubkey: servicePubkey,
          network: "mainnet",
          block_height: 1_000_000,
          block_hash: chainHash,
        });
      }
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      fetch.mockRestore();
    }
  });

  it("leaves a local chain height unavailable when its adapter cannot report it", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      const result = await getInfo({
        getNodeInfo: async () => ({}),
        getConnectionInfo: async () => ({ network: "regtest" }),
      });
      expect(result).toMatchObject({ network: "regtest" });
      expect(result).toHaveProperty("block_height", undefined);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
});
