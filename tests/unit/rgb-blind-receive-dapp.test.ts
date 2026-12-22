import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers } from "@/background/messages";
import { approveWebAppOrigin } from "@/background/permission-store";
import { providerRequestErrorCode } from "@/background/provider-errors";
import { RGB_RECEIVE_MIN_CONFIRMATIONS } from "@/lib/config";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

const ORIGIN = "https://rgb-receive-dapp.example";
const ASSET = "rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd";

function setup(createRgbInvoice = vi.fn()) {
  createRgbInvoice.mockResolvedValue({
    invoice: "rgb:~/~/bcrt:utxob:x",
    recipient_id: "utxob:x",
    expiration_timestamp: 1_800_000_000,
  });
  const rgb = {
    isConnected: () => true,
    createRgbInvoice,
    createRgbUtxos: vi.fn().mockResolvedValue({ success: true }),
    estimateRgbFee: vi.fn().mockResolvedValue({ fee_rate: 2.4 }),
  };
  const spark = { isConnected: () => true };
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
  const request = (params: Record<string, unknown> = {}, type = "CREATE_RGB_INVOICE") => {
    const p = handlers.handleWebAppRequest({
      type,
      params,
      origin: ORIGIN,
      domain: "rgb-receive-dapp.example",
    });
    p.catch(() => {});
    return p;
  };
  return { rgb, request, handlers };
}

/** Answer the newest queued confirmation popup the way the user would. */
async function answerConfirmation(
  handlers: ReturnType<typeof createBackgroundMessageHandlers>,
  approved: boolean,
): Promise<Record<string, unknown>> {
  let pending: Record<string, unknown> | undefined;
  await vi.waitFor(async () => {
    for (const area of [chrome.storage.session, chrome.storage.local]) {
      const stored = await area.get("pendingConfirmations");
      const record = stored.pendingConfirmations as Record<string, Record<string, unknown>>;
      const entries = record ? Object.values(record) : [];
      if (entries.length) {
        entries.sort((a, b) => ((b.timestamp as number) ?? 0) - ((a.timestamp as number) ?? 0));
        pending = entries[0];
      }
    }
    expect(pending?.requestId).toEqual(expect.stringMatching(/^confirmation_/));
  });
  await handlers.handleConfirmationResponse({
    approved,
    requestId: pending!.requestId as string,
  });
  return pending!;
}

function installChromeWindows() {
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
}

async function rejectionOf(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => undefined,
    (e: unknown) => e,
  );
}

describe("window.rgb blindReceive", () => {
  beforeEach(async () => {
    installChromeWindows();
    await clearStorage();
    await approveWebAppOrigin(ORIGIN);
  });

  it("creates an any-asset invoice when no asset id is given", async () => {
    const { request, rgb, handlers } = setup();
    const pending = request({ amount: 10 });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.params).toMatchObject({ anyAsset: true, amount: 10 });
    expect(prompt.params).not.toHaveProperty("assetId");

    await expect(pending).resolves.toMatchObject({
      invoice: "rgb:~/~/bcrt:utxob:x",
      recipientId: "utxob:x",
    });
    expect(rgb.createRgbInvoice).toHaveBeenCalledWith(
      expect.objectContaining({
        assetId: undefined,
        amount: 10,
        assignment: { type: "Fungible", value: 10 },
      }),
    );
  });

  it("raises minConfirmations to the receive floor and reports the value used", async () => {
    const { request, rgb, handlers } = setup();
    const pending = request({ assetId: ASSET, minConfirmations: 1 });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.params).toMatchObject({
      assetId: ASSET,
      minConfirmations: RGB_RECEIVE_MIN_CONFIRMATIONS,
    });
    await expect(pending).resolves.toMatchObject({
      minConfirmations: RGB_RECEIVE_MIN_CONFIRMATIONS,
    });
    expect(rgb.createRgbInvoice).toHaveBeenCalledWith(
      expect.objectContaining({ minConfirmations: RGB_RECEIVE_MIN_CONFIRMATIONS }),
    );
  });

  it("keeps a minConfirmations above the floor", async () => {
    const { request, handlers } = setup();
    const pending = request({ assetId: ASSET, minConfirmations: 6 });
    await answerConfirmation(handlers, true);
    await expect(pending).resolves.toMatchObject({ minConfirmations: 6 });
  });

  it("rejects an asset the wallet has never held with ASSET_NOT_FOUND", async () => {
    const createRgbInvoice = vi.fn();
    const { request, handlers } = setup(createRgbInvoice);
    createRgbInvoice.mockRejectedValueOnce(new Error(`Asset with id ${ASSET} not found`));
    const pending = request({ assetId: ASSET });
    await answerConfirmation(handlers, true);
    const err = await pending.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(providerRequestErrorCode(err)).toBe("ASSET_NOT_FOUND");
    expect((err as Error).message).toMatch(/omit assetId/);
  });

  it("rejects a malformed asset id with INVALID_PARAMS before prompting", async () => {
    const { request, rgb } = setup();
    for (const assetId of ["not-an-id", 42]) {
      const err = await request({ assetId }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
    }
    expect(rgb.createRgbInvoice).not.toHaveBeenCalled();
  });

  it("creates a blinded invoice by default and says so in the prompt", async () => {
    const { request, rgb, handlers } = setup();
    const pending = request({ assetId: ASSET });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.params).toMatchObject({ witness: false });
    await pending;
    expect(rgb.createRgbInvoice).toHaveBeenCalledWith(expect.objectContaining({ witness: false }));
  });

  it("creates a witness invoice when asked and says so in the prompt", async () => {
    const { request, rgb, handlers } = setup();
    const pending = request({ witness: true });
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.params).toMatchObject({ witness: true, anyAsset: true });
    await expect(pending).resolves.toMatchObject({ invoice: "rgb:~/~/bcrt:utxob:x" });
    expect(rgb.createRgbInvoice).toHaveBeenCalledWith(expect.objectContaining({ witness: true }));
  });

  it("rejects a non-boolean witness flag with INVALID_PARAMS", async () => {
    const { request, rgb } = setup();
    const err = await rejectionOf(request({ witness: "yes" }));
    expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
    expect(rgb.createRgbInvoice).not.toHaveBeenCalled();
  });

  it.each([
    "Insufficient allocations",
    "InsufficientAllocationSlots",
    "No uncolored UTXOs are available (hint: call createutxos)",
    "NoAvailableUtxos",
  ])("codes a wallet with no free colorable UTXO (%s) as NO_AVAILABLE_UTXOS", async (raw) => {
    const createRgbInvoice = vi.fn();
    const { request, handlers } = setup(createRgbInvoice);
    createRgbInvoice.mockRejectedValueOnce(new Error(raw));
    const pending = request({ assetId: ASSET });
    await answerConfirmation(handlers, true);
    const err = await rejectionOf(pending);
    expect(providerRequestErrorCode(err)).toBe("NO_AVAILABLE_UTXOS");
    expect((err as Error).message).toMatch(/createUtxos/);
  });
});

describe("window.rgb createUtxos", () => {
  beforeEach(async () => {
    installChromeWindows();
    await clearStorage();
    await approveWebAppOrigin(ORIGIN);
  });

  it("prompts with the defaults and the estimated fee, then creates the UTXOs", async () => {
    const { request, rgb, handlers } = setup();
    const pending = request({}, "RGB_CREATE_UTXOS");
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.type).toBe("RGB_CREATE_UTXOS");
    expect(prompt.params).toEqual({ num: 3, size: 3000, totalSats: 9000, feeRate: 2 });
    await expect(pending).resolves.toEqual({ created: 3, size: 3000, feeRate: 2 });
    expect(rgb.createRgbUtxos).toHaveBeenCalledWith({
      num: 3,
      size: 3000,
      feeRate: 2,
      upTo: false,
    });
  });

  it("uses the page's num, size and feeRate", async () => {
    const { request, rgb, handlers } = setup();
    const pending = request({ num: 2, size: 5000, feeRate: 7 }, "RGB_CREATE_UTXOS");
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.params).toEqual({ num: 2, size: 5000, totalSats: 10000, feeRate: 7 });
    await expect(pending).resolves.toEqual({ created: 2, size: 5000, feeRate: 7 });
    expect(rgb.estimateRgbFee).not.toHaveBeenCalled();
  });

  it("spends nothing when the user declines", async () => {
    const { request, rgb, handlers } = setup();
    const pending = request({}, "RGB_CREATE_UTXOS");
    await answerConfirmation(handlers, false);
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(rgb.createRgbUtxos).not.toHaveBeenCalled();
  });

  it.each([
    { num: 0 },
    { num: 21 },
    { num: 1.5 },
    { size: 999 },
    { size: 2_000_000 },
    { feeRate: 0 },
    { feeRate: -1 },
    { feeRate: 1001 },
    { feeRate: Number.NaN },
  ])("rejects %o with INVALID_PARAMS before prompting", async (params) => {
    const { request, rgb } = setup();
    const err = await rejectionOf(request(params, "RGB_CREATE_UTXOS"));
    expect(providerRequestErrorCode(err)).toBe("INVALID_PARAMS");
    expect(rgb.createRgbUtxos).not.toHaveBeenCalled();
  });

  it("needs the sendBitcoin capability, not makeInvoice", async () => {
    await approveWebAppOrigin(ORIGIN, ["makeInvoice"]);
    const { request, rgb } = setup();
    await expect(request({}, "RGB_CREATE_UTXOS")).rejects.toThrow(/"sendBitcoin"/);
    expect(rgb.createRgbUtxos).not.toHaveBeenCalled();
  });

  it("rounds a fractional fee rate up to whole sat/vB", async () => {
    const { request, rgb, handlers } = setup();
    const pending = request({ feeRate: 2.1 }, "RGB_CREATE_UTXOS");
    const prompt = await answerConfirmation(handlers, true);
    expect(prompt.params).toMatchObject({ feeRate: 3 });
    await expect(pending).resolves.toMatchObject({ feeRate: 3 });
    expect(rgb.createRgbUtxos).toHaveBeenCalledWith(expect.objectContaining({ feeRate: 3 }));
  });

  it("refuses before prompting when the outputs exceed the spendable BTC", async () => {
    const { request, rgb } = setup();
    Object.assign(rgb, {
      getRgbDetailedBalance: vi.fn().mockResolvedValue({
        vanilla: { settled: 5000, future: 5000, spendable: 5000 },
        colored: { settled: 0, future: 0, spendable: 0 },
      }),
    });
    // Rejecting without an answered prompt shows none was opened.
    await expect(request({}, "RGB_CREATE_UTXOS")).rejects.toThrow(/Not enough on-chain BTC/);
    expect(rgb.createRgbUtxos).not.toHaveBeenCalled();
  });

  it("prompts first for a site that may not read balances", async () => {
    await approveWebAppOrigin(ORIGIN, ["sendBitcoin"]);
    const { request, rgb, handlers } = setup();
    const getRgbDetailedBalance = vi.fn().mockResolvedValue({
      vanilla: { settled: 5000, future: 5000, spendable: 5000 },
      colored: { settled: 0, future: 0, spendable: 0 },
    });
    Object.assign(rgb, { getRgbDetailedBalance });
    const pending = request({}, "RGB_CREATE_UTXOS");
    await answerConfirmation(handlers, false);
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(getRgbDetailedBalance).not.toHaveBeenCalled();
  });

  it("explains an underfunded wallet", async () => {
    const { request, rgb, handlers } = setup();
    rgb.createRgbUtxos.mockRejectedValueOnce(
      new Error("Insufficient bitcoin funds: needed 9500, available 100"),
    );
    const pending = request({}, "RGB_CREATE_UTXOS");
    await answerConfirmation(handlers, true);
    await expect(pending).rejects.toThrow(/Not enough on-chain BTC.*getAddress/);
  });
});
