import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/background/vss", () => ({ scheduleRgbL1VssBackup: vi.fn() }));
vi.mock("@/lib/runtime/network-safety", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime/network-safety")>();
  return {
    ...actual,
    resolveHostIpsViaDoh: vi.fn().mockResolvedValue(["93.184.216.34"]),
  };
});

import { createBackgroundMessageHandlers } from "@/background/messages";
import { approveWebAppOrigin, setSpendingAllowance } from "@/background/permission-store";
import { scheduleRgbL1VssBackup } from "@/background/vss";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

const ORIGIN = "https://rgb-send-dapp.example";
const ASSET = "rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd";

function setup() {
  const rgb = {
    protocolName: "RGB_L1",
    isConnected: () => true,
    listTransfers: vi.fn().mockResolvedValue([]),
    sendAsset: vi.fn().mockResolvedValue({ txid: "ab".repeat(32) }),
    decodeRgbInvoice: vi.fn().mockResolvedValue({
      asset_id: ASSET,
      amount: 5,
      recipient_id: "utxob:x",
      transport_endpoints: [],
    }),
  };
  const spark = { protocolName: "SPARK", isConnected: () => true, listTransfers: vi.fn() };
  const manager = {
    getActiveProtocol: () => "SPARK",
    getActiveAdapter: vi.fn(() => spark),
    getSupportedProtocols: () => ["SPARK", "RGB_L1"],
    getAdapter: vi.fn((p: string) => {
      if (p === "SPARK") return spark;
      if (p === "RGB_L1") return rgb;
      throw new Error("Not registered");
    }),
  };
  const handlers = createBackgroundMessageHandlers({
    protocolManager: manager as unknown as ProtocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => "test mnemonic",
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const request = (type: string, params: Record<string, unknown>) => {
    const p = handlers.handleWebAppRequest({
      type,
      params,
      origin: ORIGIN,
      domain: "rgb-send-dapp.example",
    });
    p.catch(() => {});
    return p;
  };
  return { rgb, spark, request, handlers };
}

async function pendingConfirmationParams(): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const area of [chrome.storage.session, chrome.storage.local]) {
    const stored = await area.get("pendingConfirmations");
    const record = stored.pendingConfirmations as Record<string, Record<string, unknown>>;
    for (const entry of record ? Object.values(record) : []) {
      out.push(entry.params as Record<string, unknown>);
    }
  }
  return out;
}

async function approveNewestConfirmation(
  handlers: ReturnType<typeof createBackgroundMessageHandlers>,
): Promise<void> {
  let requestId: string | undefined;
  await vi.waitFor(async () => {
    for (const area of [chrome.storage.session, chrome.storage.local]) {
      const stored = await area.get("pendingConfirmations");
      const record = stored.pendingConfirmations as Record<string, Record<string, unknown>>;
      const entries = record ? Object.values(record) : [];
      if (entries.length) requestId = entries[0].requestId as string;
    }
    expect(requestId).toEqual(expect.stringMatching(/^confirmation_/));
  });
  await handlers.handleConfirmationResponse({ approved: true, requestId: requestId! });
}

describe("dApp RGB sends use the sending adapter", () => {
  beforeEach(async () => {
    delete (chrome as unknown as { permissions?: unknown }).permissions;
    Object.assign(chrome, {
      windows: {
        create: vi.fn().mockResolvedValue({ id: 1 }),
        remove: vi.fn().mockResolvedValue(undefined),
        onRemoved: { addListener: vi.fn() },
      },
      runtime: {
        ...chrome.runtime,
        getURL: vi.fn((path: string) => `chrome-extension://test-extension-id/${path}`),
      },
    });
    await clearStorage();
    await chrome.storage.session.clear();
    vi.mocked(scheduleRgbL1VssBackup).mockClear();
    await approveWebAppOrigin(ORIGIN);
  });

  it.each(["SEND_ASSET", "REQUEST_ASSET_SEND"])(
    "%s is blocked by an unresolved outcome recorded for the RGB wallet",
    async (type) => {
      const { rgb, request } = setup();
      rgb.listTransfers.mockResolvedValue(null);
      await chrome.storage.local.set({
        [`unresolved_send:default:unknown:RGB_L1:${ASSET}`]: {
          at: Date.now(),
          category: "ambiguous",
        },
      });

      await expect(
        request(type, { assetId: ASSET, amount: 5, recipientId: "utxob:x" }),
      ).rejects.toThrow("unresolved outcome");
      expect(rgb.sendAsset).not.toHaveBeenCalled();
    },
  );

  it("attaches the verdict from the RGB wallet and backs up after a send", async () => {
    const { rgb, spark, request, handlers } = setup();
    const pending = request("SEND_ASSET", { assetId: ASSET, amount: 5, recipientId: "utxob:x" });
    await approveNewestConfirmation(handlers);
    await expect(pending).resolves.toEqual({ txid: "ab".repeat(32) });
    expect(scheduleRgbL1VssBackup).toHaveBeenCalledOnce();

    rgb.sendAsset.mockRejectedValueOnce(new Error("network timeout"));
    const failing = request("SEND_ASSET", { assetId: ASSET, amount: 5, recipientId: "utxob:x" });
    await approveNewestConfirmation(handlers);
    await expect(failing).rejects.toThrow("network timeout");
    expect(rgb.listTransfers).toHaveBeenCalledWith({ asset_id: ASSET });
    expect(spark.listTransfers).not.toHaveBeenCalled();
  });

  it("an allowance still skips the prompt for a plain send", async () => {
    const { rgb, request } = setup();
    await setSpendingAllowance(ORIGIN, ASSET, 100);
    await expect(
      request("SEND_ASSET", { assetId: ASSET, amount: 5, recipientId: "utxob:x" }),
    ).resolves.toEqual({ txid: "ab".repeat(32) });
    expect(rgb.sendAsset).toHaveBeenCalledOnce();
  });

  it("refuses a second send in flight and gives its allowance back", async () => {
    const { rgb, request } = setup();
    await setSpendingAllowance(ORIGIN, ASSET, 10);
    let finish!: (value: { txid: string }) => void;
    rgb.sendAsset.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const send = () => request("SEND_ASSET", { assetId: ASSET, amount: 5, recipientId: "utxob:x" });
    const first = send();
    await vi.waitFor(() => expect(rgb.sendAsset).toHaveBeenCalledOnce());
    await expect(send()).rejects.toThrow("already in progress");
    finish({ txid: "cd".repeat(32) });
    await first;
    await expect(send()).resolves.toEqual({ txid: "ab".repeat(32) });
  });

  it("rejects relay authority supplied separately from an RGB invoice", async () => {
    const { rgb, request } = setup();
    await expect(
      request("SEND_ASSET", {
        assetId: ASSET,
        amount: 5,
        recipientId: "utxob:x",
        transportEndpoints: ["rpcs://attacker.example/json-rpc"],
      }),
    ).rejects.toThrow(/must come from the RGB invoice/);
    expect(rgb.sendAsset).not.toHaveBeenCalled();
  });

  it("an invoice relay forces visible consent under an allowance and reaches the sink unchanged", async () => {
    const { rgb, request, handlers } = setup();
    rgb.decodeRgbInvoice.mockResolvedValue({
      asset_id: ASSET,
      amount: 5,
      recipient_id: "utxob:x",
      transport_endpoints: ["RPCS://PROXY.Example:443/0.4/json-rpc"],
    });
    await setSpendingAllowance(ORIGIN, ASSET, 100);

    const invoice = "rgb:~/~/bcrt:utxob:x";
    const pending = request("SEND_ASSET", { assetId: ASSET, amount: 5, recipientId: invoice });
    await vi.waitFor(async () => expect(await pendingConfirmationParams()).toHaveLength(1));
    expect(rgb.sendAsset).not.toHaveBeenCalled();
    expect((await pendingConfirmationParams())[0]).toMatchObject({
      transportEndpoints: ["rpcs://proxy.example/0.4/json-rpc"],
      transportEndpointHosts: ["proxy.example"],
    });

    await approveNewestConfirmation(handlers);
    await pending;
    expect(rgb.sendAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        transportEndpoints: ["rpcs://proxy.example/0.4/json-rpc"],
      }),
    );
  });

  it("refuses the relay sink when its exact host permission is absent", async () => {
    const contains = vi.fn().mockResolvedValue(false);
    (chrome as unknown as { permissions: { contains: typeof contains } }).permissions = {
      contains,
    };
    const { rgb, request, handlers } = setup();
    rgb.decodeRgbInvoice.mockResolvedValue({
      asset_id: ASSET,
      amount: 5,
      recipient_id: "utxob:x",
      transport_endpoints: ["rpcs://proxy.example/json-rpc"],
    });

    const pending = request("SEND_ASSET", {
      assetId: ASSET,
      amount: 5,
      recipientId: "rgb:~/~/bcrt:utxob:x",
    });
    await approveNewestConfirmation(handlers);
    await expect(pending).rejects.toThrow(/Missing host permission for https:\/\/proxy\.example/);
    expect(contains).toHaveBeenCalledWith({ origins: ["https://proxy.example/*"] });
    expect(rgb.sendAsset).not.toHaveBeenCalled();
  });

  it.each([
    ["a witness output", { witness_data: { amount_sat: 50_000 } }],
    ["a fee rate above the auto-approve bound", { feeRate: 900 }],
  ])("an allowance does not skip the prompt for %s", async (_label, extra) => {
    const { rgb, request, handlers } = setup();
    await setSpendingAllowance(ORIGIN, ASSET, 100);
    const pending = request("SEND_ASSET", {
      assetId: ASSET,
      amount: 5,
      recipientId: "utxob:x",
      ...extra,
    });
    await vi.waitFor(async () => expect(await pendingConfirmationParams()).toHaveLength(1));
    expect(rgb.sendAsset).not.toHaveBeenCalled();
    const [shown] = await pendingConfirmationParams();
    if ("witness_data" in extra) expect(shown.witnessAmountSats).toBe(50_000);
    if ("feeRate" in extra) expect(shown.feeRate).toBe(900);

    await approveNewestConfirmation(handlers);
    await pending;
    expect(rgb.sendAsset).toHaveBeenCalledWith(expect.objectContaining(extra));
  });

  it("shows and pays the recipient an invoice decodes to when the dApp names the invoice", async () => {
    const { rgb, request, handlers } = setup();
    const invoice = "rgb:~/~/bcrt:utxob:x";
    const pending = request("SEND_ASSET", { assetId: ASSET, amount: 5, recipientId: invoice });
    await vi.waitFor(async () => expect(await pendingConfirmationParams()).toHaveLength(1));
    const [shown] = await pendingConfirmationParams();
    expect(shown.recipientId).toBe("utxob:x");
    expect(shown.invoice).toBe(invoice);

    await approveNewestConfirmation(handlers);
    await pending;
    expect(rgb.sendAsset).toHaveBeenCalledWith(
      expect.objectContaining({ recipientId: "utxob:x", invoice }),
    );
  });

  it("shows the fee rate it will use for PAY_RGB_INVOICE", async () => {
    const { rgb, request, handlers } = setup();
    const pending = request("PAY_RGB_INVOICE", { invoice: "rgb:~/~/bcrt:utxob:x", feeRate: 40 });
    await vi.waitFor(async () => expect(await pendingConfirmationParams()).toHaveLength(1));
    expect((await pendingConfirmationParams())[0].feeRate).toBe(40);
    await approveNewestConfirmation(handlers);
    await pending;
    expect(rgb.sendAsset).toHaveBeenCalledWith(expect.objectContaining({ feeRate: 40 }));
  });

  it("shows and forwards the canonical invoice relay for PAY_RGB_INVOICE", async () => {
    const { rgb, request, handlers } = setup();
    rgb.decodeRgbInvoice.mockResolvedValue({
      asset_id: ASSET,
      amount: 5,
      recipient_id: "utxob:x",
      transport_endpoints: ["RPCS://PAY.Proxy.Example:443/json-rpc"],
    });

    const pending = request("PAY_RGB_INVOICE", { invoice: "rgb:~/~/bcrt:utxob:x" });
    await vi.waitFor(async () => expect(await pendingConfirmationParams()).toHaveLength(1));
    expect((await pendingConfirmationParams())[0]).toMatchObject({
      transportEndpoints: ["rpcs://pay.proxy.example/json-rpc"],
      transportEndpointHosts: ["pay.proxy.example"],
    });
    await approveNewestConfirmation(handlers);
    await pending;
    expect(rgb.sendAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        transportEndpoints: ["rpcs://pay.proxy.example/json-rpc"],
      }),
    );
  });

  it("backs up after a PAY_RGB_INVOICE send", async () => {
    const { request, handlers } = setup();
    const pending = request("PAY_RGB_INVOICE", { invoice: "rgb:~/~/bcrt:utxob:x" });
    await approveNewestConfirmation(handlers);
    await pending;
    expect(scheduleRgbL1VssBackup).toHaveBeenCalledOnce();
  });
});
