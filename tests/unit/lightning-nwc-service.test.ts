import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  construct: vi.fn(),
  getNetwork: vi.fn(),
  getCapabilities: vi.fn(),
  close: vi.fn(),
  save: vi.fn(),
  load: vi.fn(),
  clear: vi.fn(),
  rawConstruct: vi.fn(),
  rawGetBalance: vi.fn(),
  rawLookupInvoice: vi.fn(),
  rawListTransactions: vi.fn(),
}));

vi.mock("kaleido-sdk/nwc", () => ({
  NWCClient: class {
    constructor(connectionUri: string, options: unknown) {
      harness.rawConstruct(connectionUri, options);
    }
    getBalance = harness.rawGetBalance;
    lookupInvoice = harness.rawLookupInvoice;
    listTransactions = harness.rawListTransactions;
  },
}));

vi.mock("@kaleidoswap/wallet-engine/lightning/nwc", () => ({
  NwcLightningPayments: class {
    constructor(options: unknown) {
      harness.construct(options);
    }
    getNetwork = harness.getNetwork;
    getCapabilities = harness.getCapabilities;
    close = harness.close;
  },
}));

vi.mock("@/lib/wallet/credential-store", () => ({
  saveEncryptedLightningNwcUri: harness.save,
  loadDecryptedLightningNwcUri: harness.load,
  clearEncryptedLightningNwcUri: harness.clear,
}));

import { LightningNwcService } from "@/background/lightning-nwc";
import { lightningBolt11Fixture } from "./fixtures/lightning-bolt11";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const URI = `nostr+walletconnect://${"11".repeat(32)}?relay=${encodeURIComponent("wss://relay.example")}&secret=${"22".repeat(32)}`;

describe("LightningNwcService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.getNetwork.mockResolvedValue({ chain: "bitcoin", networkId: "regtest" });
    harness.getCapabilities.mockResolvedValue({
      createInvoice: true,
      payInvoice: true,
      lookupInvoice: false,
      lookupPayment: false,
    });
    harness.save.mockResolvedValue(undefined);
    harness.load.mockResolvedValue("");
    harness.clear.mockResolvedValue(undefined);
  });

  it("constructs the wallet-engine NWC adapter and exposes only sanitized connected status", async () => {
    const service = new LightningNwcService();

    const status = await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });

    expect(harness.construct).toHaveBeenCalledOnce();
    expect(harness.construct).toHaveBeenCalledWith({
      connectionUri: URI,
      requestTimeoutMs: 30_000,
      clientFactory: expect.any(Function),
    });
    expect(harness.rawConstruct).toHaveBeenCalledWith(URI, { timeoutMs: 30_000 });
    expect(harness.getNetwork).toHaveBeenCalledOnce();
    expect(harness.getCapabilities).toHaveBeenCalledOnce();
    expect(harness.save).toHaveBeenCalledWith(URI, MNEMONIC);
    expect(status).toEqual({
      configured: true,
      connected: true,
      network: "regtest",
      capabilities: ["createInvoice", "payInvoice"],
    });
    expect(JSON.stringify(status)).not.toContain("relay.example");
    expect(JSON.stringify(status)).not.toContain("secret");
    expect(service.getStatus()).toEqual(status);
  });

  it("accepts a NIP-47 incoming lookup that omits the optional BOLT11 invoice", async () => {
    const paymentHash = "33".repeat(32);
    harness.rawLookupInvoice.mockResolvedValueOnce({
      type: "incoming",
      state: "settled",
      payment_hash: paymentHash,
      amount: 21_000,
      description: "deposit",
      created_at: 1_700_000_000,
      expires_at: 1_700_003_600,
      settled_at: 1_700_000_100,
    });
    const service = new LightningNwcService();
    await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });

    await expect(service.lookupInvoice({ paymentHash })).resolves.toEqual({
      paymentHash,
      amountMsat: "21000",
      amountSats: "21",
      description: "deposit",
      status: "paid",
      createdAtUnixSeconds: 1_700_000_000,
      expiresAtUnixSeconds: 1_700_003_600,
      settledAtUnixSeconds: 1_700_000_100,
    });
    expect(harness.rawLookupInvoice).toHaveBeenCalledWith({ payment_hash: paymentHash });
  });

  it("keeps the requested incoming identity when a provider omits the redundant response hash", async () => {
    const paymentHash = "44".repeat(32);
    harness.rawLookupInvoice.mockResolvedValueOnce({
      type: "incoming",
      state: "settled",
      amount: 3_000,
      created_at: 1_700_000_200,
      settled_at: 1_700_000_201,
    });
    const service = new LightningNwcService();
    await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });

    await expect(service.lookupInvoice({ paymentHash })).resolves.toMatchObject({
      paymentHash,
      amountSats: "3",
      status: "paid",
    });
  });

  it("retains the request-bound hash when an invoice-less bridge echoes an internal id", async () => {
    const paymentHash = "bc".repeat(32);
    harness.rawLookupInvoice.mockResolvedValueOnce({
      type: "incoming",
      state: "settled",
      payment_hash: "cd".repeat(32),
      amount: 21_000,
      created_at: 1_700_000_400,
      settled_at: 1_700_000_401,
    });
    const service = new LightningNwcService();
    await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });

    await expect(service.lookupInvoice({ paymentHash })).resolves.toMatchObject({
      paymentHash,
      amountSats: "21",
      status: "paid",
    });
  });

  it("still rejects a BOLT11 whose decoded hash does not match the lookup request", async () => {
    const requestedHash = "ef".repeat(32);
    harness.rawLookupInvoice.mockResolvedValueOnce({
      type: "incoming",
      state: "settled",
      invoice: lightningBolt11Fixture(),
      payment_hash: "cd".repeat(32),
      amount: 1_000,
    });
    const service = new LightningNwcService();
    await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });

    await expect(service.lookupInvoice({ paymentHash: requestedHash })).rejects.toMatchObject({
      code: "UNKNOWN",
    });
  });

  it("marks history incomplete when NIP-47 returns an unusable transaction reference", async () => {
    harness.rawListTransactions.mockResolvedValueOnce([
      { type: "incoming", state: "settled", payment_hash: { internal: true } },
    ]);
    const service = new LightningNwcService();
    await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });

    await expect(service.listHistory({ limit: 20 })).resolves.toEqual({
      supported: true,
      complete: false,
      items: [],
    });
  });

  it("closes a failed candidate without persisting success or exposing provider details", async () => {
    harness.getNetwork.mockRejectedValueOnce(new Error(`provider-body-token ${URI}`));
    const service = new LightningNwcService();

    let caught: unknown;
    try {
      await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      name: "LightningNwcError",
      code: "CONNECT_FAILED",
      message: "Could not connect to the Lightning wallet",
    });
    expect(harness.close).toHaveBeenCalledOnce();
    expect(harness.save).not.toHaveBeenCalled();
    expect(service.getStatus()).toEqual({
      configured: false,
      connected: false,
      errorCode: "CONNECT_FAILED",
    });

    const loggable = JSON.stringify({
      error: caught instanceof Error ? caught.message : caught,
      stack: caught instanceof Error ? caught.stack : undefined,
      status: service.getStatus(),
    });
    expect(loggable).not.toContain("provider-body-token");
    expect(loggable).not.toContain("relay.example");
    expect(loggable).not.toContain("secret=");
  });

  it("disconnects the adapter and clears only the Lightning credential", async () => {
    const service = new LightningNwcService();
    await service.connect({ connectionUri: URI, mnemonic: MNEMONIC });

    const status = await service.disconnect({ forget: true });

    expect(harness.close).toHaveBeenCalledOnce();
    expect(harness.clear).toHaveBeenCalledOnce();
    expect(status).toEqual({ configured: false, connected: false });
    expect(service.getStatus()).toEqual(status);
  });

  it("cannot reactivate or leave credentials behind when disconnect invalidates an in-flight connect", async () => {
    let finishSave!: () => void;
    harness.save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    const service = new LightningNwcService();
    const connecting = service.connect({ connectionUri: URI, mnemonic: MNEMONIC });
    await vi.waitFor(() => expect(harness.save).toHaveBeenCalledOnce());

    const disconnecting = service.disconnect({ forget: true });
    expect(harness.clear).not.toHaveBeenCalled();
    finishSave();

    await expect(connecting).rejects.toMatchObject({ code: "CONNECTION_CANCELLED" });
    await expect(disconnecting).resolves.toEqual({ configured: false, connected: false });
    expect(harness.clear).toHaveBeenCalledOnce();
    expect(harness.save.mock.invocationCallOrder[0]).toBeLessThan(
      harness.clear.mock.invocationCallOrder[0],
    );
    expect(harness.close).toHaveBeenCalledOnce();
    expect(service.getStatus()).toEqual({ configured: false, connected: false });
  });

  it("reconnects from the encrypted store unless a lifecycle disconnect invalidates the restore", async () => {
    harness.load.mockResolvedValueOnce(URI);
    const service = new LightningNwcService();

    await expect(service.restore(MNEMONIC)).resolves.toMatchObject({
      configured: true,
      connected: true,
      network: "regtest",
    });
    expect(harness.load).toHaveBeenCalledWith(MNEMONIC);
    expect(harness.construct).toHaveBeenCalledOnce();
    expect(harness.save).not.toHaveBeenCalled();

    vi.clearAllMocks();
    let finishLoad!: (uri: string) => void;
    harness.load.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finishLoad = resolve;
        }),
    );
    const staleService = new LightningNwcService();
    const restoring = staleService.restore(MNEMONIC);
    await vi.waitFor(() => expect(harness.load).toHaveBeenCalledOnce());

    const accountResetTeardown = staleService.disconnect({ forget: false });
    finishLoad(URI);

    await expect(restoring).rejects.toMatchObject({ code: "CONNECTION_CANCELLED" });
    await expect(accountResetTeardown).resolves.toEqual({ configured: false, connected: false });
    expect(harness.construct).not.toHaveBeenCalled();
    expect(staleService.getStatus()).toEqual({ configured: false, connected: false });
  });
});
