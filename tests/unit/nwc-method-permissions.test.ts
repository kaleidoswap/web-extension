import { ProtocolError, type ProtocolType } from "@/protocols/types/base";
import { describe, it, expect, beforeEach, vi } from "vitest";
// The site wallet checks are covered in nwc-site-wallet.test.ts.
vi.mock("@/background/site-wallet-restore", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSiteWalletRestore(await importOriginal()),
);
vi.mock("@/background/webln-messages", async (importOriginal) =>
  (await import("../helpers/site-wallet-stub")).stubSitePayableInvoice(await importOriginal()),
);
import { clearStorage } from "./setup";
import { dispatchRequest, nwcPermissionScope } from "@/protocols/nostr/nwc";
import {
  approveWebAppOrigin,
  getOriginPermission,
  setOriginMethods,
  setSpendingAllowance,
} from "@/background/permission-store";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { setWalletMnemonic } from "@/background/session";

import { makeBolt11 } from "../helpers/bolt11-fixture";

const INVOICE = makeBolt11({ amount: "210n", preimage: "aa".repeat(32) });
const CLIENT_PUBKEY = "02".repeat(32);
const NWC_SCOPE = nwcPermissionScope(CLIENT_PUBKEY);

function fakeManager(protocolName: ProtocolType = "SPARK") {
  const sendPayment = vi.fn().mockResolvedValue({
    preimage: "aa".repeat(32),
    paymentHash: "ph-1",
    fee: 0,
    amount: 21,
    status: "confirmed",
    timestamp: 0,
  });
  const createInvoice = vi.fn().mockResolvedValue({ invoice: INVOICE, paymentHash: "ph" });
  const signMessage = vi.fn().mockResolvedValue("sig");
  const adapter = { protocolName };
  const manager = {
    getActiveAdapter: () => adapter,
    decodeInvoice: vi
      .fn()
      .mockResolvedValue({ paymentHash: "", amount: 21, expiresAt: 0, destination: INVOICE }),
    sendPayment,
    createInvoice,
    signMessage,
  } as unknown as ProtocolManager;
  return { manager, sendPayment, createInvoice, signMessage };
}

function dispatch(
  method: string,
  params: Record<string, unknown>,
  manager: ProtocolManager,
  confirm = vi.fn().mockResolvedValue({ approved: true }),
) {
  return dispatchRequest({
    method,
    params,
    clientPubkey: CLIENT_PUBKEY,
    protocolManager: manager,
    showUserConfirmation: confirm,
  });
}

describe("NWC per-method permissions", () => {
  beforeEach(() => {
    clearStorage();
    setWalletMnemonic(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
  });

  it("denies a missing scope without creating permissions", async () => {
    const { manager, createInvoice } = fakeManager();
    await expect(dispatch("make_invoice", { amount: 1000 }, manager)).rejects.toMatchObject({
      code: "RESTRICTED",
    });
    expect(createInvoice).not.toHaveBeenCalled();
    expect(await getOriginPermission(NWC_SCOPE)).toBeNull();
  });

  it("does not fall back to standalone permissions after attributed-origin revocation", async () => {
    await approveWebAppOrigin(NWC_SCOPE, ["makeInvoice"]);
    await chrome.storage.local.set({
      nwcConnections: [
        { clientPubkey: CLIENT_PUBKEY, attributedOrigin: "https://revoked.example" },
      ],
    });
    const { manager } = fakeManager();
    await expect(dispatch("make_invoice", { amount: 1000 }, manager)).rejects.toMatchObject({
      code: "RESTRICTED",
    });
  });

  it("rejects make_invoice when the capability is turned off", async () => {
    await approveWebAppOrigin(NWC_SCOPE, ["sendPayment"]);
    const { manager, createInvoice } = fakeManager();

    await expect(dispatch("make_invoice", { amount: 21_000 }, manager)).rejects.toMatchObject({
      code: "RESTRICTED",
    });
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it("rejects an in-budget pay_invoice when sendPayment is turned off", async () => {
    await approveWebAppOrigin(NWC_SCOPE, ["makeInvoice"]);
    await setSpendingAllowance(NWC_SCOPE, "BTC", 400);
    const { manager, sendPayment } = fakeManager();
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    await expect(
      dispatch("pay_invoice", { invoice: INVOICE }, manager, confirm),
    ).rejects.toMatchObject({ code: "RESTRICTED" });
    expect(confirm).not.toHaveBeenCalled();
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("does not reset the user's toggles when a payment resolves the scope", async () => {
    await approveWebAppOrigin(NWC_SCOPE, ["sendPayment"]);
    await setSpendingAllowance(NWC_SCOPE, "BTC", 400);
    const { manager } = fakeManager();

    await dispatch("pay_invoice", { invoice: INVOICE }, manager);

    expect((await getOriginPermission(NWC_SCOPE))?.methods).toEqual(["sendPayment"]);
  });

  it("re-enabling a capability takes effect", async () => {
    await approveWebAppOrigin(NWC_SCOPE, ["sendPayment"]);
    await setOriginMethods(NWC_SCOPE, ["sendPayment", "makeInvoice"]);
    const { manager, createInvoice } = fakeManager();

    await dispatch("make_invoice", { amount: 21_000 }, manager);
    expect(createInvoice).toHaveBeenCalledTimes(1);
  });
});

describe("NWC sign_message", () => {
  beforeEach(async () => {
    clearStorage();
    await approveWebAppOrigin(NWC_SCOPE, ["sendPayment", "makeInvoice", "signMessage"]);
    setWalletMnemonic(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );
  });

  it("always prompts, even with a spending budget", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 400);
    const { manager, signMessage } = fakeManager();
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    const result = await dispatch("sign_message", { message: "hello" }, manager, confirm);

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SIGN_MESSAGE", params: { message: "hello" } }),
    );
    expect(signMessage).toHaveBeenCalledWith("hello");
    expect(result).toEqual({ signature: "sig", message: "hello" });
  });

  it.each(["RGB_L1", "RGB_LN"] as const)(
    "keeps %s signatures out of the shared wallet fallback",
    async (protocol) => {
      const { manager, signMessage } = fakeManager(protocol);
      signMessage.mockRejectedValue(
        new ProtocolError("Sign message unavailable", protocol, "NOT_SUPPORTED"),
      );
      await expect(dispatch("sign_message", { message: "hello" }, manager)).rejects.toMatchObject({
        code: "NOT_IMPLEMENTED",
      });
      expect(signMessage).toHaveBeenCalledOnce();
    },
  );

  it("does not sign when the prompt is declined", async () => {
    const { manager, signMessage } = fakeManager();

    await expect(
      dispatch(
        "sign_message",
        { message: "hello" },
        manager,
        vi.fn().mockResolvedValue({ approved: false }),
      ),
    ).rejects.toMatchObject({ code: "RESTRICTED" });
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("does not prompt when signMessage is turned off", async () => {
    await approveWebAppOrigin(NWC_SCOPE, ["sendPayment", "makeInvoice"]);
    const { manager, signMessage } = fakeManager();
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    await expect(
      dispatch("sign_message", { message: "hello" }, manager, confirm),
    ).rejects.toMatchObject({ code: "RESTRICTED" });
    expect(confirm).not.toHaveBeenCalled();
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("refuses while the wallet is locked", async () => {
    setWalletMnemonic(null);
    const { manager } = fakeManager();
    const confirm = vi.fn().mockResolvedValue({ approved: true });

    await expect(
      dispatch("sign_message", { message: "hello" }, manager, confirm),
    ).rejects.toMatchObject({ code: "RESTRICTED", message: "Wallet is locked" });
    expect(confirm).not.toHaveBeenCalled();
  });
});
