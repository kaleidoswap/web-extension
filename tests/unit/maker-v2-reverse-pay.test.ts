/**
 * Paying a reverse swap's hold invoice from this wallet's own Lightning
 * accounts: checked against the swap, started once, never twice while a
 * payment may still be routing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoices = vi.hoisted(() => ({
  decoded: {
    satoshi: 50_000,
    paymentHash: "ab".repeat(32),
    timestamp: Math.floor(Date.now() / 1000),
    expiry: 3600,
  } as { satoshi: number; paymentHash: string; timestamp: number; expiry?: number },
}));

vi.mock("@getalby/lightning-tools", () => ({
  decodeInvoice: () => invoices.decoded,
}));

vi.mock("kaleidoswap", () => ({
  init: vi.fn(async () => undefined),
  SwapClient: class {},
  SwapMasterKey: {},
  SwapScript: {},
}));

import { payMakerV2ReverseSwap } from "@/background/maker-v2-settle";
import {
  getMakerV2SwapRecord,
  listMakerV2Swaps,
  type MakerV2SwapRecord,
} from "@/background/maker-v2";
import type { MiddlewareDeps } from "@/background/middleware";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

import { useSnapshotStorage } from "./helpers/snapshot-storage";
import { clearStorage } from "./setup";

useSnapshotStorage();

(chrome as unknown as { alarms: unknown }).alarms = {
  create: vi.fn(),
  clear: vi.fn(async () => true),
  get: vi.fn(async () => undefined),
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let payment = deferred<{ status: string }>();
const adapters = {
  SPARK: {
    isConnected: () => true,
    sendPayment: vi.fn(() => payment.promise),
    getPaymentStatus: vi.fn(async () => ({ status: "pending" })),
  },
};

const middleware = {
  ensureAdapterConnected: vi.fn(async () => undefined),
  protocolManager: { getAdapter: (protocol: keyof typeof adapters) => adapters[protocol] },
} as unknown as MiddlewareDeps;

function reverse(over: Partial<MakerV2SwapRecord> = {}): MakerV2SwapRecord {
  return {
    id: "rev1",
    kind: "reverse",
    pairId: "BTC/USDT-RGB",
    address: "tb1plock",
    expectedAmount: 38_000_000,
    refundKeyIndex: 4,
    network: "signet",
    invoice: "lntbs500u1demo",
    invoiceAmount: 50_000,
    createdAt: 1,
    preimageHash: "ab".repeat(32),
    status: "swap.created",
    ...over,
  };
}

async function seed(record: MakerV2SwapRecord) {
  await chrome.storage.local.set({ [STORAGE_KEYS.MAKER_V2_SWAPS]: { [record.id]: record } });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  clearStorage();
  payment = deferred();
  adapters.SPARK.sendPayment.mockClear();
  adapters.SPARK.getPaymentStatus.mockReset().mockResolvedValue({ status: "pending" });
  invoices.decoded = {
    satoshi: 50_000,
    paymentHash: "ab".repeat(32),
    timestamp: Math.floor(Date.now() / 1000),
    expiry: 3600,
  };
});

describe("paying a reverse swap from this wallet", () => {
  it("reserves the swap, then starts the payment without waiting for the hold invoice", async () => {
    await seed(reverse());
    await expect(payMakerV2ReverseSwap("rev1", "SPARK", middleware)).resolves.toEqual({
      state: "started",
      protocol: "SPARK",
    });
    expect(adapters.SPARK.sendPayment).toHaveBeenCalledWith({ invoice: "lntbs500u1demo" });
    const record = await getMakerV2SwapRecord("rev1");
    expect(record).toMatchObject({ paymentProtocol: "SPARK" });
    expect(record?.paymentStartedAt).toBeTypeOf("number");
    const [summary] = await listMakerV2Swaps();
    expect(summary).toMatchObject({ paying: true, paymentProtocol: "SPARK" });

    payment.resolve({ status: "confirmed" });
    await flush();
    expect((await getMakerV2SwapRecord("rev1"))?.paymentSettledAt).toBeTypeOf("number");
  });

  it("refuses a second payment while the first may still be routing", async () => {
    await seed(reverse({ paymentProtocol: "SPARK", paymentStartedAt: 5 }));
    await expect(payMakerV2ReverseSwap("rev1", "SPARK", middleware)).rejects.toThrow(
      /Do not pay it twice/,
    );
    expect(adapters.SPARK.sendPayment).not.toHaveBeenCalled();
  });

  it("pays again once the paying account reports the first payment failed", async () => {
    adapters.SPARK.getPaymentStatus.mockResolvedValue({ status: "failed" });
    await seed(reverse({ paymentProtocol: "SPARK", paymentStartedAt: 5 }));
    await payMakerV2ReverseSwap("rev1", "SPARK", middleware);
    expect(adapters.SPARK.getPaymentStatus).toHaveBeenCalledWith("ab".repeat(32));
    expect(adapters.SPARK.sendPayment).toHaveBeenCalledTimes(1);
    expect((await getMakerV2SwapRecord("rev1"))?.paymentStartedAt).not.toBe(5);
  });

  it("records an ambiguous payment error without clearing the reservation", async () => {
    await seed(reverse());
    await payMakerV2ReverseSwap("rev1", "SPARK", middleware);
    payment.reject(new Error("timeout"));
    await flush();
    const record = await getMakerV2SwapRecord("rev1");
    expect(record?.lastError).toMatch(/timeout/);
    expect(record?.paymentStartedAt).toBeTypeOf("number");
  });

  it("refuses an invoice that is not the swap's", async () => {
    invoices.decoded = { ...invoices.decoded, paymentHash: "cd".repeat(32) };
    await seed(reverse());
    await expect(payMakerV2ReverseSwap("rev1", "SPARK", middleware)).rejects.toThrow(/preimage/);
    invoices.decoded = { ...invoices.decoded, paymentHash: "ab".repeat(32), satoshi: 60_000 };
    await expect(payMakerV2ReverseSwap("rev1", "SPARK", middleware)).rejects.toThrow(/amount/);
    expect(adapters.SPARK.sendPayment).not.toHaveBeenCalled();
  });

  it("refuses an expired invoice and a swap the maker gave up", async () => {
    invoices.decoded = { ...invoices.decoded, timestamp: 1_000, expiry: 60 };
    await seed(reverse());
    await expect(payMakerV2ReverseSwap("rev1", "SPARK", middleware)).rejects.toThrow(/expired/);
    await seed(reverse({ status: "swap.expired" }));
    await expect(payMakerV2ReverseSwap("rev1", "SPARK", middleware)).rejects.toThrow(/gave swap/);
    expect(adapters.SPARK.sendPayment).not.toHaveBeenCalled();
  });

  it("refuses an account that cannot pay Lightning", async () => {
    await seed(reverse());
    await expect(payMakerV2ReverseSwap("rev1", "LIQUID" as never, middleware)).rejects.toThrow(
      /cannot pay a Lightning invoice/,
    );
  });
});

describe("paying a reverse swap from the external NWC/LND wallet", () => {
  const external = {
    payInvoice: vi.fn(async (_request: { bolt11: string; requestId: string }) => ({
      status: "pending",
    })),
    lookupPayment: vi.fn(async (_request: { paymentHash: string }) => ({ status: "pending" })),
  };
  const getExternal = async () => external;

  beforeEach(() => {
    external.payInvoice.mockClear();
    external.lookupPayment.mockReset().mockResolvedValue({ status: "pending" });
  });

  it("pays through the selected wallet with one request id per attempt", async () => {
    await seed(reverse());
    await expect(
      payMakerV2ReverseSwap("rev1", "EXTERNAL_LN", middleware, getExternal),
    ).resolves.toEqual({
      state: "started",
      protocol: "EXTERNAL_LN",
    });
    const record = await getMakerV2SwapRecord("rev1");
    expect(external.payInvoice).toHaveBeenCalledWith({
      bolt11: "lntbs500u1demo",
      requestId: `maker-v2:rev1:${record?.paymentStartedAt}`,
    });
    expect(record?.paymentProtocol).toBe("EXTERNAL_LN");
  });

  it("asks the external wallet whether the first attempt failed before paying again", async () => {
    await seed(reverse({ paymentProtocol: "EXTERNAL_LN", paymentStartedAt: 5 }));
    await expect(
      payMakerV2ReverseSwap("rev1", "EXTERNAL_LN", middleware, getExternal),
    ).rejects.toThrow(/Do not pay it twice/);
    external.lookupPayment.mockResolvedValue({ status: "failed" });
    await payMakerV2ReverseSwap("rev1", "EXTERNAL_LN", middleware, getExternal);
    expect(external.lookupPayment).toHaveBeenCalledWith({ paymentHash: "ab".repeat(32) });
    expect(external.payInvoice).toHaveBeenCalledTimes(1);
  });

  it("pays again when the external wallet never saw the first attempt", async () => {
    external.lookupPayment.mockResolvedValue({ status: "not-found" });
    await seed(reverse({ paymentProtocol: "EXTERNAL_LN", paymentStartedAt: 5 }));
    await payMakerV2ReverseSwap("rev1", "EXTERNAL_LN", middleware, getExternal);
    expect(external.payInvoice).toHaveBeenCalledTimes(1);
  });

  it("treats an NWC wallet that does not know the payment as never paid", async () => {
    external.lookupPayment.mockRejectedValue(
      Object.assign(new Error("not found"), { code: "PAYMENT_NOT_FOUND" }),
    );
    await seed(reverse({ paymentProtocol: "EXTERNAL_LN", paymentStartedAt: 5 }));
    await payMakerV2ReverseSwap("rev1", "EXTERNAL_LN", middleware, getExternal);
    expect(external.payInvoice).toHaveBeenCalledTimes(1);
  });

  it("still refuses when the lookup fails for another reason", async () => {
    external.lookupPayment.mockRejectedValue(
      Object.assign(new Error("relay down"), { code: "PROVIDER_UNAVAILABLE" }),
    );
    await seed(reverse({ paymentProtocol: "EXTERNAL_LN", paymentStartedAt: 5 }));
    await expect(
      payMakerV2ReverseSwap("rev1", "EXTERNAL_LN", middleware, getExternal),
    ).rejects.toThrow(/Do not pay it twice/);
  });

  it("refuses when no external wallet is available", async () => {
    await seed(reverse());
    await expect(payMakerV2ReverseSwap("rev1", "EXTERNAL_LN", middleware)).rejects.toThrow(
      /No external Lightning wallet/,
    );
  });
});

describe("paying a USDT-RGB reverse swap from Arkade through Intents", () => {
  const arkade = {
    quote: vi.fn(async (_invoice: string) => ({
      rfqId: "rfq1",
      fundAmountSats: 50_500,
      invoiceAmountSats: 50_000,
    })),
    fund: vi.fn(async (_rfqId: string) => ({ fundingTxid: "ark1" })),
    outcome: vi.fn(
      async (_paymentHash: string): Promise<"succeeded" | "failed" | "pending"> => "pending",
    ),
  };
  const getArkade = async () => arkade;

  beforeEach(() => {
    arkade.quote.mockClear();
    arkade.fund.mockClear();
    arkade.outcome.mockReset().mockResolvedValue("pending");
  });

  it("quotes the hold invoice on the corridor and funds the quoted lockup", async () => {
    await seed(reverse());
    await expect(
      payMakerV2ReverseSwap("rev1", "ARKADE", middleware, undefined, getArkade),
    ).resolves.toEqual({ state: "started", protocol: "ARKADE" });
    await flush();
    expect(arkade.quote).toHaveBeenCalledWith("lntbs500u1demo");
    expect(arkade.fund).toHaveBeenCalledWith("rfq1");
    const record = await getMakerV2SwapRecord("rev1");
    expect(record).toMatchObject({ paymentProtocol: "ARKADE" });
    expect(record?.paymentSettledAt).toBeUndefined();
    expect(record?.lastError).toBeUndefined();
  });

  it("never funds a quote whose spread is out of bounds", async () => {
    arkade.quote.mockResolvedValueOnce({
      rfqId: "rfq1",
      fundAmountSats: 90_000,
      invoiceAmountSats: 50_000,
    });
    await seed(reverse());
    await payMakerV2ReverseSwap("rev1", "ARKADE", middleware, undefined, getArkade);
    await flush();
    expect(arkade.fund).not.toHaveBeenCalled();
    expect((await getMakerV2SwapRecord("rev1"))?.lastError).toMatch(/Refusing/);
  });

  it("pays only a USDT-RGB swap", async () => {
    await seed(reverse({ pairId: "BTC/BTC" }));
    await expect(
      payMakerV2ReverseSwap("rev1", "ARKADE", middleware, undefined, getArkade),
    ).rejects.toThrow(/USDT-RGB/);
    expect(arkade.quote).not.toHaveBeenCalled();
  });

  it("pays again only once the corridor send moved nothing or was refunded", async () => {
    await seed(reverse({ paymentProtocol: "ARKADE", paymentStartedAt: 5 }));
    await expect(
      payMakerV2ReverseSwap("rev1", "ARKADE", middleware, undefined, getArkade),
    ).rejects.toThrow(/Do not pay it twice/);
    arkade.outcome.mockResolvedValue("failed");
    await payMakerV2ReverseSwap("rev1", "ARKADE", middleware, undefined, getArkade);
    expect(arkade.outcome).toHaveBeenCalledWith("ab".repeat(32));
    expect(arkade.quote).toHaveBeenCalledTimes(1);
  });

  it("refuses when Arkade is not available", async () => {
    await seed(reverse());
    await expect(payMakerV2ReverseSwap("rev1", "ARKADE", middleware)).rejects.toThrow(
      /Arkade is not available/,
    );
  });
});
