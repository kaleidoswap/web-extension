import { NwcLightningPayments } from "@kaleidoswap/wallet-engine/lightning/nwc";
import { beforeEach, describe, expect, it, vi } from "vitest";

const credentialHarness = vi.hoisted(() => ({
  save: vi.fn(),
  load: vi.fn(),
  clear: vi.fn(),
}));

vi.mock("@/lib/wallet/credential-store", () => ({
  saveEncryptedLightningNwcUri: credentialHarness.save,
  loadDecryptedLightningNwcUri: credentialHarness.load,
  clearEncryptedLightningNwcUri: credentialHarness.clear,
}));

import { LightningNwcService } from "@/background/lightning-nwc";
import {
  LIGHTNING_TEST_PAYMENT_HASH,
  LIGHTNING_TEST_PREIMAGE,
  lightningBolt11Fixture,
} from "./fixtures/lightning-bolt11";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const URI = `nostr+walletconnect://${"11".repeat(32)}?relay=${encodeURIComponent("wss://relay.invalid")}&secret=${"22".repeat(32)}`;
const NOW = 1_700_000_100;
const MAX_SAFE_SATS_FOR_MSAT = Math.floor(Number.MAX_SAFE_INTEGER / 1000);

function provider(overrides: Record<string, unknown> = {}) {
  return {
    getInfo: vi.fn(async () => ({
      network: "regtest",
      methods: [
        "get_info",
        "get_balance",
        "make_invoice",
        "pay_invoice",
        "lookup_invoice",
        "list_transactions",
      ],
    })),
    makeInvoice: vi.fn(),
    payInvoice: vi.fn(),
    lookupInvoice: vi.fn(),
    listTransactions: vi.fn(),
    close: vi.fn(),
    ...overrides,
  };
}

function connection(raw = provider()) {
  const payments = new NwcLightningPayments({
    connectionUri: URI,
    clientFactory: () => raw,
    nowUnixSeconds: () => NOW,
  });
  return {
    getNetwork: () => payments.getNetwork(),
    getCapabilities: () => payments.getCapabilities(),
    createInvoice: (request: Parameters<NwcLightningPayments["createInvoice"]>[0]) =>
      payments.createInvoice(request),
    payInvoice: (request: Parameters<NwcLightningPayments["payInvoice"]>[0]) =>
      payments.payInvoice(request),
    lookupInvoice: (request: Parameters<NwcLightningPayments["lookupInvoice"]>[0]) =>
      payments.lookupInvoice(request),
    lookupPayment: (request: Parameters<NwcLightningPayments["lookupPayment"]>[0]) =>
      payments.lookupPayment(request),
    getBalanceMsat: vi.fn(async () => "1234567"),
    listTransactionReferences: vi.fn(async () => ({
      complete: true,
      references: [
        { direction: "incoming" as const, paymentHash: LIGHTNING_TEST_PAYMENT_HASH },
        { direction: "outgoing" as const, paymentHash: LIGHTNING_TEST_PAYMENT_HASH },
      ],
    })),
    close: () => payments.close(),
  };
}

async function connectedService(raw = provider()) {
  const managedConnection = connection(raw);
  const service = new LightningNwcService({
    connectionFactory: () => managedConnection,
    nowUnixSeconds: () => NOW,
  });
  await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });
  return { service, managedConnection, raw };
}

describe("LightningNwcService operations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    credentialHarness.save.mockResolvedValue(undefined);
    credentialHarness.load.mockResolvedValue("");
    credentialHarness.clear.mockResolvedValue(undefined);
  });

  it("requires a connected service and exposes an exact validated balance", async () => {
    const disconnected = new LightningNwcService({
      connectionFactory: () => connection(),
    });
    await expect(disconnected.getBalance()).rejects.toMatchObject({ code: "NOT_CONNECTED" });

    const { service, managedConnection } = await connectedService();
    await expect(service.getBalance()).resolves.toEqual({
      balanceMsat: "1234567",
      balanceSats: "1234.567",
    });
    expect(managedConnection.getBalanceMsat).toHaveBeenCalledOnce();
  });

  it("converts positive safe-integer sats to exact msat for invoice creation", async () => {
    const invoice = lightningBolt11Fixture();
    const raw = provider({
      makeInvoice: vi.fn(async () => ({
        type: "incoming",
        state: "pending",
        invoice,
        payment_hash: LIGHTNING_TEST_PAYMENT_HASH,
        amount: 1_000,
      })),
    });
    const { service } = await connectedService(raw);

    await expect(
      service.createInvoice({
        amountSats: 1,
        description: "deposit",
        expirySeconds: 600,
        requestId: "invoice-1",
      }),
    ).resolves.toMatchObject({
      bolt11: invoice,
      paymentHash: LIGHTNING_TEST_PAYMENT_HASH,
      amountMsat: "1000",
      amountSats: "1",
      status: "unpaid",
    });
    expect(raw.makeInvoice).toHaveBeenCalledWith({
      amount: 1_000,
      description: "deposit",
      expiry: 600,
    });

    for (const amountSats of [0, -1, 1.5, MAX_SAFE_SATS_FOR_MSAT + 1]) {
      await expect(
        service.createInvoice({ amountSats, requestId: `bad-${amountSats}` }),
      ).rejects.toMatchObject({ code: "INVALID_AMOUNT" });
    }
    expect(raw.makeInvoice).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed, amountless, wrong-network, expired, and mismatched invoices before payment", async () => {
    const raw = provider();
    const { service } = await connectedService(raw);

    const rejected = [
      { bolt11: "not-a-bolt11", amountSats: 1, requestId: "malformed" },
      { bolt11: lightningBolt11Fixture({ hrp: "lnbcrt" }), amountSats: 2, requestId: "amountless" },
      { bolt11: lightningBolt11Fixture({ hrp: "lnbc10n" }), amountSats: 1, requestId: "network" },
      {
        bolt11: lightningBolt11Fixture({ timestamp: NOW - 100, expirySeconds: 1 }),
        amountSats: 1,
        requestId: "expired",
      },
      { bolt11: lightningBolt11Fixture(), amountSats: 2, requestId: "mismatch" },
    ];
    for (const request of rejected) await expect(service.payInvoice(request)).rejects.toBeTruthy();
    expect(raw.payInvoice).not.toHaveBeenCalled();
  });

  it("deduplicates a payment, strips its preimage, and makes ambiguity non-retryable", async () => {
    const invoice = lightningBolt11Fixture();
    let finish!: () => void;
    const raw = provider({
      payInvoice: vi.fn(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ preimage: LIGHTNING_TEST_PREIMAGE, fees_paid: 7 });
          }),
      ),
    });
    const { service } = await connectedService(raw);
    const request = { bolt11: invoice, amountSats: 1, requestId: "payment-once" };
    const first = service.payInvoice(request);
    const duplicate = service.payInvoice(request);
    await vi.waitFor(() => expect(raw.payInvoice).toHaveBeenCalledOnce());
    finish();

    const [firstResult, duplicateResult] = await Promise.all([first, duplicate]);
    expect(firstResult).toEqual({
      paymentHash: LIGHTNING_TEST_PAYMENT_HASH,
      amountMsat: "1000",
      amountSats: "1",
      feeMsat: "7",
      feeSats: "0.007",
      status: "succeeded",
      settledAtUnixSeconds: NOW,
    });
    expect(duplicateResult).toEqual(firstResult);
    expect(JSON.stringify(firstResult)).not.toContain(LIGHTNING_TEST_PREIMAGE);
    await expect(service.payInvoice(request)).resolves.toEqual(firstResult);
    expect(raw.payInvoice).toHaveBeenCalledOnce();

    const ambiguousRaw = provider({
      payInvoice: vi.fn(async () => {
        throw Object.assign(new Error(`raw-provider-body ${URI} ${LIGHTNING_TEST_PREIMAGE}`), {
          code: "OTHER",
        });
      }),
    });
    const { service: ambiguousService } = await connectedService(ambiguousRaw);
    const ambiguousRequest = { bolt11: invoice, amountSats: 1, requestId: "ambiguous" };
    const firstError = await ambiguousService.payInvoice(ambiguousRequest).catch((error) => error);
    expect(firstError).toMatchObject({
      code: "PAYMENT_AMBIGUOUS",
      ambiguous: true,
      retryable: false,
    });
    expect(JSON.stringify(firstError)).not.toContain("raw-provider-body");
    expect(JSON.stringify(firstError)).not.toContain(LIGHTNING_TEST_PREIMAGE);
    await expect(ambiguousService.payInvoice(ambiguousRequest)).rejects.toMatchObject({
      code: "PAYMENT_AMBIGUOUS",
      ambiguous: true,
      retryable: false,
    });
    expect(ambiguousRaw.payInvoice).toHaveBeenCalledOnce();
  });

  it("never evicts an in-flight payment idempotency record at the soft cache bound", async () => {
    const invoice = lightningBolt11Fixture();
    let finishFirst!: () => void;
    const raw = provider({
      payInvoice: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishFirst = () => resolve({ preimage: LIGHTNING_TEST_PREIMAGE });
            }),
        )
        .mockResolvedValue({ preimage: LIGHTNING_TEST_PREIMAGE }),
    });
    const { service } = await connectedService(raw);
    const firstRequest = { bolt11: invoice, amountSats: 1, requestId: "payment-pending-0" };
    const first = service.payInvoice(firstRequest);
    await vi.waitFor(() => expect(raw.payInvoice).toHaveBeenCalledOnce());

    for (let index = 1; index <= 100; index += 1) {
      await service.payInvoice({
        bolt11: invoice,
        amountSats: 1,
        requestId: `payment-pending-${index}`,
      });
    }

    const duplicate = service.payInvoice(firstRequest);
    expect(raw.payInvoice).toHaveBeenCalledTimes(101);
    finishFirst();
    await expect(Promise.all([first, duplicate])).resolves.toHaveLength(2);
    expect(raw.payInvoice).toHaveBeenCalledTimes(101);
  }, 30_000);

  it("retains recent completed payment idempotency records beyond the soft cache bound", async () => {
    const invoice = lightningBolt11Fixture();
    const raw = provider({
      payInvoice: vi.fn(async () => ({ preimage: LIGHTNING_TEST_PREIMAGE })),
    });
    const { service } = await connectedService(raw);
    const firstRequest = { bolt11: invoice, amountSats: 1, requestId: "payment-complete-0" };
    const firstResult = await service.payInvoice(firstRequest);

    for (let index = 1; index <= 100; index += 1) {
      await service.payInvoice({
        bolt11: invoice,
        amountSats: 1,
        requestId: `payment-complete-${index}`,
      });
    }

    await expect(service.payInvoice(firstRequest)).resolves.toEqual(firstResult);
    expect(raw.payInvoice).toHaveBeenCalledTimes(101);
  }, 30_000);

  it("fails closed when disconnect races a dispatched payment", async () => {
    const invoice = lightningBolt11Fixture();
    let finish!: () => void;
    const raw = provider({
      payInvoice: vi.fn(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ preimage: LIGHTNING_TEST_PREIMAGE });
          }),
      ),
    });
    const { service } = await connectedService(raw);
    const paying = service.payInvoice({
      bolt11: invoice,
      amountSats: 1,
      requestId: "disconnect-race",
    });
    await vi.waitFor(() => expect(raw.payInvoice).toHaveBeenCalledOnce());
    const disconnecting = service.disconnect({ forget: false });
    finish();

    await expect(paying).rejects.toMatchObject({
      code: "PAYMENT_AMBIGUOUS",
      ambiguous: true,
      retryable: false,
    });
    await expect(disconnecting).resolves.toMatchObject({ connected: false });
  });

  it("keeps lookups preimage-free, exposes outgoing history preimages, and strips BOLT11 secrets", async () => {
    const invoice = lightningBolt11Fixture();
    const raw = provider({
      lookupInvoice: vi
        .fn()
        .mockResolvedValueOnce({
          type: "incoming",
          state: "settled",
          invoice,
          payment_hash: LIGHTNING_TEST_PAYMENT_HASH,
          amount: 1_000,
          description: "deposit\u0000provider-body",
          settled_at: NOW,
        })
        .mockResolvedValueOnce({
          type: "outgoing",
          state: "settled",
          invoice,
          payment_hash: LIGHTNING_TEST_PAYMENT_HASH,
          amount: 1_000,
          fees_paid: 3,
          preimage: LIGHTNING_TEST_PREIMAGE,
          settled_at: NOW,
        })
        .mockResolvedValueOnce({
          type: "incoming",
          state: "settled",
          invoice,
          payment_hash: LIGHTNING_TEST_PAYMENT_HASH,
          amount: 1_000,
          settled_at: NOW,
        })
        .mockResolvedValueOnce({
          type: "outgoing",
          state: "settled",
          invoice,
          payment_hash: LIGHTNING_TEST_PAYMENT_HASH,
          amount: 1_000,
          preimage: LIGHTNING_TEST_PREIMAGE,
          settled_at: NOW,
        }),
    });
    const { service } = await connectedService(raw);

    const incoming = await service.lookupInvoice({ paymentHash: LIGHTNING_TEST_PAYMENT_HASH });
    const outgoing = await service.lookupPayment({ paymentHash: LIGHTNING_TEST_PAYMENT_HASH });
    const history = await service.listHistory({ limit: 10 });

    expect(incoming).not.toHaveProperty("bolt11");
    expect(outgoing).not.toHaveProperty("preimage");
    expect(history).toMatchObject({
      supported: true,
      items: [
        { direction: "incoming" },
        { direction: "outgoing", preimage: LIGHTNING_TEST_PREIMAGE },
      ],
    });
    expect(history.items[0]).not.toHaveProperty("preimage");
    const wire = JSON.stringify({ incoming, outgoing, history });
    expect(wire).not.toContain(invoice);
    expect(JSON.stringify({ incoming, outgoing })).not.toContain(LIGHTNING_TEST_PREIMAGE);
    expect(wire).not.toContain("\u0000");
  });

  it("omits a provider preimage that does not prove this payment", async () => {
    const raw = provider({
      lookupInvoice: vi.fn().mockResolvedValue({
        type: "outgoing",
        state: "settled",
        invoice: lightningBolt11Fixture(),
        payment_hash: LIGHTNING_TEST_PAYMENT_HASH,
        amount: 1000,
        preimage: "ff".repeat(32),
        settled_at: NOW,
      }),
    });
    const { service } = await connectedService(raw);
    const history = await service.listHistory({ limit: 10 });
    for (const item of history.items) expect(item).not.toHaveProperty("preimage");
  });

  it("marks enumerated history partial when one referenced transaction cannot be read", async () => {
    const managedConnection = connection();
    managedConnection.lookupInvoice = vi.fn(async () => {
      throw new Error("provider lookup unavailable");
    });
    managedConnection.lookupPayment = vi.fn(async () => ({
      paymentHash: LIGHTNING_TEST_PAYMENT_HASH,
      amountMsat: "1000",
      feeMsat: "0",
      status: "succeeded" as const,
      settledAtUnixSeconds: NOW,
    }));
    const service = new LightningNwcService({
      connectionFactory: () => managedConnection,
      nowUnixSeconds: () => NOW,
    });
    await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });

    await expect(service.listHistory({ limit: 10 })).resolves.toMatchObject({
      supported: true,
      complete: false,
      items: [{ direction: "outgoing", paymentHash: LIGHTNING_TEST_PAYMENT_HASH }],
    });
  });

  it("marks history partial when the provider list contains an unusable reference", async () => {
    const managedConnection = connection();
    managedConnection.listTransactionReferences = vi.fn(async () => ({
      complete: false,
      references: [],
    }));
    const service = new LightningNwcService({
      connectionFactory: () => managedConnection,
      nowUnixSeconds: () => NOW,
    });
    await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });

    await expect(service.listHistory({ limit: 10 })).resolves.toEqual({
      supported: true,
      complete: false,
      items: [],
    });
  });
});
