import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage, seedStorage } from "./setup";
const wallet = vi.hoisted(() => ({ getUserRequests: vi.fn(), getLightningSendRequest: vi.fn() }));
vi.mock("@/protocols/spark/client-manager", () => ({
  sparkClientManager: { getWallet: () => wallet },
}));
import {
  issueNwcInvoice,
  getNwcIssuedInvoices,
  updateNwcIssuedInvoices,
} from "@/protocols/nostr/nwc-invoices";
import { listSparkLightningRequests } from "@/protocols/nostr/nwc-spark";
import { resolveNwcPaymentResult, lookupNwcInvoice } from "@/protocols/nostr/nwc-history";
import type { IProtocolAdapter } from "@/protocols/base/IProtocolAdapter";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
const adapter = { protocolName: "SPARK" } as unknown as IProtocolAdapter;
const now = () => Math.floor(Date.now() / 1000);
const invoice = (id: number) => ({
  paymentHash: String(id),
  invoice: `invoice-${id}`,
  amountMsat: 1000,
  description: "",
  createdAt: now() - 1,
  expiresAt: now() + 3600,
});
const issue = (id: number, client = "client") => issueNwcInvoice(client, async () => invoice(id));
beforeEach(() => {
  clearStorage();
  vi.clearAllMocks();
  wallet.getUserRequests.mockReset();
  wallet.getLightningSendRequest.mockReset();
});
describe("NWC history safety", () => {
  it("serializes concurrent inserts and settlement patches", async () => {
    await Promise.all([issue(1), issue(2)]);
    await Promise.all([issue(3), updateNwcIssuedInvoices(new Map([["1", { settledAt: 10 }]]))]);
    const records = await getNwcIssuedInvoices();
    expect(records).toHaveLength(3);
    expect(records.find((r) => r.paymentHash === "1")?.settledAt).toBe(10);
  });
  it("reserves the per-client slots before concurrently creating invoices", async () => {
    const create = vi.fn().mockImplementation(async () => invoice(create.mock.calls.length));
    const results = await Promise.allSettled(
      Array.from({ length: 26 }, () => issueNwcInvoice("client", create)),
    );
    expect(create).toHaveBeenCalledTimes(25);
    expect(results.filter((result) => result.status === "rejected")).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ code: "RATE_LIMITED" }) }),
    ]);
    await expect(issue(26, "other-client")).resolves.toMatchObject({ paymentHash: "26" });
    expect(await getNwcIssuedInvoices()).toHaveLength(26);
  });
  it("rejects new invoices when the wallet is at capacity across clients", async () => {
    await Promise.all(Array.from({ length: 100 }, (_, i) => issue(i, `client-${i % 5}`)));
    const create = vi.fn();
    await expect(issueNwcInvoice("new-client", create)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(create).not.toHaveBeenCalled();
    expect(await getNwcIssuedInvoices()).toHaveLength(100);
  });
  it("retains an expired invoice's slot through grace and frees it afterwards", async () => {
    const timestamp = now();
    seedStorage({
      [STORAGE_KEYS.NWC_ISSUED_INVOICES]: Array.from({ length: 25 }, (_, i) => ({
        ...invoice(i),
        clientPubkey: "client",
        expiresAt: i === 0 ? timestamp - 60 : timestamp + 3600,
      })),
    });
    await expect(issue(25)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const clock = vi.spyOn(Date, "now").mockReturnValue((timestamp + 3600) * 1000);
    try {
      await expect(issue(25)).resolves.toMatchObject({ paymentHash: "25" });
      expect(await getNwcIssuedInvoices()).toHaveLength(26);
    } finally {
      clock.mockRestore();
    }
  });
  it("releases a slot when creating an invoice fails", async () => {
    await Promise.all(Array.from({ length: 24 }, (_, i) => issue(i)));
    await expect(
      issueNwcInvoice("client", async () => {
        throw new Error("Adapter failed");
      }),
    ).rejects.toThrow("Adapter failed");
    await expect(issue(24)).resolves.toMatchObject({ paymentHash: "24" });
  });
  it("compacts over-cap and oversized records from legacy storage on read", async () => {
    const timestamp = now();
    seedStorage({
      [STORAGE_KEYS.NWC_ISSUED_INVOICES]: [
        { ...invoice(400), description: "a".repeat(8192) },
        ...Array.from({ length: 105 }, (_, i) => invoice(i)),
        ...Array.from({ length: 205 }, (_, i) => ({
          ...invoice(i + 105),
          expiresAt: timestamp - 7200,
        })),
      ],
    });
    const retained = await getNwcIssuedInvoices();
    expect(retained).toHaveLength(300);
    expect(retained.map((entry) => entry.paymentHash)).toEqual([
      ...Array.from({ length: 100 }, (_, i) => String(i)),
      ...Array.from({ length: 200 }, (_, i) => String(i + 105)),
    ]);
    expect(
      (await chrome.storage.local.get(STORAGE_KEYS.NWC_ISSUED_INVOICES))[
        STORAGE_KEYS.NWC_ISSUED_INVOICES
      ],
    ).toEqual(retained);
  });
  it("does not interpret an unavailable invoice status as expiry", async () => {
    await issueNwcInvoice("client", async () => ({ ...invoice(1), expiresAt: now() - 1 }));
    wallet.getUserRequests.mockResolvedValue({ entities: [], pageInfo: { hasNextPage: false } });
    await expect(
      lookupNwcInvoice({ adapter, params: { payment_hash: "1" }, clientPubkey: "client" }),
    ).rejects.toThrow("status unavailable");
  });
  it("retains a settled invoice ahead of newer expired unpaid records", async () => {
    const timestamp = now();
    seedStorage({
      [STORAGE_KEYS.NWC_ISSUED_INVOICES]: [
        ...Array.from({ length: 200 }, (_, i) => ({ ...invoice(i), expiresAt: timestamp - 7200 })),
        { ...invoice(300), settledAt: timestamp - 10800 },
      ],
    });
    const retained = await getNwcIssuedInvoices();
    expect(retained).toHaveLength(200);
    expect(retained.at(-1)?.paymentHash).toBe("300");
  });
  it("prevents one noisy client from evicting another client's settled invoices", async () => {
    const timestamp = now();
    seedStorage({
      [STORAGE_KEYS.NWC_ISSUED_INVOICES]: [
        ...Array.from({ length: 220 }, (_, i) => ({
          ...invoice(i),
          clientPubkey: "noisy-client",
          expiresAt: timestamp - 7200,
        })),
        {
          ...invoice(999),
          clientPubkey: "victim-client",
          settledAt: timestamp - 10800,
        },
      ],
    });
    const retained = await getNwcIssuedInvoices();
    expect(retained.some((entry) => entry.paymentHash === "999")).toBe(true);
    expect(retained.filter((entry) => entry.clientPubkey === "noisy-client")).toHaveLength(50);
  });
  it("reads beyond the old two-page cap", async () => {
    wallet.getUserRequests
      .mockResolvedValueOnce({ entities: [], pageInfo: { hasNextPage: true, endCursor: "a" } })
      .mockResolvedValueOnce({ entities: [], pageInfo: { hasNextPage: true, endCursor: "b" } })
      .mockResolvedValueOnce({
        entities: [
          {
            typename: "LightningReceiveRequest",
            id: "old",
            invoice: { encodedInvoice: "old-invoice" },
          },
        ],
        pageInfo: { hasNextPage: false },
      });
    expect(await listSparkLightningRequests()).toHaveLength(1);
    expect(wallet.getUserRequests).toHaveBeenCalledTimes(3);
  });
  it("rejects incomplete pagination rather than returning partial history", async () => {
    wallet.getUserRequests.mockResolvedValue({
      entities: [],
      pageInfo: { hasNextPage: true, endCursor: "same" },
    });
    await expect(listSparkLightningRequests()).rejects.toThrow("did not advance");
  });
  it("never acknowledges a Spark payment without settlement proof", async () => {
    wallet.getLightningSendRequest.mockResolvedValue(null);
    await expect(
      resolveNwcPaymentResult(
        { paymentHash: "SparkLightningSendRequest:id" },
        "invoice",
        "aa".repeat(32),
      ),
    ).rejects.toMatchObject({ code: "OTHER" });
  });
  it("uses an explicitly zero Spark fee when the payment settles", async () => {
    wallet.getLightningSendRequest.mockResolvedValue({
      status: "LIGHTNING_PAYMENT_SUCCEEDED",
      paymentPreimage: "aa".repeat(32),
      fee: { originalValue: 0, originalUnit: "SATOSHI" },
    });
    await expect(
      resolveNwcPaymentResult(
        { paymentHash: "SparkLightningSendRequest:id", status: "pending" },
        "invoice",
        "bb".repeat(32),
      ),
    ).resolves.toMatchObject({ settled: true, feesPaidMsat: 0 });
  });
  it("keeps the hash used to authorize a payment when local decoding fails", async () => {
    wallet.getLightningSendRequest.mockResolvedValue({
      id: "id",
      status: "LIGHTNING_PAYMENT_SUCCEEDED",
      paymentPreimage: "bb".repeat(32),
    });
    expect(
      (
        await resolveNwcPaymentResult(
          { paymentHash: "SparkLightningSendRequest:id" },
          "unparseable",
          "aa".repeat(32),
        )
      ).paymentHash,
    ).toBe("aa".repeat(32));
  });
});
