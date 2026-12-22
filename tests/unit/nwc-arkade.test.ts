import { describe, it, expect, beforeEach, vi } from "vitest";
// The site wallet checks are covered in nwc-site-wallet.test.ts.
vi.mock("@/background/site-wallet-restore", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSiteWalletRestore(await importOriginal()),
);
vi.mock("@/background/webln-messages", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSitePayableInvoice(await importOriginal()),
);
import { clearStorage } from "./setup";

const intents = vi.hoisted(() => ({
  ensureArkadeIntentsInitialized: vi.fn(),
  getActiveSolverTransport: vi.fn(),
}));
vi.mock("@/background/arkade-intents", () => intents);

import { dispatchRequest, nwcPermissionScope, toNwcErrorCode } from "@/protocols/nostr/nwc";
import { approveWebAppOrigin } from "@/background/permission-store";
import { setWalletMnemonic } from "@/background/session";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { makeBolt11 } from "../helpers/bolt11-fixture";

const CLIENT_PUBKEY = "02".repeat(32);
const HASH = "01".repeat(32);
const INVOICE_1000 = makeBolt11({ amount: "10u" });
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

function arkadeManager(overrides: Record<string, unknown> = {}) {
  const adapter = {
    protocolName: "ARKADE",
    getNodeInfo: vi.fn().mockResolvedValue({}),
    getConnectionInfo: vi.fn().mockResolvedValue({ network: "mainnet", blockHeight: 900_000 }),
    getPaymentStatus: vi.fn().mockResolvedValue({ paymentHash: HASH, status: "pending" }),
    payKeysend: vi.fn(),
    ...overrides,
  };
  const createInvoice = vi
    .fn()
    .mockResolvedValue({ invoice: INVOICE_1000, paymentHash: HASH, amount: 1000 });
  const sendPayment = vi.fn();
  const manager = {
    getActiveAdapter: () => adapter,
    getActiveProtocol: () => "ARKADE",
    createInvoice,
    sendPayment,
    decodeInvoice: vi.fn(),
  } as unknown as ProtocolManager;
  return { manager, adapter, createInvoice, sendPayment };
}

function call(
  manager: ProtocolManager,
  method: string,
  params: Record<string, unknown>,
  confirm = vi.fn().mockResolvedValue({ approved: true }),
) {
  return dispatchRequest({
    method,
    params,
    clientPubkey: CLIENT_PUBKEY,
    protocolManager: manager,
    showUserConfirmation: confirm,
  }) as Promise<Record<string, unknown>>;
}

describe("NWC on an Arkade account", () => {
  beforeEach(async () => {
    clearStorage();
    vi.clearAllMocks();
    await approveWebAppOrigin(nwcPermissionScope(CLIENT_PUBKEY), [
      "readWallet",
      "sendPayment",
      "makeInvoice",
    ]);
    setWalletMnemonic(MNEMONIC);
    intents.ensureArkadeIntentsInitialized.mockResolvedValue(true);
    intents.getActiveSolverTransport.mockReturnValue(undefined);
  });

  it("does not advertise payment methods", async () => {
    const { manager } = arkadeManager();
    const info = await call(manager, "get_info", {});
    expect(info.methods).toEqual(expect.arrayContaining(["make_invoice", "lookup_invoice"]));
    expect(info.methods).not.toContain("pay_invoice");
    expect(info.methods).not.toContain("multi_pay_invoice");
    expect(info.methods).not.toContain("pay_keysend");
  });

  it("rejects pay_invoice with NOT_IMPLEMENTED before any prompt", async () => {
    const { manager, sendPayment } = arkadeManager();
    const confirm = vi.fn();
    await expect(
      call(manager, "pay_invoice", { invoice: INVOICE_1000 }, confirm),
    ).rejects.toMatchObject({ code: "NOT_IMPLEMENTED" });
    expect(confirm).not.toHaveBeenCalled();
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("creates a BOLT11 through Intents with the requested amount", async () => {
    const { manager, createInvoice } = arkadeManager();
    const result = await call(manager, "make_invoice", { amount: 1_000_000, description: "x" });
    expect(createInvoice).toHaveBeenCalledWith({
      amount: 1000,
      description: "x",
      layer: "BTC_LN",
    });
    expect(result).toMatchObject({ invoice: INVOICE_1000, payment_hash: HASH, amount: 1_000_000 });
  });

  it("runs the Intents receive through the solver fallback", async () => {
    const { manager } = arkadeManager();
    const withFallback = vi.fn((run: () => Promise<unknown>) => run());
    intents.getActiveSolverTransport.mockReturnValue({ withFallback });
    await call(manager, "make_invoice", { amount: 1_000_000 });
    expect(withFallback).toHaveBeenCalledOnce();
  });

  it("refuses an amountless invoice", async () => {
    const { manager, createInvoice } = arkadeManager();
    await expect(call(manager, "make_invoice", {})).rejects.toMatchObject({ code: "OTHER" });
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it("fails with NOT_IMPLEMENTED when Intents is unavailable", async () => {
    intents.ensureArkadeIntentsInitialized.mockResolvedValue(false);
    const { manager, createInvoice } = arkadeManager();
    await expect(call(manager, "make_invoice", { amount: 1_000_000 })).rejects.toMatchObject({
      code: "NOT_IMPLEMENTED",
    });
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it("refuses while the wallet is locked", async () => {
    setWalletMnemonic(null);
    const { manager, createInvoice } = arkadeManager();
    await expect(call(manager, "make_invoice", { amount: 1_000_000 })).rejects.toMatchObject({
      code: "RESTRICTED",
    });
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it("never returns an Ark address as an invoice", async () => {
    const { manager, createInvoice } = arkadeManager();
    createInvoice.mockResolvedValue({ invoice: "tark1qexampleaddress", paymentHash: "" });
    await expect(call(manager, "make_invoice", { amount: 1_000_000 })).rejects.toMatchObject({
      code: "INTERNAL",
    });
  });

  it("rejects an Intents invoice for a different amount", async () => {
    const { manager, createInvoice } = arkadeManager();
    createInvoice.mockResolvedValue({ invoice: makeBolt11({ amount: "20u" }), paymentHash: HASH });
    await expect(call(manager, "make_invoice", { amount: 1_000_000 })).rejects.toMatchObject({
      code: "INTERNAL",
    });
  });

  it("reports issued invoices through lookup_invoice and list_transactions", async () => {
    const { manager, adapter } = arkadeManager();
    await call(manager, "make_invoice", { amount: 1_000_000 });

    expect(await call(manager, "list_transactions", {})).toEqual({ transactions: [] });
    const unpaid = (await call(manager, "list_transactions", { unpaid: true })) as {
      transactions: Array<Record<string, unknown>>;
    };
    expect(unpaid.transactions).toHaveLength(1);
    expect(unpaid.transactions[0]).toMatchObject({ state: "pending", payment_hash: HASH });

    adapter.getPaymentStatus.mockResolvedValue({ paymentHash: HASH, status: "confirmed" });
    expect(await call(manager, "lookup_invoice", { payment_hash: HASH })).toMatchObject({
      type: "incoming",
      state: "settled",
      amount: 1_000_000,
    });
    const settled = (await call(manager, "list_transactions", {})) as {
      transactions: Array<Record<string, unknown>>;
    };
    expect(settled.transactions).toHaveLength(1);
    expect(adapter.getPaymentStatus).toHaveBeenCalledWith(HASH);
  });
});

describe("NWC error codes", () => {
  const coded = (code: string | undefined, message = "boom") =>
    Object.assign(new Error(message), code ? { code } : {});

  it("passes NIP-47 codes through", () => {
    expect(toNwcErrorCode(coded("RESTRICTED"))).toBe("RESTRICTED");
    expect(toNwcErrorCode(coded("RATE_LIMITED"))).toBe("RATE_LIMITED");
  });

  it("maps engine codes and never leaks them", () => {
    expect(toNwcErrorCode(coded("SWAPS_NOT_READY"))).toBe("NOT_IMPLEMENTED");
    expect(toNwcErrorCode(coded("NOT_CONFIGURED"))).toBe("NOT_IMPLEMENTED");
    expect(toNwcErrorCode(coded("INSUFFICIENT_FUNDS"))).toBe("INSUFFICIENT_BALANCE");
    expect(toNwcErrorCode(coded("FEE_TOO_HIGH", "Solver fee too high"))).toBe("INTERNAL");
    expect(toNwcErrorCode(coded(undefined, "insufficient balance"))).toBe("INSUFFICIENT_BALANCE");
  });
});
