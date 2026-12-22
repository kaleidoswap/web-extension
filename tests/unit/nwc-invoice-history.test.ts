import { describe, it, expect, beforeEach, vi } from "vitest";
// The site wallet checks are covered in nwc-site-wallet.test.ts.
vi.mock("@/background/site-wallet-restore", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSiteWalletRestore(await importOriginal()),
);
vi.mock("@/background/webln-messages", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSitePayableInvoice(await importOriginal()),
);
import { clearStorage, seedStorage } from "./setup";

const sparkWallet = vi.hoisted(() => ({
  getLightningSendRequest: vi.fn(),
  getLightningReceiveRequest: vi.fn(),
  getUserRequests: vi.fn(),
}));

vi.mock("@/protocols/spark/client-manager", () => ({
  sparkClientManager: { getWallet: () => sparkWallet },
}));

import { approveWebAppOrigin } from "@/background/permission-store";
import { nwcPermissionScope } from "@/protocols/nostr/nwc";
import { dispatchRequest } from "@/protocols/nostr/nwc";
import { getNostrDappActivity } from "@/protocols/nostr/dapp-activity";
import { getNwcIssuedInvoices } from "@/protocols/nostr/nwc-invoices";
import { mergeNwcPaymentsIntoSparkRows } from "@/components/activity/use-activity-data";
import type { ActivityItem } from "@/components/activity/types";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { setWalletMnemonic } from "@/background/session";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { makeBolt11, paymentHashOf } from "../helpers/bolt11-fixture";

// BOLT11 spec example: 250000 sat, "1 cup coffee", created 1496314658, 60 s expiry.
const INVOICE =
  "lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp";
const HASH = "0001020304050607080900010203040506070809000102030405060708090102";
const CLIENT_PUBKEY = "02".repeat(32);

function receiveRequest(status: string, extra: Record<string, unknown> = {}) {
  return {
    typename: "LightningReceiveRequest",
    id: "recv-1",
    status,
    createdAt: "2026-10-17T10:00:00.000Z",
    updatedAt: "2026-10-17T10:01:00.000Z",
    invoice: { encodedInvoice: INVOICE, paymentHash: HASH },
    ...extra,
  };
}

function sparkManager(adapter: Record<string, unknown> = {}) {
  const spark = { protocolName: "SPARK", ...adapter };
  return {
    getActiveAdapter: () => spark,
    createInvoice: vi.fn().mockResolvedValue({ invoice: INVOICE, paymentHash: "" }),
    decodeInvoice: vi.fn().mockResolvedValue({ paymentHash: "", expiresAt: 0, destination: "" }),
    sendPayment: vi.fn().mockResolvedValue({
      paymentHash: "SparkLightningSendRequest:send-1",
      preimage: "",
      fee: 0,
      amount: 250000,
      status: "pending",
      timestamp: 0,
    }),
  } as unknown as ProtocolManager;
}

function call(manager: ProtocolManager, method: string, params: Record<string, unknown>) {
  return dispatchRequest({
    method,
    params,
    clientPubkey: CLIENT_PUBKEY,
    protocolManager: manager,
    showUserConfirmation: vi.fn().mockResolvedValue({ approved: true }),
  }) as Promise<Record<string, unknown>>;
}

describe("NWC lookup_invoice", () => {
  beforeEach(async () => {
    clearStorage();
    await approveWebAppOrigin(nwcPermissionScope(CLIENT_PUBKEY), [
      "readWallet",
      "sendPayment",
      "makeInvoice",
    ]);
    vi.clearAllMocks();
  });

  it("rejects overlong UTF-8 descriptions before creating an invoice", async () => {
    const manager = sparkManager();
    await expect(call(manager, "make_invoice", { description: "😀".repeat(160) })).rejects.toThrow(
      "at most 639 UTF-8 bytes",
    );
    expect(manager.createInvoice).not.toHaveBeenCalled();
    expect(await getNwcIssuedInvoices()).toEqual([]);
  });

  it("accepts 639 description bytes and rejects an out-of-range expiry before creating", async () => {
    const manager = sparkManager();
    const description = "😀".repeat(159) + "abc";
    await expect(
      call(manager, "make_invoice", { description, expiry: 86400 }),
    ).resolves.toMatchObject({ description });
    await expect(call(manager, "make_invoice", { description, expiry: 86401 })).rejects.toThrow(
      "expiry",
    );
    expect(manager.createInvoice).toHaveBeenCalledTimes(1);
  });

  it("resolves a payment_hash-only lookup to the issued invoice and reports settlement", async () => {
    const manager = sparkManager();
    sparkWallet.getUserRequests.mockResolvedValue({
      entities: [
        receiveRequest("LIGHTNING_PAYMENT_RECEIVED", { paymentPreimage: "bb".repeat(32) }),
      ],
      pageInfo: { hasNextPage: false },
    });

    const made = await call(manager, "make_invoice", {
      amount: 250_000_000,
      description: "1 cup coffee",
    });
    expect(made.payment_hash).toBe(HASH);

    const looked = await call(manager, "lookup_invoice", { payment_hash: HASH });
    expect(looked).toMatchObject({
      type: "incoming",
      state: "settled",
      invoice: INVOICE,
      payment_hash: HASH,
      amount: 250_000_000,
      preimage: "bb".repeat(32),
      created_at: 1496314658,
      settled_at: Math.floor(Date.parse("2026-10-17T10:01:00.000Z") / 1000),
    });

    // Persisted: a later lookup (e.g. after a service-worker restart) needs no wallet call.
    const [stored] = await getNwcIssuedInvoices();
    expect(stored).toMatchObject({ sparkRequestId: "recv-1", settledAt: looked.settled_at });
    sparkWallet.getUserRequests.mockClear();
    const again = await call(manager, "lookup_invoice", { payment_hash: HASH });
    expect(again.state).toBe("settled");
    expect(sparkWallet.getUserRequests).not.toHaveBeenCalled();
    expect(sparkWallet.getLightningReceiveRequest).not.toHaveBeenCalled();
  });

  it("polls a pending invoice by its stored request id and reports expiry", async () => {
    const manager = sparkManager();
    sparkWallet.getUserRequests.mockResolvedValue({
      entities: [receiveRequest("INVOICE_CREATED")],
      pageInfo: { hasNextPage: false },
    });
    sparkWallet.getLightningReceiveRequest.mockResolvedValue(receiveRequest("INVOICE_CREATED"));
    await call(manager, "make_invoice", { amount: 250_000_000 });

    const first = await call(manager, "lookup_invoice", { payment_hash: HASH });
    expect(first.state).toBe("expired");
    expect(first.settled_at).toBeUndefined();

    await call(manager, "lookup_invoice", { invoice: INVOICE });
    expect(sparkWallet.getLightningReceiveRequest).toHaveBeenCalledWith("recv-1");
    expect(sparkWallet.getUserRequests).toHaveBeenCalledTimes(1);
  });

  it("maps a non-Spark adapter's status", async () => {
    const getInvoiceStatus = vi.fn().mockResolvedValue({ status: "Succeeded" });
    const manager = {
      getActiveAdapter: () => ({ protocolName: "RGB", getInvoiceStatus }),
      createInvoice: vi.fn().mockResolvedValue({ invoice: INVOICE, paymentHash: HASH }),
    } as unknown as ProtocolManager;
    await call(manager, "make_invoice", { amount: 250_000_000 });

    const looked = await call(manager, "lookup_invoice", { payment_hash: HASH });
    expect(looked.state).toBe("settled");
    expect(looked.settled_at).toBeGreaterThan(0);
    expect(getInvoiceStatus).toHaveBeenCalledWith({ invoice: INVOICE, paymentHash: HASH });
  });

  it.each(["unpaid", "incomplete", "unconfirmed", "unsettled", "pending", "unknown"])(
    "keeps %s pending in lookup and history until explicit settlement",
    async (status) => {
      const preimage = "cd".repeat(32);
      const paymentHash = paymentHashOf(preimage);
      const invoice = makeBolt11({ amount: "2500u", preimage });
      const getInvoiceStatus = vi.fn().mockResolvedValue({ status });
      const manager = {
        getActiveAdapter: () => ({ protocolName: "RGB", getInvoiceStatus }),
        createInvoice: vi.fn().mockResolvedValue({ invoice, paymentHash }),
      } as unknown as ProtocolManager;
      await call(manager, "make_invoice", { amount: 250_000_000 });
      const lookup = () => call(manager, "lookup_invoice", { payment_hash: paymentHash });
      const pending = await lookup();
      expect(pending.state).toBe("pending");
      expect(pending.settled_at).toBeUndefined();
      expect(await call(manager, "list_transactions", { type: "incoming" })).toEqual({
        transactions: [],
      });
      expect(await call(manager, "list_transactions", { unpaid: true })).toMatchObject({
        transactions: [{ state: "pending", payment_hash: paymentHash }],
      });
      expect((await getNwcIssuedInvoices())[0].settledAt).toBeUndefined();

      getInvoiceStatus.mockResolvedValue({ state: " Paid ", preimage });
      expect(await lookup()).toMatchObject({
        state: "settled",
        preimage,
        settled_at: expect.any(Number),
      });
      getInvoiceStatus.mockClear();
      expect(await call(manager, "list_transactions", {})).toMatchObject({
        transactions: [{ state: "settled", payment_hash: paymentHash }],
      });
      expect(getInvoiceStatus).not.toHaveBeenCalled();
    },
  );

  it("returns NOT_FOUND for an unknown payment hash", async () => {
    await expect(
      call(sparkManager(), "lookup_invoice", { payment_hash: "ff".repeat(32) }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("NWC pay_invoice result on Spark", () => {
  beforeEach(async () => {
    clearStorage();
    await approveWebAppOrigin(nwcPermissionScope(CLIENT_PUBKEY), [
      "readWallet",
      "sendPayment",
      "makeInvoice",
    ]);
    vi.clearAllMocks();
    setWalletMnemonic(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
  });

  it("reports the invoice's payment hash and the SSP fee, and links the Spark transfer", async () => {
    const invoice = makeBolt11({ amount: "2500u", preimage: "cc".repeat(32) });
    const hash = paymentHashOf("cc".repeat(32));
    sparkWallet.getLightningSendRequest.mockResolvedValue({
      id: "send-1",
      status: "LIGHTNING_PAYMENT_SUCCEEDED",
      encodedInvoice: invoice,
      fee: { originalValue: 3000, originalUnit: "MILLISATOSHI" },
      paymentPreimage: "cc".repeat(32),
      transfer: { sparkId: "transfer-1" },
    });

    const paid = await call(sparkManager(), "pay_invoice", { invoice });

    expect(sparkWallet.getLightningSendRequest).toHaveBeenCalledWith("send-1");
    expect(paid).toEqual({ payment_hash: hash, preimage: "cc".repeat(32), fees_paid: 3000 });
    const entry = (await getNostrDappActivity()).find((e) => e.type === "nwc_payment_paid");
    expect(entry?.result).toEqual({
      paymentHash: hash,
      preimage: "cc".repeat(32),
      feesPaidMsat: 3000,
      sparkTransferId: "transfer-1",
    });
  });
});

describe("NWC list_transactions on Spark", () => {
  beforeEach(async () => {
    clearStorage();
    await approveWebAppOrigin(nwcPermissionScope(CLIENT_PUBKEY), [
      "readWallet",
      "sendPayment",
      "makeInvoice",
    ]);
    vi.clearAllMocks();
  });

  it("refreshes unpaid invoices from the same paginated snapshot without extra lookups", async () => {
    const now = Math.floor(Date.now() / 1000);
    seedStorage({
      [STORAGE_KEYS.NWC_ISSUED_INVOICES]: [
        {
          paymentHash: HASH,
          invoice: INVOICE,
          amountMsat: 250_000_000,
          description: "",
          createdAt: now - 30,
          expiresAt: now + 3600,
          clientPubkey: CLIENT_PUBKEY,
        },
        {
          paymentHash: "aa".repeat(32),
          invoice: "lnbcrt10u1notdecodable",
          amountMsat: 1000,
          description: "",
          createdAt: now - 60,
          expiresAt: now - 10,
          sparkRequestId: "recv-2",
          clientPubkey: CLIENT_PUBKEY,
        },
      ],
    });
    sparkWallet.getUserRequests.mockResolvedValue({
      entities: [
        receiveRequest("LIGHTNING_PAYMENT_RECEIVED", { paymentPreimage: "bb".repeat(32) }),
        receiveRequest("INVOICE_CREATED", { id: "recv-2", invoice: {} }),
      ],
      pageInfo: { hasNextPage: false },
    });
    const manager = sparkManager({ listTransactions: vi.fn().mockResolvedValue([]) });

    const result = await call(manager, "list_transactions", { unpaid: true });
    expect(result.transactions).toMatchObject([
      { state: "settled", payment_hash: HASH },
      { state: "expired", payment_hash: "aa".repeat(32) },
    ]);
    expect(sparkWallet.getUserRequests).toHaveBeenCalledOnce();
    expect(sparkWallet.getLightningReceiveRequest).not.toHaveBeenCalled();
    const [stored] = await getNwcIssuedInvoices();
    expect(stored).toMatchObject({ sparkRequestId: "recv-1", settledAt: expect.any(Number) });
  });

  it("lists only this connection's invoices and payments, with their preimages", async () => {
    const OTHER_CLIENT = "03".repeat(32);
    const OWN_RECEIVE = "ab".repeat(32);
    const OTHER_RECEIVE = "cd".repeat(32);
    const OTHER_PAYMENT = "ef".repeat(32);
    seedStorage({
      [STORAGE_KEYS.NWC_ISSUED_INVOICES]: [
        {
          paymentHash: OWN_RECEIVE,
          invoice: "lnbcrt10u1ownreceive",
          amountMsat: 1_000_000,
          description: "",
          createdAt: 1_700_000_100,
          expiresAt: 1_700_003_700,
          settledAt: 1_700_000_150,
          preimage: "dd".repeat(32),
          clientPubkey: CLIENT_PUBKEY,
        },
        {
          paymentHash: OTHER_RECEIVE,
          invoice: "lnbcrt10u1otherreceive",
          amountMsat: 2_000_000,
          description: "",
          createdAt: 1_700_000_050,
          expiresAt: 1_700_003_650,
          settledAt: 1_700_000_060,
          preimage: "11".repeat(32),
          clientPubkey: OTHER_CLIENT,
        },
      ],
      [STORAGE_KEYS.NOSTR_DAPP_ACTIVITY]: [
        {
          id: "paid-own",
          type: "nwc_payment_paid",
          createdAt: 1_700_000_200_000,
          clientPubkey: CLIENT_PUBKEY,
          amountMsat: 250_000_000,
          result: { paymentHash: HASH, preimage: "cc".repeat(32), sparkTransferId: "t-send" },
        },
        {
          id: "paid-other",
          type: "nwc_payment_paid",
          createdAt: 1_700_000_300_000,
          clientPubkey: OTHER_CLIENT,
          amountMsat: 5000,
          result: { paymentHash: OTHER_PAYMENT, preimage: "22".repeat(32) },
        },
      ],
    });
    // Wallet history beyond this connection is never read.
    const listTransactions = vi
      .fn()
      .mockResolvedValue([
        { id: "t-wallet", type: "send", status: "confirmed", timestamp: 1, amount: 5 },
      ]);
    sparkWallet.getUserRequests.mockResolvedValue({
      entities: [
        {
          typename: "LightningSendRequest",
          id: "send-1",
          status: "TRANSFER_COMPLETED",
          encodedInvoice: INVOICE,
          fee: { originalValue: 3, originalUnit: "SATOSHI" },
          paymentPreimage: "cc".repeat(32),
          transfer: { sparkId: "t-send" },
        },
      ],
      pageInfo: { hasNextPage: false },
    });
    const manager = sparkManager({ listTransactions });

    const { transactions } = (await call(manager, "list_transactions", { limit: 10 })) as {
      transactions: Array<Record<string, unknown>>;
    };

    expect(listTransactions).not.toHaveBeenCalled();
    expect(transactions.map((tx) => tx.payment_hash)).toEqual([HASH, OWN_RECEIVE]);
    expect(transactions[0]).toMatchObject({
      type: "outgoing",
      state: "settled",
      invoice: INVOICE,
      amount: 250_000_000,
      fees_paid: 3000,
      preimage: "cc".repeat(32),
      created_at: 1_700_000_200,
    });
    expect(transactions[1]).toMatchObject({
      type: "incoming",
      state: "settled",
      amount: 1_000_000,
      preimage: "dd".repeat(32),
    });
    const serialized = JSON.stringify(transactions);
    expect(serialized).not.toContain("11".repeat(32));
    expect(serialized).not.toContain("22".repeat(32));

    const incoming = (await call(manager, "list_transactions", { type: "incoming" })) as {
      transactions: Array<Record<string, unknown>>;
    };
    expect(incoming.transactions.map((tx) => tx.payment_hash)).toEqual([OWN_RECEIVE]);
  });

  it("does not find another connection's payment or invoice", async () => {
    const OTHER_CLIENT = "03".repeat(32);
    seedStorage({
      [STORAGE_KEYS.NOSTR_DAPP_ACTIVITY]: [
        {
          id: "paid-other",
          type: "nwc_payment_paid",
          createdAt: 1_700_000_300_000,
          clientPubkey: OTHER_CLIENT,
          amountMsat: 5000,
          result: { paymentHash: HASH, preimage: "22".repeat(32) },
        },
      ],
    });
    const manager = sparkManager();
    await expect(call(manager, "lookup_invoice", { payment_hash: HASH })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(sparkWallet.getUserRequests).not.toHaveBeenCalled();

    seedStorage({
      [STORAGE_KEYS.NOSTR_DAPP_ACTIVITY]: [],
      [STORAGE_KEYS.NWC_ISSUED_INVOICES]: [
        {
          clientPubkey: OTHER_CLIENT,
          paymentHash: HASH,
          invoice: INVOICE,
          amountMsat: 250_000_000,
          description: "1 cup coffee",
          createdAt: Math.floor(Date.now() / 1000) - 10,
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          settledAt: Math.floor(Date.now() / 1000) - 5,
          preimage: "33".repeat(32),
        },
      ],
    });
    for (const params of [{ payment_hash: HASH }, { invoice: INVOICE }]) {
      await expect(call(manager, "lookup_invoice", params)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    }
  });

  it("finds its own payment when another connection paid the same hash", async () => {
    seedStorage({
      [STORAGE_KEYS.NOSTR_DAPP_ACTIVITY]: [
        {
          id: "paid-other",
          type: "nwc_payment_paid",
          createdAt: 1_700_000_300_000,
          clientPubkey: "03".repeat(32),
          amountMsat: 5000,
          result: { paymentHash: HASH, preimage: "22".repeat(32) },
        },
        {
          id: "paid-own",
          type: "nwc_payment_paid",
          createdAt: 1_700_000_400_000,
          clientPubkey: CLIENT_PUBKEY,
          amountMsat: 5000,
          result: { paymentHash: HASH, preimage: "44".repeat(32) },
        },
      ],
    });
    const looked = await call(sparkManager(), "lookup_invoice", { payment_hash: HASH });
    expect(looked).toMatchObject({ type: "outgoing", preimage: "44".repeat(32) });
  });

  it("refuses history and balance reads to a connection without readWallet", async () => {
    await approveWebAppOrigin(nwcPermissionScope(CLIENT_PUBKEY), ["sendPayment", "makeInvoice"]);
    const getBtcBalance = vi.fn().mockResolvedValue({ total: 1000 });
    const manager = sparkManager({ getBtcBalance, listTransactions: vi.fn() });
    for (const method of ["get_balance", "list_transactions", "lookup_invoice"]) {
      await expect(call(manager, method, { payment_hash: HASH })).rejects.toMatchObject({
        code: "RESTRICTED",
      });
    }
    expect(getBtcBalance).not.toHaveBeenCalled();
  });
});

describe("Activity: NWC payment over Spark", () => {
  it("folds the NWC row into the Spark row instead of listing both", () => {
    const base = {
      source: "payment",
      asset: "BTC",
      assetTicker: "sats",
      assetPrecision: 0,
      status: "confirmed",
    } as const;
    const items: ActivityItem[] = [
      {
        ...base,
        id: "spark-t-send",
        type: "send",
        amount: "250,003",
        txid: "t-send",
        layer: "Spark",
      },
      {
        ...base,
        id: "nostr-1",
        type: "send",
        amount: "250,000",
        txid: HASH,
        layer: "LN",
        kind: "NWC Payment",
        origin: "Alby",
        paymentHash: HASH,
        fee: 3,
        sparkTransferId: "t-send",
      },
      {
        ...base,
        id: "nostr-2",
        type: "send",
        amount: "10",
        txid: "other",
        layer: "LN",
        kind: "NWC Payment",
      },
    ];

    mergeNwcPaymentsIntoSparkRows(items);

    expect(items.map((item) => item.id)).toEqual(["spark-t-send", "nostr-2"]);
    expect(items[0]).toMatchObject({
      amount: "250,003",
      layer: "Spark",
      kind: "NWC Payment",
      origin: "Alby",
      paymentHash: HASH,
      fee: 3,
    });
  });
});
