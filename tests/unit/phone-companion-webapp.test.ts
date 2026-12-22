import { beforeEach, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers, getWebAppSenderContext } from "@/background/messages";
import { showDappConfirmationDetailed } from "@/background/confirmations";
import { approveWebAppOrigin } from "@/background/permission-store";
import { getPhoneGrant, payPhoneInvoice } from "@/lib/runtime/phone-companion";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage, seedStorage } from "./setup";

vi.mock("@/lib/runtime/phone-companion", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/runtime/phone-companion")>()),
  payPhoneInvoice: vi.fn(),
}));
vi.mock("@/background/confirmations", async (importActual) => ({
  ...(await importActual<typeof import("@/background/confirmations")>()),
  showDappConfirmationDetailed: vi.fn(),
}));

const SHOP = "https://shop.example";
const OTHER = "https://other.example";
const CLIENT = "11".repeat(32);
const TXID = "ab".repeat(32);
// RGB invoice parser's 100-unit NIA fixture (BF is the encoded amount).
const INVOICE =
  "rgb:eIbQx5Am-XRDjj01-RM~5eo7-rv2nluD-OnBJRAy-S9~Yfts/" +
  "XvmU3d4_nQQ8S7oagbXi07x5vjMm7P~ERukQNX6SC4M/BF/bc:utxob:" +
  "4vm1CX2Z-K8hMo59-e7dgGBS-Jka7mYn-Xe~yP85-yUiHHxr-aVlYa";

function setup() {
  const local = {
    protocolManager: { getActiveAdapter: vi.fn(), getAdapter: vi.fn() },
    getWalletMnemonic: vi.fn(() => null),
    ensureAdapterConnected: vi.fn(),
    isWalletLocked: vi.fn(async () => true),
    saveActiveProtocol: vi.fn(),
  };
  const { handleWebAppRequest } = createBackgroundMessageHandlers({
    ...local,
    protocolManager: local.protocolManager as unknown as ProtocolManager,
  });
  function request(type: string, params: Record<string, unknown> = {}, senderOrigin = SHOP) {
    const context = getWebAppSenderContext({ origin: senderOrigin, frameId: 0 });
    return handleWebAppRequest({
      type,
      params,
      ...context,
      requestedOrigin: typeof params.origin === "string" ? params.origin : undefined,
    });
  }
  return { request, local };
}

beforeEach(() => {
  clearStorage();
  vi.clearAllMocks();
  Object.assign(chrome, { windows: { onRemoved: { addListener: vi.fn() } } });
  seedStorage({
    [STORAGE_KEYS.PHONE_COMPANION]: {
      version: 1,
      client: CLIENT,
      wallet: "22".repeat(32),
      network: "bitcoin",
    },
  });
});

it("connects the validated site and sends its exact RGB invoice and origin to the paired phone", async () => {
  const { request, local } = setup();
  vi.mocked(showDappConfirmationDetailed).mockResolvedValue({ approved: true });
  vi.mocked(payPhoneInvoice).mockResolvedValue({ status: "succeeded", txid: TXID });
  await expect(request("ENABLE", { origin: SHOP })).resolves.toMatchObject({
    enabled: true,
    origin: SHOP,
  });
  expect(showDappConfirmationDetailed).toHaveBeenCalledWith(
    {
      type: "CONNECT_WEBAPP",
      domain: "shop.example",
      params: { origin: SHOP, phoneClient: CLIENT },
    },
    SHOP,
  );
  expect(await getPhoneGrant(CLIENT, SHOP)).toEqual({ send: true });
  await expect(request("RGB_GET_INFO")).resolves.toMatchObject({
    methods: ["enable", "getInfo", "sendAsset"],
  });
  await expect(request("RGB_SIGN_MESSAGE", { message: "example" })).rejects.toMatchObject({
    code: "METHOD_NOT_SUPPORTED",
  });
  await expect(request("PAY_RGB_INVOICE", { invoice: INVOICE })).resolves.toEqual({ txid: TXID });
  expect(payPhoneInvoice).toHaveBeenCalledExactlyOnceWith(INVOICE, SHOP, CLIENT);
  expect(local.getWalletMnemonic).not.toHaveBeenCalled();
  expect(local.protocolManager.getActiveAdapter).not.toHaveBeenCalled();
});

it("requires a phone-specific grant for the calling origin", async () => {
  const { request } = setup();
  await approveWebAppOrigin(OTHER);
  vi.mocked(showDappConfirmationDetailed).mockResolvedValue({ approved: true });
  await request("ENABLE", { origin: SHOP });
  await expect(
    request("PAY_RGB_INVOICE", { invoice: INVOICE, origin: SHOP }, OTHER),
  ).rejects.toThrow("not connected");
  await expect(request("ENABLE", { origin: SHOP }, OTHER)).rejects.toThrow("Origin mismatch");
  expect(await getPhoneGrant(CLIENT, OTHER)).toBeUndefined();
  expect(payPhoneInvoice).not.toHaveBeenCalled();
  expect(showDappConfirmationDetailed).toHaveBeenCalledTimes(1);
});

it("preserves a custom read-only grant and keeps local signing methods unavailable", async () => {
  const { request, local } = setup();
  vi.mocked(showDappConfirmationDetailed).mockResolvedValue({
    approved: true,
    data: { methods: ["getInfo"] },
  });
  await request("ENABLE");
  expect(await getPhoneGrant(CLIENT, SHOP)).toEqual({ send: false });
  await expect(request("RGB_GET_INFO")).resolves.toMatchObject({
    ready: true,
    network: "bitcoin",
    methods: ["enable", "getInfo"],
  });
  await expect(request("PAY_RGB_INVOICE", { invoice: INVOICE })).rejects.toMatchObject({
    code: "METHOD_NOT_SUPPORTED",
  });
  await expect(request("RGB_SIGN_MESSAGE", { message: "example" })).rejects.toMatchObject({
    code: "METHOD_NOT_SUPPORTED",
  });
  expect(payPhoneInvoice).not.toHaveBeenCalled();
  expect(local.getWalletMnemonic).not.toHaveBeenCalled();
  expect(local.protocolManager.getAdapter).not.toHaveBeenCalled();
});

it("defers fee selection to the phone and leaves an unresolved payment pending", async () => {
  const { request } = setup();
  vi.mocked(showDappConfirmationDetailed).mockResolvedValue({ approved: true });
  await request("ENABLE");
  await expect(request("PAY_RGB_INVOICE", { invoice: INVOICE, feeRate: 3 })).rejects.toMatchObject({
    code: "INVALID_PARAMS",
  });
  expect(payPhoneInvoice).not.toHaveBeenCalled();
  vi.mocked(payPhoneInvoice).mockResolvedValue({ status: "pending" });
  await expect(request("PAY_RGB_INVOICE", { invoice: INVOICE })).rejects.toThrow("pending");
  expect(payPhoneInvoice).toHaveBeenCalledTimes(1);
});

it("keeps a declined connection from reading or sending through the phone", async () => {
  const { request } = setup();
  vi.mocked(showDappConfirmationDetailed).mockResolvedValue({ approved: false });
  await expect(request("ENABLE", { origin: SHOP })).rejects.toMatchObject({
    code: "USER_REJECTED",
  });
  expect(await getPhoneGrant(CLIENT, SHOP)).toBeUndefined();
  await expect(request("RGB_GET_INFO")).rejects.toThrow("not connected");
  await expect(request("PAY_RGB_INVOICE", { invoice: INVOICE })).rejects.toThrow("not connected");
  expect(payPhoneInvoice).not.toHaveBeenCalled();
});
