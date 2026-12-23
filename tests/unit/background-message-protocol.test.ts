/**
 * Background message-protocol round-trip tests.
 *
 * Exercises the request -> dispatch -> response path for a representative set
 * of actions, without a real backend:
 *  - `handleRouteMessage` (src/background/routes.ts) — the pure route dispatcher
 *  - `handleWebAppRequest` (src/background/messages.ts) — the dApp-facing handler
 *
 * Adapters and the ProtocolManager are light mocks; the goal is to verify the
 * dispatcher routes each action to the right call and returns the right shape.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bech32 } from "@scure/base";

import { handleRouteMessage, UNHANDLED_ROUTE_MESSAGE } from "@/background/routes";
import { createBackgroundMessageHandlers } from "@/background/messages";
import {
  approveWebAppOrigin,
  checkAllowance,
  getOriginPermission,
  revokeWebAppOrigin,
  setNostrConsent,
  setNostrConsentPreset,
  setOriginMethods,
  setSpendingAllowance,
} from "@/background/permission-store";
import { getWalletMnemonic, setWalletMnemonic } from "@/background/session";
import type { MiddlewareDeps } from "@/background/middleware";
import { CapabilityError } from "@/protocols/types/base";
import { clearStorage } from "./setup";
import { SigHash, Transaction } from "@scure/btc-signer";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { signPsbt as signPsbtWithMnemonic } from "@/lib/wallet/psbt-signer";
import { makeBolt11 } from "../helpers/bolt11-fixture";

// LNURL-auth resolution/sign-and-GET hit the network; stub just those two so
// the regression test below can exercise the handler's control flow (the
// adapter-gate bypass) without real I/O. Everything else in the module stays
// real so other tests are unaffected.
const resolveLnurlPayParamsMock = vi.fn();
const requestLnurlPayInvoiceMock = vi.fn();
const resolveLnurlAuthMock = vi.fn();
const performLnurlAuthMock = vi.fn();
vi.mock("@/lib/transfers/lnurl", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/transfers/lnurl")>();
  return {
    ...actual,
    resolveLnurlPayParams: (...args: unknown[]) => resolveLnurlPayParamsMock(...args),
    requestLnurlPayInvoice: (...args: unknown[]) => requestLnurlPayInvoiceMock(...args),
    resolveLnurlAuth: (...args: unknown[]) => resolveLnurlAuthMock(...args),
    performLnurlAuth: (...args: unknown[]) => performLnurlAuthMock(...args),
  };
});

// `createBackgroundMessageHandlers` registers a `chrome.windows.onRemoved`
// listener at construction time; the shared setup mock only covers
// runtime/storage/offscreen, so stub `chrome.windows` here.
(globalThis as unknown as { chrome: Record<string, unknown> }).chrome.windows = {
  create: vi.fn().mockResolvedValue({ id: 1 }),
  remove: vi.fn().mockResolvedValue(undefined),
  onRemoved: { addListener: vi.fn() },
};
(globalThis as unknown as { chrome: Record<string, unknown> }).chrome.runtime = {
  ...((globalThis as unknown as { chrome: Record<string, unknown> }).chrome.runtime || {}),
  getURL: vi.fn((path: string) => `chrome-extension://test-extension-id/${path}`),
};

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

interface FakeAdapter {
  protocolName: string;
  isConnected: () => boolean;
  [method: string]: unknown;
}

function makeAdapter(protocolName: string, overrides: Record<string, unknown> = {}): FakeAdapter {
  return {
    protocolName,
    isConnected: () => true,
    ...overrides,
  };
}

/**
 * Build a minimal ProtocolManager + MiddlewareDeps. `adapters` keyed by
 * protocol; `active` selects the default adapter.
 */
function makeDeps(params: {
  adapters?: Partial<Record<"RGB" | "SPARK" | "ARKADE", FakeAdapter>>;
  active?: "RGB" | "SPARK" | "ARKADE";
  managerOverrides?: Record<string, unknown>;
}): { deps: MiddlewareDeps; ensureAdapterConnected: ReturnType<typeof vi.fn> } {
  const adapters = params.adapters ?? {};
  const active = params.active ?? "RGB";

  const protocolManager = {
    getAdapter(protocol: "RGB" | "SPARK" | "ARKADE") {
      const adapter = adapters[protocol];
      if (!adapter) throw new Error(`No adapter for ${protocol}`);
      return adapter;
    },
    getActiveAdapter() {
      return adapters[active];
    },
    getActiveProtocol() {
      return active;
    },
    getSupportedProtocols() {
      return Object.keys(adapters) as Array<"RGB" | "SPARK" | "ARKADE">;
    },
    ...params.managerOverrides,
  } as any;

  const ensureAdapterConnected = vi.fn().mockResolvedValue(undefined);
  return {
    deps: { protocolManager, ensureAdapterConnected },
    ensureAdapterConnected,
  };
}

// ---------------------------------------------------------------------------
// handleRouteMessage — route dispatcher
// ---------------------------------------------------------------------------

describe("handleRouteMessage", () => {
  it("returns UNHANDLED_ROUTE_MESSAGE for an action it does not own", async () => {
    const { deps } = makeDeps({ adapters: { RGB: makeAdapter("RGB") } });

    const result = await handleRouteMessage({
      action: "SOME_UNKNOWN_ACTION",
      data: {},
      deps,
    });

    expect(result).toBe(UNHANDLED_ROUTE_MESSAGE);
  });

  it("routes CREATE_INVOICE with an explicit protocol to that adapter", async () => {
    const createInvoice = vi.fn().mockResolvedValue({ invoice: "lnbc-spark", amount: 1000 });
    const { deps, ensureAdapterConnected } = makeDeps({
      adapters: { SPARK: makeAdapter("SPARK", { createInvoice }) },
      active: "SPARK",
    });

    const result = await handleRouteMessage({
      action: "CREATE_INVOICE",
      data: { protocol: "SPARK", amount: 1000 },
      deps,
    });

    expect(ensureAdapterConnected).toHaveBeenCalledWith("SPARK");
    // `protocol` is stripped before reaching the adapter.
    expect(createInvoice).toHaveBeenCalledWith({ amount: 1000 });
    expect(result).toEqual({ invoice: "lnbc-spark", amount: 1000 });
  });

  it("routes CREATE_INVOICE without a protocol through the ProtocolManager", async () => {
    const managerCreateInvoice = vi.fn().mockResolvedValue({ invoice: "lnbc-active" });
    const { deps } = makeDeps({
      adapters: { RGB: makeAdapter("RGB") },
      managerOverrides: { createInvoice: managerCreateInvoice },
    });

    const result = await handleRouteMessage({
      action: "CREATE_INVOICE",
      data: { amount: 500 },
      deps,
    });

    expect(managerCreateInvoice).toHaveBeenCalledWith({ amount: 500 });
    expect(result).toEqual({ invoice: "lnbc-active" });
  });

  it("routes SEND_PAYMENT with an explicit protocol and strips the protocol field", async () => {
    const sendPayment = vi.fn().mockResolvedValue({ status: "complete", preimage: "abc" });
    const { deps } = makeDeps({
      adapters: { SPARK: makeAdapter("SPARK", { sendPayment }) },
      active: "SPARK",
    });

    const result = await handleRouteMessage({
      action: "SEND_PAYMENT",
      data: { protocol: "SPARK", invoice: "lnbc1", amount: 42 },
      deps,
    });

    expect(sendPayment).toHaveBeenCalledWith({ invoice: "lnbc1", amount: 42 });
    expect(result).toEqual({ status: "complete", preimage: "abc" });
  });

  it("routes LIST_TRANSFERS through the ProtocolManager with the asset filter", async () => {
    const listTransactions = vi.fn().mockResolvedValue([{ txId: "t1" }]);
    const { deps } = makeDeps({
      adapters: { RGB: makeAdapter("RGB") },
      managerOverrides: { listTransactions },
    });

    const result = await handleRouteMessage({
      action: "LIST_TRANSFERS",
      data: { assetId: "rgb:abc" },
      deps,
    });

    expect(listTransactions).toHaveBeenCalledWith({ asset: "rgb:abc" });
    expect(result).toEqual([{ txId: "t1" }]);
  });

  it("routes GET_RECEIVE_ADDRESS to the resolved adapter", async () => {
    const getReceiveAddress = vi.fn().mockResolvedValue({ address: "bc1qxyz" });
    const { deps } = makeDeps({
      adapters: { RGB: makeAdapter("RGB", { getReceiveAddress }) },
      active: "RGB",
    });

    const result = await handleRouteMessage({
      action: "GET_RECEIVE_ADDRESS",
      data: {},
      deps,
    });

    expect(getReceiveAddress).toHaveBeenCalledWith(undefined);
    expect(result).toEqual({ address: "bc1qxyz" });
  });

  it("throws CapabilityError when an adapter lacks an optional method", async () => {
    // RGB adapter without `createSparkInvoice` — CREATE_SPARK_INVOICE must reject.
    const { deps } = makeDeps({
      adapters: { SPARK: makeAdapter("SPARK") },
      active: "SPARK",
    });

    await expect(
      handleRouteMessage({
        action: "CREATE_SPARK_INVOICE",
        data: {},
        deps,
      }),
    ).rejects.toBeInstanceOf(CapabilityError);
  });

  it("propagates adapter rejections unchanged", async () => {
    const sendPayment = vi.fn().mockRejectedValue(new Error("insufficient balance"));
    const { deps } = makeDeps({
      adapters: { SPARK: makeAdapter("SPARK", { sendPayment }) },
      active: "SPARK",
    });

    await expect(
      handleRouteMessage({
        action: "SEND_PAYMENT",
        data: { protocol: "SPARK", invoice: "lnbc1" },
        deps,
      }),
    ).rejects.toThrow("insufficient balance");
  });
});

// ---------------------------------------------------------------------------
// createBackgroundMessageHandlers — dApp-facing request handler
// ---------------------------------------------------------------------------

describe("createBackgroundMessageHandlers.handleWebAppRequest", () => {
  const ORIGIN = "https://app.example.com";
  const TEST_MNEMONIC =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

  function makeHandlers(
    adapter: FakeAdapter,
    active: "RGB" | "SPARK" | "ARKADE" = "RGB",
    options: {
      isWalletLocked?: () => Promise<boolean>;
      getWalletMnemonic?: () => string | null;
      activeAdapter?: FakeAdapter;
      rgbL1Adapter?: FakeAdapter;
    } = {},
  ) {
    const activeAdapter = options.activeAdapter ?? adapter;
    const { rgbL1Adapter } = options;
    const protocolManager = {
      getAdapter: (protocol?: string) =>
        protocol === "RGB_L1" && rgbL1Adapter ? rgbL1Adapter : adapter,
      isProtocolSupported: (protocol: string) => protocol !== "RGB_L1" || Boolean(rgbL1Adapter),
      getActiveAdapter: () => activeAdapter,
      getActiveProtocol: () => active,
      getSupportedProtocols: () => [active],
      sendPayment: (request: unknown) => {
        if (typeof adapter.sendPayment !== "function") throw new Error("sendPayment not supported");
        return adapter.sendPayment(request);
      },
      payKeysend: (request: unknown) => {
        if (typeof adapter.payKeysend !== "function") throw new Error("Keysend not supported");
        return adapter.payKeysend(request);
      },
      decodeInvoice: async (invoice: string) => {
        if (typeof adapter.decodeInvoice !== "function") throw new Error("decode not supported");
        return adapter.decodeInvoice(invoice);
      },
      getPaymentStatus: async (paymentHash: string) => {
        if (typeof adapter.getPaymentStatus !== "function") throw new Error("status unavailable");
        return adapter.getPaymentStatus(paymentHash);
      },
    } as any;

    return createBackgroundMessageHandlers({
      protocolManager,
      saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
      isWalletLocked: options.isWalletLocked ?? vi.fn().mockResolvedValue(false),
      getWalletMnemonic: options.getWalletMnemonic ?? getWalletMnemonic,
      ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
    });
  }

  async function approvePendingConfirmation(
    handlers: ReturnType<typeof makeHandlers>,
    responseData?: Record<string, unknown>,
    beforeApprove?: (pending: Record<string, unknown>) => void,
  ): Promise<Record<string, unknown>> {
    let pendingConfirmation: Record<string, unknown> | undefined;

    // The confirmation queue is persisted as a record keyed by requestId in
    // chrome.storage.session (falling back to local); pick the newest entry.
    const readNewestPending = async (): Promise<Record<string, unknown> | undefined> => {
      for (const area of [chrome.storage.session, chrome.storage.local]) {
        if (!area) continue;
        const stored = await area.get("pendingConfirmations");
        const record = stored.pendingConfirmations as
          Record<string, Record<string, unknown>> | undefined;
        const entries = record && typeof record === "object" ? Object.values(record) : [];
        if (entries.length > 0) {
          entries.sort((a, b) => ((b.timestamp as number) ?? 0) - ((a.timestamp as number) ?? 0));
          return entries[0];
        }
      }
      return undefined;
    };

    await vi.waitFor(async () => {
      pendingConfirmation = await readNewestPending();
      expect(pendingConfirmation?.requestId).toEqual(expect.stringMatching(/^confirmation_/));
    });

    beforeApprove?.(pendingConfirmation!);

    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: pendingConfirmation!.requestId as string,
      responseData,
    });

    return pendingConfirmation!;
  }

  beforeEach(() => {
    clearStorage();
    setWalletMnemonic(TEST_MNEMONIC);
    vi.clearAllMocks();
  });

  it.each([
    [
      "wallet session changes",
      async () => {
        setWalletMnemonic(null);
        setWalletMnemonic(TEST_MNEMONIC);
      },
    ],
    ["Nostr consent preset changes", () => setNostrConsentPreset(ORIGIN, "all")],
  ])("cancels a pending site signature when the %s", async (_label, change) => {
    await approveWebAppOrigin(ORIGIN, ["nostr"]);
    // Raw Schnorr signing is opt-in per site; every request still prompts.
    await setNostrConsent(ORIGIN, { schnorr: true });
    const handlers = makeHandlers(makeAdapter("RGB"));
    const request = handlers.handleWebAppRequest({
      type: "NOSTR_SIGN_SCHNORR",
      params: { sigHash: "00".repeat(32) },
      origin: ORIGIN,
    });
    const cancelled = expect(request).rejects.toMatchObject({ code: "AUTHORITY_CHANGED" });

    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalled());
    await change();

    await cancelled;
    expect(chrome.windows.remove).toHaveBeenCalledWith(1);
  });

  it.each([
    ["origin is revoked", () => revokeWebAppOrigin(ORIGIN)],
    ["payment capability is removed", () => setOriginMethods(ORIGIN, ["sendBitcoin"])],
  ])("cancels a pending site payment when the %s", async (_title, invalidate) => {
    await approveWebAppOrigin(ORIGIN, ["sendPayment"]);
    const sendPayment = vi.fn();
    const handlers = makeHandlers(makeAdapter("RGB", { sendPayment, ...onMainnet() }));
    const request = handlers.handleWebAppRequest({
      type: "WEBLN_SEND_PAYMENT",
      params: { paymentRequest: TEST_INVOICE },
      origin: ORIGIN,
    });
    const cancelled = expect(request).rejects.toMatchObject({ code: "AUTHORITY_CHANGED" });

    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalled());
    await invalidate();

    await cancelled;
    expect(chrome.windows.remove).toHaveBeenCalledWith(1);
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("requires unlock before a spending allowance can skip confirmation", async () => {
    const sendPayment = vi.fn();
    const handlers = makeHandlers(makeAdapter("RGB", { sendPayment }), "RGB", {
      isWalletLocked: vi.fn().mockResolvedValue(true),
      getWalletMnemonic: () => null,
    });
    await approveWebAppOrigin(ORIGIN);

    const request = handlers.handleWebAppRequest({
      type: "WEBLN_SEND_PAYMENT",
      params: { paymentRequest: "lnbc1ptestinvoice" },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    const unlockPrompt = await approvePendingConfirmation(handlers);

    expect(unlockPrompt.type).toBe("UNLOCK_WALLET");
    await expect(request).rejects.toThrow("Wallet is locked");
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("rejects an unknown request type before any downstream call", async () => {
    const handlers = makeHandlers(makeAdapter("RGB"));

    await expect(
      handlers.handleWebAppRequest({
        type: "TOTALLY_BOGUS",
        params: {},
        origin: ORIGIN,
      }),
    ).rejects.toThrow("Unknown request type: TOTALLY_BOGUS");
  });

  // A connected site still cannot initiate a swap on the user's behalf.
  // See also tests/unit/webapp-allowlist.test.ts.
  it("refuses maker and swap routes from an approved page", async () => {
    const handlers = makeHandlers(makeAdapter("RGB"));
    await approveWebAppOrigin(ORIGIN);

    for (const type of [
      "MAKER_V2_QUOTE_SUBMARINE",
      "MAKER_V2_FUND_SUBMARINE",
      "INIT_SWAP",
      "EXECUTE_SWAP",
      "ARK_INTENTS_FUND_SEND",
      "ORCHESTRA_SUBMIT_ORDER",
    ]) {
      await expect(
        handlers.handleWebAppRequest({ type, params: {}, origin: ORIGIN }),
      ).rejects.toThrow(`Unknown request type: ${type}`);
    }
  });

  it("rejects a request with no origin", async () => {
    const handlers = makeHandlers(makeAdapter("RGB"));

    await expect(
      handlers.handleWebAppRequest({ type: "GET_NODE_INFO", params: {} }),
    ).rejects.toThrow("Unable to determine request origin");
  });

  it("GET_NODE_INFO returns the adapter node info for a connected adapter", async () => {
    await approveWebAppOrigin(ORIGIN);
    const getNodeInfo = vi.fn().mockResolvedValue({ pubkey: "02abc", num_channels: 2 });
    const handlers = makeHandlers(makeAdapter("RGB", { getNodeInfo }));

    const result = await handlers.handleWebAppRequest({
      type: "GET_NODE_INFO",
      params: {},
      origin: ORIGIN,
    });

    expect(getNodeInfo).toHaveBeenCalledOnce();
    expect(result).toEqual({ pubkey: "02abc", num_channels: 2 });
  });

  it("WEBBTC_GET_INFO returns WebBTC node and network details to an approved origin", async () => {
    await approveWebAppOrigin(ORIGIN);
    const getNodeInfo = vi.fn().mockResolvedValue({ alias: "Test Node", pubkey: "02abc" });
    const getConnectionInfo = vi.fn().mockResolvedValue({ network: "signet" });
    const handlers = makeHandlers(
      makeAdapter("RGB", { getNodeInfo, getConnectionInfo, sendBtcOnchain: vi.fn() }),
    );

    const result = await handlers.handleWebAppRequest({
      type: "WEBBTC_GET_INFO",
      params: {},
      origin: ORIGIN,
    });

    expect(getNodeInfo).toHaveBeenCalledOnce();
    expect(getConnectionInfo).toHaveBeenCalledOnce();
    expect(result).toEqual({
      node: { alias: "Test Node", pubkey: "02abc" },
      network: "signet",
      methods: [
        "enable",
        "getInfo",
        "getAddress",
        "sendPayment",
        "signMessage",
        "finalizePsbt",
        "broadcastTransaction",
        "sendTransaction",
      ],
    });
  });

  function makeAddressHandlers(adapters: Record<string, FakeAdapter>, active = "SPARK") {
    const protocolManager = {
      getAdapter: (protocol: string) => {
        const adapter = adapters[protocol];
        if (!adapter) throw new Error(`No adapter for ${protocol}`);
        return adapter;
      },
      getActiveAdapter: () => adapters[active],
      getActiveProtocol: () => active,
      getSupportedProtocols: () => Object.keys(adapters),
    } as unknown as Parameters<typeof createBackgroundMessageHandlers>[0]["protocolManager"];
    return createBackgroundMessageHandlers({
      protocolManager,
      saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
      isWalletLocked: vi.fn().mockResolvedValue(false),
      getWalletMnemonic,
      ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
    });
  }

  it("WEBBTC_GET_ADDRESS returns the on-chain BTC account address, not the active layer's", async () => {
    await approveWebAppOrigin(ORIGIN);
    const sparkAddress = vi.fn().mockResolvedValue({ address: "sprt1q", format: "SPARK_ADDRESS" });
    const l1Address = vi.fn().mockResolvedValue({ address: "tb1qonchain", format: "BTC_ADDRESS" });
    const handlers = makeAddressHandlers({
      SPARK: makeAdapter("SPARK", { getReceiveAddress: sparkAddress }),
      RGB_L1: makeAdapter("RGB_L1", { getReceiveAddress: l1Address }),
    });

    const result = await handlers.handleWebAppRequest({
      type: "WEBBTC_GET_ADDRESS",
      params: {},
      origin: ORIGIN,
    });

    expect(result).toEqual({ address: "tb1qonchain" });
    expect(sparkAddress).not.toHaveBeenCalled();
  });

  it("WEBBTC_GET_ADDRESS fails with NO_ONCHAIN_ACCOUNT when no on-chain account is connected", async () => {
    await approveWebAppOrigin(ORIGIN);
    const arkAddress = vi.fn().mockResolvedValue({ address: "tark1q", format: "ARKADE_ADDRESS" });
    const handlers = makeAddressHandlers(
      { ARKADE: makeAdapter("ARKADE", { getReceiveAddress: arkAddress }) },
      "ARKADE",
    );

    await expect(
      handlers.handleWebAppRequest({ type: "WEBBTC_GET_ADDRESS", params: {}, origin: ORIGIN }),
    ).rejects.toMatchObject({ code: "NO_ONCHAIN_ACCOUNT" });
    expect(arkAddress).not.toHaveBeenCalled();
  });

  it("WEBBTC_GET_ADDRESS with a protocol hint answers from that account, not the active one", async () => {
    await approveWebAppOrigin(ORIGIN);
    const activeAddress = vi.fn().mockResolvedValue({ address: "tb1qactive" });
    const liquidAddress = vi
      .fn()
      .mockResolvedValue({ address: "tlq1qliquid", format: "LIQUID_ADDRESS" });
    const handlers = makeAddressHandlers(
      {
        RGB: makeAdapter("RGB", { getReceiveAddress: activeAddress }),
        LIQUID: makeAdapter("LIQUID", { getReceiveAddress: liquidAddress }),
      },
      "RGB",
    );

    const result = await handlers.handleWebAppRequest({
      type: "WEBBTC_GET_ADDRESS",
      params: { protocol: "LIQUID" },
      origin: ORIGIN,
    });

    expect(result).toEqual({ address: "tlq1qliquid" });
    expect(liquidAddress).toHaveBeenCalledOnce();
    expect(activeAddress).not.toHaveBeenCalled();

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBBTC_GET_ADDRESS",
        params: { protocol: "SPARK" },
        origin: ORIGIN,
      }),
    ).rejects.toThrow("not enabled");
  });

  it("WEBBTC_GET_ADDRESS for Arkade returns its boarding address", async () => {
    await approveWebAppOrigin(ORIGIN);
    const arkAddress = vi.fn(async (assetId?: string) =>
      assetId === "boarding"
        ? { address: "tb1pboarding", format: "BTC_ADDRESS" }
        : { address: "tark1q", format: "ARKADE_ADDRESS" },
    );
    const handlers = makeAddressHandlers(
      { ARKADE: makeAdapter("ARKADE", { getReceiveAddress: arkAddress }) },
      "ARKADE",
    );

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBBTC_GET_ADDRESS",
        params: { protocol: "ARKADE" },
        origin: ORIGIN,
      }),
    ).resolves.toEqual({ address: "tb1pboarding" });
  });

  it.each([
    "GET_NODE_INFO",
    "GET_INFO",
    "GET_ADDRESS",
    "WEBLN_GET_INFO",
    "WEBBTC_GET_INFO",
    "WEBBTC_GET_ADDRESS",
  ])("%s is refused for an origin that never called enable()", async (type) => {
    const getNodeInfo = vi.fn().mockResolvedValue({ alias: "Test Node", pubkey: "02abc" });
    const getReceiveAddress = vi.fn().mockResolvedValue({ address: "tb1qsecret" });
    const handlers = makeHandlers(makeAdapter("RGB", { getNodeInfo, getReceiveAddress }));

    await expect(
      handlers.handleWebAppRequest({ type, params: {}, origin: ORIGIN }),
    ).rejects.toThrow("Website is not connected");
    expect(getNodeInfo).not.toHaveBeenCalled();
    expect(getReceiveAddress).not.toHaveBeenCalled();
  });

  it("WEBBTC_GET_ADDRESS protocol probing gets the same refusal for every protocol when unapproved", async () => {
    const getReceiveAddress = vi.fn().mockResolvedValue({ address: "tb1qsecret" });
    const handlers = makeHandlers(makeAdapter("RGB", { getReceiveAddress }));

    const errors = await Promise.all(
      ["RGB", "SPARK", "LIQUID"].map((protocol) =>
        handlers
          .handleWebAppRequest({ type: "WEBBTC_GET_ADDRESS", params: { protocol }, origin: ORIGIN })
          .then(
            () => "resolved",
            (err: Error) => err.message,
          ),
      ),
    );

    expect(new Set(errors).size).toBe(1);
    expect(errors[0]).toContain("Website is not connected");
    expect(getReceiveAddress).not.toHaveBeenCalled();
  });

  it("WEBLN_KEYSEND prompts and sends a keysend payment in millisatoshis", async () => {
    await approveWebAppOrigin(ORIGIN);
    const payKeysend = vi.fn().mockResolvedValue({
      preimage: "preimage123",
      paymentHash: "hash123",
      fee: 1,
      amount: 21,
    });
    const handlers = makeHandlers(makeAdapter("RGB", { payKeysend }), "RGB");

    const request = handlers.handleWebAppRequest({
      type: "WEBLN_KEYSEND",
      params: { destination: `02${"a".repeat(64)}`, amount: 21 },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    const confirmation = await approvePendingConfirmation(handlers);

    await expect(request).resolves.toEqual({
      preimage: "preimage123",
      paymentHash: "hash123",
      fee: 1,
      amount: 21,
    });
    expect(confirmation).toMatchObject({
      type: "WEBLN_SEND_PAYMENT",
      domain: "app.example.com",
      params: { amountSats: 21, destination: `02${"a".repeat(64)}`, layer: "RGB" },
    });
    expect(payKeysend).toHaveBeenCalledWith({ pubkey: `02${"a".repeat(64)}`, amount: 21000 });
  });

  it("WEBBTC_SEND_TRANSACTION prompts and calls sendBtcOnchain with address and amount", async () => {
    await approveWebAppOrigin(ORIGIN);
    const sendBtcOnchain = vi.fn().mockResolvedValue({ txid: "tx123" });
    const handlers = makeHandlers(
      makeAdapter("RGB", { sendBtcOnchain, listTransactions: vi.fn().mockResolvedValue([]) }),
    );

    const request = handlers.handleWebAppRequest({
      type: "WEBBTC_SEND_TRANSACTION",
      params: { address: "tb1qdestination", amount: 1234 },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    const confirmation = await approvePendingConfirmation(handlers);

    await expect(request).resolves.toEqual({ txid: "tx123" });
    expect(confirmation).toMatchObject({
      type: "WEBBTC_SEND_TRANSACTION",
      domain: "app.example.com",
      params: { address: "tb1qdestination", amountSats: 1234, layer: "RGB" },
    });
    expect(sendBtcOnchain).toHaveBeenCalledWith({ address: "tb1qdestination", amount: 1234 });
  });

  it("WEBBTC_SEND_PAYMENT routes BIP-21 on-chain requests to sendBtcOnchain", async () => {
    await approveWebAppOrigin(ORIGIN, ["sendBitcoin"]);
    const sendBtcOnchain = vi.fn().mockResolvedValue({ txid: "tx123" });
    const handlers = makeHandlers(
      makeAdapter("RGB", { sendBtcOnchain, listTransactions: vi.fn().mockResolvedValue([]) }),
    );

    const request = handlers.handleWebAppRequest({
      type: "WEBBTC_SEND_PAYMENT",
      params: { paymentRequest: "bitcoin:tb1qdestination?amount=0.00001234" },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    const confirmation = await approvePendingConfirmation(handlers);

    await expect(request).resolves.toEqual({ txid: "tx123" });
    expect(confirmation).toMatchObject({
      type: "WEBBTC_SEND_TRANSACTION",
      domain: "app.example.com",
      params: { address: "tb1qdestination", amountSats: 1234 },
    });
    expect(sendBtcOnchain).toHaveBeenCalledWith({ address: "tb1qdestination", amount: 1234 });
  });

  const decodeAmountInvoice = vi.fn().mockResolvedValue({ amount: 21, paymentHash: "hash123" });
  const TEST_INVOICE = makeBolt11({ amount: "210n" });
  const AMOUNTLESS_INVOICE = makeBolt11();
  const onMainnet = () => ({
    getConnectionInfo: vi.fn().mockResolvedValue({ network: "mainnet" }),
  });

  it("WEBBTC_SEND_PAYMENT rejects zero-amount Lightning invoices before reserving", async () => {
    await approveWebAppOrigin(ORIGIN);
    const sendPayment = vi.fn();
    const handlers = makeHandlers(makeAdapter("RGB", { sendPayment, ...onMainnet() }));

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBBTC_SEND_PAYMENT",
        params: { paymentRequest: `lightning:${AMOUNTLESS_INVOICE}` },
        origin: ORIGIN,
        domain: "app.example.com",
      }),
    ).rejects.toThrow("Zero-amount invoices are not supported");
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("WEBBTC_SEND_PAYMENT routes Lightning invoices to sendPayment", async () => {
    await approveWebAppOrigin(ORIGIN, ["sendPayment"]);
    const sendPayment = vi.fn().mockResolvedValue({
      preimage: "preimage123",
      paymentHash: "hash123",
      fee: 1,
      amount: 21,
    });
    const handlers = makeHandlers(
      makeAdapter("RGB", { sendPayment, decodeInvoice: decodeAmountInvoice, ...onMainnet() }),
    );

    const request = handlers.handleWebAppRequest({
      type: "WEBBTC_SEND_PAYMENT",
      params: { paymentRequest: `lightning:${TEST_INVOICE}` },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    const confirmation = await approvePendingConfirmation(handlers);

    await expect(request).resolves.toEqual({
      preimage: "preimage123",
      paymentHash: "hash123",
      fee: 1,
      amount: 21,
    });
    expect(confirmation).toMatchObject({
      type: "WEBLN_SEND_PAYMENT",
      domain: "app.example.com",
      params: { invoice: TEST_INVOICE },
    });
    expect(sendPayment).toHaveBeenCalledWith({ invoice: TEST_INVOICE });
  });

  it("WEBBTC_SEND_PAYMENT prefers a BIP-21 Lightning fallback when present", async () => {
    await approveWebAppOrigin(ORIGIN, ["sendPayment"]);
    const sendBtcOnchain = vi.fn();
    const sendPayment = vi.fn().mockResolvedValue({
      preimage: "preimage123",
      paymentHash: "hash123",
      fee: 1,
      amount: 21,
    });
    const handlers = makeHandlers(
      makeAdapter("RGB", {
        sendBtcOnchain,
        sendPayment,
        decodeInvoice: decodeAmountInvoice,
        ...onMainnet(),
      }),
    );

    const request = handlers.handleWebAppRequest({
      type: "WEBBTC_SEND_PAYMENT",
      params: {
        paymentRequest: `bitcoin:tb1qdestination?amount=0.00001234&lightning=${TEST_INVOICE}`,
      },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    await approvePendingConfirmation(handlers);

    await expect(request).resolves.toMatchObject({ preimage: "preimage123" });
    expect(sendPayment).toHaveBeenCalledWith({ invoice: TEST_INVOICE });
    expect(sendBtcOnchain).not.toHaveBeenCalled();
  });

  it.each([
    ["BOLT11", TEST_INVOICE],
    ["BIP-21 fallback", `bitcoin:tb1qdestination?amount=0.00001234&lightning=${TEST_INVOICE}`],
  ])("WEBBTC_SEND_PAYMENT requires Lightning authority for %s", async (_kind, paymentRequest) => {
    await approveWebAppOrigin(ORIGIN, ["sendBitcoin"]);
    await setSpendingAllowance(ORIGIN, "BTC", 1_000);
    const sendBtcOnchain = vi.fn();
    const sendPayment = vi.fn();
    const decodeInvoice = vi.fn();
    const handlers = makeHandlers(
      makeAdapter("RGB", { sendBtcOnchain, sendPayment, decodeInvoice }),
    );

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBBTC_SEND_PAYMENT",
        params: { paymentRequest },
        origin: ORIGIN,
      }),
    ).rejects.toThrow('not permitted to use "sendPayment"');
    expect(decodeInvoice).not.toHaveBeenCalled();
    expect(sendPayment).not.toHaveBeenCalled();
    expect(sendBtcOnchain).not.toHaveBeenCalled();
    expect((await getOriginPermission(ORIGIN))?.allowances?.BTC.spent).toBe(0);
  });

  it("WEBLN_SEND_PAYMENT rejects a malformed invoice before the allowance or a prompt", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const sendPayment = vi.fn();
    const decodeInvoice = vi.fn().mockResolvedValue({ amount: 100 });
    const handlers = makeHandlers(makeAdapter("RGB", { sendPayment, decodeInvoice }));

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBLN_SEND_PAYMENT",
        params: { paymentRequest: "lnbc1u1pgarbageinvoice" },
        origin: ORIGIN,
        domain: "app.example.com",
      }),
    ).rejects.toMatchObject({ code: "INVALID_PARAMS", message: "Invalid Lightning invoice" });
    expect(decodeInvoice).not.toHaveBeenCalled();
    expect(sendPayment).not.toHaveBeenCalled();
    expect(chrome.windows.create).not.toHaveBeenCalled();
    expect((await checkAllowance(ORIGIN, "BTC", 1)).remaining).toBe(9_999);
  });

  it.each([
    ["WEBLN_SEND_PAYMENT", "paymentRequest"],
    ["REQUEST_PAYMENT", "invoice"],
    ["WEBBTC_SEND_PAYMENT", "paymentRequest"],
  ])("%s charges a whole-sat allowance for the full signed principal", async (type, invoiceKey) => {
    await approveWebAppOrigin(ORIGIN, ["sendPayment"]);
    // Each promptless payment also reserves the 1,000-sat fee cap, settled to the 0-sat fee.
    await setSpendingAllowance(ORIGIN, "BTC", 1_007);
    const sendPayment = vi
      .fn()
      .mockResolvedValue({ preimage: "test-payment", fee: 0, feeKnown: true, status: "confirmed" });
    const decodeInvoice = vi.fn().mockResolvedValue({
      amount: 1,
      paymentHash: "test-hash",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    const handlers = makeHandlers(
      makeAdapter("SPARK", { sendPayment, decodeInvoice, ...onMainnet() }),
      "SPARK",
    );
    const request = (invoice: string) =>
      handlers.handleWebAppRequest({ type, params: { [invoiceKey]: invoice }, origin: ORIGIN });

    for (const [amountMsat, cumulativeSats] of [
      [1000, 1],
      [1001, 3],
      [1999, 5],
      [2000, 7],
    ]) {
      const invoice = makeBolt11({ amount: `${amountMsat * 10}p` });
      await expect(request(invoice)).resolves.toMatchObject({ preimage: "test-payment" });
      expect(sendPayment).toHaveBeenLastCalledWith({ invoice, maxFeeSats: 1000 });
      expect((await getOriginPermission(ORIGIN))?.allowances?.BTC.spent).toBe(cumulativeSats);
    }

    await setSpendingAllowance(ORIGIN, "BTC", 1);
    const overBudget = makeBolt11({ amount: "10010p" });
    const pending = request(overBudget);
    const confirmation = await approvePendingConfirmation(handlers, undefined, () => {
      expect(sendPayment).toHaveBeenCalledTimes(4);
    });
    expect(confirmation).toMatchObject({ params: { amountSats: 2, amountMsat: 1001 } });
    await expect(pending).resolves.toMatchObject({ preimage: "test-payment" });
    expect((await getOriginPermission(ORIGIN))?.allowances?.BTC.spent).toBe(0);

    await setSpendingAllowance(ORIGIN, "BTC", 1_002);
    const { ProtocolError } = await import("@/protocols/types/base");
    sendPayment.mockRejectedValueOnce(
      new ProtocolError("Payment unavailable", "SPARK", "NOT_SUPPORTED"),
    );
    await expect(request(makeBolt11({ amount: "19990p" }))).rejects.toThrow("Payment unavailable");
    expect((await getOriginPermission(ORIGIN))?.allowances?.BTC.spent).toBe(0);
  });

  it("WEBLN_SEND_PAYMENT rejects an invoice for another network than the active wallet", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const sendPayment = vi.fn();
    const handlers = makeHandlers(
      makeAdapter("SPARK", {
        sendPayment,
        decodeInvoice: decodeAmountInvoice,
        getConnectionInfo: vi.fn().mockResolvedValue({ network: "regtest" }),
      }),
      "SPARK",
    );

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBLN_SEND_PAYMENT",
        params: { paymentRequest: TEST_INVOICE },
        origin: ORIGIN,
        domain: "app.example.com",
      }),
    ).rejects.toMatchObject({
      code: "INVALID_PARAMS",
      message: expect.stringMatching(/wallet used by sites \(Spark\) is on regtest/),
    });
    expect(sendPayment).not.toHaveBeenCalled();
    expect(chrome.windows.create).not.toHaveBeenCalled();
  });

  it.each(["WEBLN_LNURL", "LNURL_PAY"])(
    "%s validates callback invoices before spending",
    async (type) => {
      await approveWebAppOrigin(ORIGIN);
      await setSpendingAllowance(ORIGIN, "BTC", 10_000);
      const sendPayment = vi.fn();
      const handlers = makeHandlers(
        makeAdapter("RGB", { sendPayment, decodeInvoice: decodeAmountInvoice }),
      );
      resolveLnurlPayParamsMock.mockResolvedValue({ params: { min: 1000 } });
      for (const invoice of [
        "lnbc1garbage",
        makeBolt11({ hrp: "tb", amount: "210n" }),
        makeBolt11({ amount: "210n", timestamp: 1_700_000_000, expirySeconds: 60 }),
      ]) {
        requestLnurlPayInvoiceMock.mockResolvedValue({
          paymentRequest: invoice,
          amountMsat: 21000,
        });
        await expect(
          handlers.handleWebAppRequest({
            type,
            params: { lnurl: "pay@example.com", amount: 21 },
            origin: ORIGIN,
            domain: "app.example.com",
          }),
        ).rejects.toMatchObject({ code: "INVALID_PARAMS" });
        expect((await checkAllowance(ORIGIN, "BTC", 1)).remaining).toBe(9_999);
      }
      expect(sendPayment).not.toHaveBeenCalled();
      expect(chrome.windows.create).not.toHaveBeenCalled();
    },
  );

  it("keeps the exact LNURL millisatoshis alongside the rounded approval amount", async () => {
    await approveWebAppOrigin(ORIGIN);
    const preimage = "aa".repeat(32);
    const invoice = makeBolt11({ amount: "19990p", preimage });
    resolveLnurlPayParamsMock.mockResolvedValue({ params: { min: 1999 } });
    requestLnurlPayInvoiceMock.mockResolvedValue({ paymentRequest: invoice, amountMsat: 1999 });
    const sendPayment = vi.fn().mockResolvedValue({ preimage });
    const handlers = makeHandlers(makeAdapter("RGB", { sendPayment, ...onMainnet() }));
    const pending = handlers.handleWebAppRequest({
      type: "LNURL_PAY",
      params: { lnurl: "pay@example.com" },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    const settled = expect(pending).resolves.toMatchObject({ preimage });
    const review = await approvePendingConfirmation(handlers);
    expect(review.params).toMatchObject({ amountSats: 2, amountMsat: 1999 });
    await settled;
  });

  it("WEBLN_SEND_PAYMENT rejects an expired invoice", async () => {
    await approveWebAppOrigin(ORIGIN);
    const sendPayment = vi.fn();
    const handlers = makeHandlers(
      makeAdapter("RGB", { sendPayment, decodeInvoice: decodeAmountInvoice }),
    );

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBLN_SEND_PAYMENT",
        params: {
          paymentRequest: makeBolt11({
            amount: "210n",
            timestamp: 1_700_000_000,
            expirySeconds: 60,
          }),
        },
        origin: ORIGIN,
        domain: "app.example.com",
      }),
    ).rejects.toMatchObject({ code: "INVALID_PARAMS", message: "Lightning invoice has expired" });
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("WEBLN_SEND_PAYMENT spends a valid invoice on the active network from the allowance", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const sendPayment = vi
      .fn()
      .mockResolvedValue({ preimage: "preimage123", paymentHash: "hash123" });
    const handlers = makeHandlers(
      makeAdapter("SPARK", {
        sendPayment,
        decodeInvoice: decodeAmountInvoice,
        getConnectionInfo: vi.fn().mockResolvedValue({ network: "mainnet" }),
      }),
      "SPARK",
    );

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBLN_SEND_PAYMENT",
        params: { paymentRequest: TEST_INVOICE },
        origin: ORIGIN,
        domain: "app.example.com",
      }),
    ).resolves.toMatchObject({ preimage: "preimage123" });
    expect(sendPayment).toHaveBeenCalledWith({ invoice: TEST_INVOICE, maxFeeSats: 1000 });
  });

  const RGB_ASSET_ID = "rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd";

  it.each([
    ["WEBLN_SEND_PAYMENT", "paymentRequest"],
    ["REQUEST_PAYMENT", "invoice"],
    ["WEBBTC_SEND_PAYMENT", "paymentRequest"],
  ])(
    "%s refuses an invoice that carries an RGB asset before the budget or a prompt",
    async (type, invoiceKey) => {
      await approveWebAppOrigin(ORIGIN, ["sendPayment"]);
      await setSpendingAllowance(ORIGIN, "BTC", 10_000);
      const sendPayment = vi.fn();
      const decodeInvoice = vi.fn().mockResolvedValue({
        amount: 21,
        paymentHash: "hash123",
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        asset_id: RGB_ASSET_ID,
        asset_amount: 42,
      });
      const handlers = makeHandlers(
        makeAdapter("RGB_LN", { sendPayment, decodeInvoice, ...onMainnet() }),
        "RGB_LN" as "RGB",
      );

      await expect(
        handlers.handleWebAppRequest({
          type,
          params: { [invoiceKey]: TEST_INVOICE },
          origin: ORIGIN,
          domain: "app.example.com",
        }),
      ).rejects.toMatchObject({
        code: "METHOD_NOT_SUPPORTED",
        message: expect.stringContaining("window.rgb.payLnInvoice()"),
      });
      expect(sendPayment).not.toHaveBeenCalled();
      expect(chrome.windows.create).not.toHaveBeenCalled();
      expect((await checkAllowance(ORIGIN, "BTC", 1)).remaining).toBe(9_999);
    },
  );

  it("LNURL_PAY refuses a callback invoice that carries an RGB asset", async () => {
    await approveWebAppOrigin(ORIGIN);
    const sendPayment = vi.fn();
    const decodeInvoice = vi.fn().mockResolvedValue({ amount: 21, assetId: RGB_ASSET_ID });
    resolveLnurlPayParamsMock.mockResolvedValue({ params: { min: 21_000 } });
    requestLnurlPayInvoiceMock.mockResolvedValue({
      paymentRequest: TEST_INVOICE,
      amountMsat: 21_000,
    });
    const handlers = makeHandlers(
      makeAdapter("RGB_LN", { sendPayment, decodeInvoice, ...onMainnet() }),
      "RGB_LN" as "RGB",
    );

    await expect(
      handlers.handleWebAppRequest({
        type: "LNURL_PAY",
        params: { lnurl: "pay@example.com", amount: 21 },
        origin: ORIGIN,
        domain: "app.example.com",
      }),
    ).rejects.toMatchObject({ code: "METHOD_NOT_SUPPORTED" });
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("WEBLN_SEND_PAYMENT asks for confirmation when the account cannot cap its routing fee", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const sendPayment = vi.fn().mockResolvedValue({
      preimage: "preimage123",
      paymentHash: "hash123",
      status: "confirmed",
    });
    const handlers = makeHandlers(
      makeAdapter("RGB_LN", { sendPayment, decodeInvoice: decodeAmountInvoice, ...onMainnet() }),
      "RGB_LN" as "RGB",
    );

    const request = handlers.handleWebAppRequest({
      type: "WEBLN_SEND_PAYMENT",
      params: { paymentRequest: TEST_INVOICE },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    const confirmation = await approvePendingConfirmation(handlers);

    await expect(request).resolves.toMatchObject({ preimage: "preimage123" });
    expect(confirmation).toMatchObject({
      params: { allowance: { assetId: "BTC", remaining: 10_000 } },
    });
    expect(sendPayment).toHaveBeenCalledWith({ invoice: TEST_INVOICE });
    expect((await getOriginPermission(ORIGIN))?.allowances?.BTC.spent).toBe(0);
  });

  it("WEBLN_KEYSEND asks for confirmation even within a budget", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const payKeysend = vi.fn().mockResolvedValue({
      preimage: "preimage123",
      paymentHash: "hash123",
      fee: 0,
      amount: 21,
      status: "confirmed",
    });
    const handlers = makeHandlers(makeAdapter("SPARK", { payKeysend }), "SPARK");

    const request = handlers.handleWebAppRequest({
      type: "WEBLN_KEYSEND",
      params: { destination: `02${"a".repeat(64)}`, amount: 21 },
      origin: ORIGIN,
    });
    await approvePendingConfirmation(handlers);

    await expect(request).resolves.toMatchObject({ preimage: "preimage123" });
    expect((await getOriginPermission(ORIGIN))?.allowances?.BTC.spent).toBe(0);
  });

  it("WEBLN_SEND_PAYMENT charges the settled fee instead of the fee cap", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const sendPayment = vi.fn().mockResolvedValue({
      preimage: "preimage123",
      paymentHash: "hash123",
      fee: 3,
      status: "confirmed",
    });
    const handlers = makeHandlers(
      makeAdapter("SPARK", { sendPayment, decodeInvoice: decodeAmountInvoice, ...onMainnet() }),
      "SPARK",
    );

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBLN_SEND_PAYMENT",
        params: { paymentRequest: TEST_INVOICE },
        origin: ORIGIN,
      }),
    ).resolves.toMatchObject({ preimage: "preimage123", fee: 3 });
    expect(sendPayment).toHaveBeenCalledWith({ invoice: TEST_INVOICE, maxFeeSats: 1000 });
    expect((await getOriginPermission(ORIGIN))?.allowances?.BTC.spent).toBe(24);
  });

  it("REQUEST_PAYMENT refunds the budget and fails when the wallet reports a failed payment", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const sendPayment = vi.fn().mockResolvedValue({
      preimage: "",
      paymentHash: "hash123",
      fee: 0,
      status: "failed",
    });
    const handlers = makeHandlers(
      makeAdapter("SPARK", { sendPayment, decodeInvoice: decodeAmountInvoice, ...onMainnet() }),
      "SPARK",
    );

    await expect(
      handlers.handleWebAppRequest({
        type: "REQUEST_PAYMENT",
        params: { invoice: TEST_INVOICE },
        origin: ORIGIN,
      }),
    ).rejects.toThrow("Lightning payment failed");
    expect((await getOriginPermission(ORIGIN))?.allowances?.BTC.spent).toBe(0);
  });

  it("WEBLN_SEND_PAYMENT waits for a pending payment and returns its preimage", async () => {
    await approveWebAppOrigin(ORIGIN);
    const sendPayment = vi.fn().mockResolvedValue({
      paymentHash: "hash123",
      amount: 21,
      fee: 0,
      status: "pending",
    });
    const getPaymentStatus = vi
      .fn()
      .mockResolvedValue({ paymentHash: "hash123", status: "confirmed" });
    const listPayments = vi.fn().mockResolvedValue({
      payments: [{ payment_hash: "hash123", inbound: false, preimage: "cd".repeat(32) }],
    });
    const handlers = makeHandlers(
      makeAdapter("RGB_LN", {
        sendPayment,
        getPaymentStatus,
        listPayments,
        decodeInvoice: decodeAmountInvoice,
        ...onMainnet(),
      }),
      "RGB_LN" as "RGB",
    );

    const request = handlers.handleWebAppRequest({
      type: "WEBLN_SEND_PAYMENT",
      params: { paymentRequest: TEST_INVOICE },
      origin: ORIGIN,
    });
    await approvePendingConfirmation(handlers);

    await expect(request).resolves.toMatchObject({
      preimage: "cd".repeat(32),
      paymentHash: "hash123",
      status: "confirmed",
    });
    expect(getPaymentStatus).toHaveBeenCalledWith("hash123");
  });

  it("WEBLN_KEYSEND fails instead of reporting a failed keysend as paid", async () => {
    await approveWebAppOrigin(ORIGIN);
    const payKeysend = vi.fn().mockResolvedValue({
      paymentHash: "hash123",
      preimage: "",
      fee: 0,
      amount: 21,
      status: "failed",
    });
    const handlers = makeHandlers(makeAdapter("RGB_LN", { payKeysend }), "RGB_LN" as "RGB");

    const request = handlers.handleWebAppRequest({
      type: "WEBLN_KEYSEND",
      params: { destination: `02${"a".repeat(64)}`, amount: 21 },
      origin: ORIGIN,
    });
    const rejected = expect(request).rejects.toThrow("Lightning payment failed");
    await approvePendingConfirmation(handlers);
    await rejected;
  });

  it("WEBLN_SEND_PAYMENT fails while the wallet used by sites is offline, never paying from another account", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const sendPayment = vi.fn();
    const fallback = makeAdapter("RGB", {
      sendPayment,
      decodeInvoice: decodeAmountInvoice,
      ...onMainnet(),
    });
    const active = makeAdapter("SPARK", {
      isConnected: () => false,
      sendPayment,
      getConnectionInfo: vi.fn().mockRejectedValue(new Error("Not connected")),
    });
    const handlers = makeHandlers(fallback, "SPARK", { activeAdapter: active });

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBLN_SEND_PAYMENT",
        params: { paymentRequest: TEST_INVOICE },
        origin: ORIGIN,
        domain: "app.example.com",
      }),
    ).rejects.toMatchObject({
      code: "CONNECTION_CLOSED",
      message: expect.stringMatching(/wallet used by sites \(Spark\) is not connected/),
    });
    expect(sendPayment).not.toHaveBeenCalled();
    expect(chrome.windows.create).not.toHaveBeenCalled();
    expect((await checkAllowance(ORIGIN, "BTC", 1)).remaining).toBe(9_999);
  });

  it("WEBLN_SEND_PAYMENT fails closed when the wallet network is unknown", async () => {
    await approveWebAppOrigin(ORIGIN);
    const sendPayment = vi.fn();
    const cases: Array<Record<string, unknown>> = [
      { getConnectionInfo: vi.fn().mockRejectedValue(new Error("boom")) },
      { getConnectionInfo: vi.fn().mockResolvedValue({}) },
      { getConnectionInfo: vi.fn().mockResolvedValue({ network: "liquid" }) },
    ];
    for (const overrides of cases) {
      const handlers = makeHandlers(
        makeAdapter("RGB", { sendPayment, decodeInvoice: decodeAmountInvoice, ...overrides }),
      );
      await expect(
        handlers.handleWebAppRequest({
          type: "WEBLN_SEND_PAYMENT",
          params: { paymentRequest: TEST_INVOICE },
          origin: ORIGIN,
          domain: "app.example.com",
        }),
      ).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    }
    expect(sendPayment).not.toHaveBeenCalled();
    expect(chrome.windows.create).not.toHaveBeenCalled();
  });

  // One P2WPKH input owned by TEST_MNEMONIC at m/84'/0'/0'/0/0.
  const OWNED_PSBT =
    "70736274ff010052020000000100000000000000000000000000000000000000000000000000000000000000000000000000ffffffff0168bf000000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e2000000000001011f50c3000000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e222060330d54fd0dd420a6e5f8d3624f5f3482cae350f79d5f0753bf5beef9c2d91af3c180000000054000080000000800000008000000000000000000000";

  function signPsbtRequest(handlers: ReturnType<typeof makeHandlers>, psbt: string) {
    const request = handlers.handleWebAppRequest({
      type: "WEBBTC_SIGN_PSBT",
      params: { psbt },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    request.catch(() => {});
    return request;
  }

  it("WEBBTC_SIGN_PSBT shows each input's sighash and returns the signed PSBT", async () => {
    await approveWebAppOrigin(ORIGIN);
    const signedHex = signPsbtWithMnemonic(OWNED_PSBT, TEST_MNEMONIC).psbt;
    const signPsbt = vi.fn().mockResolvedValue({ psbt: signedHex, unchanged: false });
    const handlers = makeHandlers(makeAdapter("RGB", { signPsbt }));

    const request = signPsbtRequest(handlers, OWNED_PSBT);
    const confirmation = await approvePendingConfirmation(handlers);

    await expect(request).resolves.toEqual({
      psbt: signedHex,
      signed: signedHex,
      hex: signedHex,
      unchanged: false,
    });
    expect(confirmation).toMatchObject({
      type: "WEBBTC_SIGN_PSBT",
      domain: "app.example.com",
      params: {
        inputCount: 1,
        outputCount: 1,
        psbtInputs: [{ index: 0, sighash: "ALL", willSign: true }],
      },
    });
    expect(signPsbt).toHaveBeenCalledWith(OWNED_PSBT);
  });

  const OWNED_OUTPOINT = `${"0".repeat(64)}:0`;

  it("WEBBTC_SIGN_PSBT refuses to spend an RGB colored output before prompting", async () => {
    await approveWebAppOrigin(ORIGIN);
    const rgbL1Adapter = makeAdapter("RGB_L1", {
      listRgbWalletUtxos: vi
        .fn()
        .mockResolvedValue({ colored: [{ outpoint: OWNED_OUTPOINT }], vanilla: [] }),
    });
    const handlers = makeHandlers(makeAdapter("RGB"), "RGB", { rgbL1Adapter });

    await expect(signPsbtRequest(handlers, OWNED_PSBT)).rejects.toMatchObject({
      code: "UNSAFE_PSBT",
    });
    expect(chrome.windows.create).not.toHaveBeenCalled();
  });

  it("WEBBTC_SIGN_PSBT fails closed when the connected RGB wallet cannot list its outputs", async () => {
    await approveWebAppOrigin(ORIGIN);
    const signPsbt = vi.fn();
    const rgbL1Adapter = makeAdapter("RGB_L1", {
      listRgbWalletUtxos: vi.fn().mockRejectedValue(new Error("indexer unreachable")),
    });
    const handlers = makeHandlers(makeAdapter("RGB", { signPsbt }), "RGB", { rgbL1Adapter });

    await expect(signPsbtRequest(handlers, OWNED_PSBT)).rejects.toMatchObject({
      code: "UNSAFE_PSBT",
    });
    expect(chrome.windows.create).not.toHaveBeenCalled();
    expect(signPsbt).not.toHaveBeenCalled();
  });

  it("WEBBTC_SIGN_PSBT skips the RGB check when the RGB wallet is not connected", async () => {
    await approveWebAppOrigin(ORIGIN);
    const signedHex = signPsbtWithMnemonic(OWNED_PSBT, TEST_MNEMONIC).psbt;
    const signPsbt = vi.fn().mockResolvedValue({ psbt: signedHex, unchanged: false });
    const listRgbWalletUtxos = vi.fn();
    const rgbL1Adapter = makeAdapter("RGB_L1", { isConnected: () => false, listRgbWalletUtxos });
    const handlers = makeHandlers(makeAdapter("RGB", { signPsbt }), "RGB", { rgbL1Adapter });

    const request = signPsbtRequest(handlers, OWNED_PSBT);
    await approvePendingConfirmation(handlers);

    await expect(request).resolves.toMatchObject({ psbt: signedHex });
    expect(listRgbWalletUtxos).not.toHaveBeenCalled();
  });

  it("WEBBTC_SIGN_PSBT refuses SIGHASH_NONE on a wallet input before prompting", async () => {
    await approveWebAppOrigin(ORIGIN);
    const tx = Transaction.fromPSBT(hexToBytes(OWNED_PSBT));
    tx.updateInput(0, { sighashType: SigHash.NONE });
    const handlers = makeHandlers(makeAdapter("RGB"));

    await expect(signPsbtRequest(handlers, bytesToHex(tx.toPSBT()))).rejects.toMatchObject({
      code: "UNSAFE_PSBT",
    });
    expect(chrome.windows.create).not.toHaveBeenCalled();
  });

  it("WEBBTC_SIGN_PSBT discards a signature on an input the user did not approve", async () => {
    await approveWebAppOrigin(ORIGIN);
    // The adapter signs although the wallet owns no input of this PSBT.
    const foreign = "test test test test test test test test test test test junk";
    setWalletMnemonic(foreign);
    const signPsbt = vi
      .fn()
      .mockResolvedValue({ psbt: signPsbtWithMnemonic(OWNED_PSBT, TEST_MNEMONIC).psbt });
    const handlers = makeHandlers(makeAdapter("RGB", { signPsbt }));

    const request = signPsbtRequest(handlers, OWNED_PSBT);
    const confirmation = await approvePendingConfirmation(handlers);
    expect(confirmation.params).toMatchObject({
      psbtInputs: [{ index: 0, sighash: "ALL", willSign: false }],
    });
    await expect(request).rejects.toMatchObject({ code: "UNSAFE_PSBT" });
  });

  it("does not let a connected page switch the active protocol", async () => {
    await approveWebAppOrigin(ORIGIN);
    const handlers = makeHandlers(makeAdapter("RGB"));

    await expect(
      handlers.handleWebAppRequest({
        type: "SET_ACTIVE_PROTOCOL",
        params: { protocol: "SPARK" },
        origin: ORIGIN,
        domain: "app.example.com",
      }),
    ).rejects.toThrow();
    expect(chrome.windows.create).not.toHaveBeenCalled();
  });

  it("window.bitcoin signPsbt rejects toSignInputs naming an input the wallet cannot sign", async () => {
    await approveWebAppOrigin(ORIGIN);
    const handlers = makeHandlers(makeAdapter("RGB"));

    const request = handlers.handleWebAppRequest({
      type: "BITCOINWALLET_SIGN_PSBT",
      params: { psbt: OWNED_PSBT, options: { toSignInputs: [{ index: 3 }] } },
      origin: ORIGIN,
      domain: "app.example.com",
    });
    await expect(request).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(chrome.windows.create).not.toHaveBeenCalled();
  });

  it("honors Custom access selections from the NIP-07 first-call connect prompt and resumes after unlock", async () => {
    const handlers = makeHandlers(makeAdapter("RGB"), "RGB", {
      isWalletLocked: vi.fn().mockResolvedValue(true),
    });

    const request = handlers.handleWebAppRequest({
      type: "NOSTR_GET_PUBLIC_KEY",
      params: {},
      origin: ORIGIN,
      domain: "app.example.com",
    });

    await approvePendingConfirmation(handlers, { methods: ["nostr"] });
    const unlockPrompt = await approvePendingConfirmation(handlers, undefined, () => {
      setWalletMnemonic(
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
      );
    });
    expect(unlockPrompt.type).toBe("UNLOCK_WALLET");
    expect(unlockPrompt.params).toMatchObject({ reason: "nostr" });

    await expect(request).resolves.toMatchObject({ pubkey: expect.any(String) });
    await expect(getOriginPermission(ORIGIN)).resolves.toMatchObject({
      origin: ORIGIN,
      methods: ["nostr"],
    });
  });

  it("blocks WEBBTC_FINALIZE_PSBT when Custom access excludes signPsbt", async () => {
    await approveWebAppOrigin(ORIGIN, ["sendPayment"]);
    const handlers = makeHandlers(makeAdapter("RGB"));

    await expect(
      handlers.handleWebAppRequest({
        type: "WEBBTC_FINALIZE_PSBT",
        params: { psbt: "00" },
        origin: ORIGIN,
        domain: "app.example.com",
      }),
    ).rejects.toThrow('This site is not permitted to use "signPsbt".');
  });

  it("handleConfirmationResponse reports an unknown confirmation id", async () => {
    const handlers = makeHandlers(makeAdapter("RGB"));

    const result = await handlers.handleConfirmationResponse({
      approved: true,
      requestId: "confirmation_does-not-exist",
    });

    expect(result).toEqual({ success: false, error: "Unknown confirmation request" });
  });

  // Regression: LNURL-auth only needs the wallet mnemonic, so it must run even
  // when no protocol is connected — i.e. before the active-adapter gate that
  // calls getActiveAdapter() and throws "No active protocol set".
  it("LNURL_AUTH succeeds with no active protocol connected", async () => {
    resolveLnurlAuthMock.mockResolvedValue({
      url: "https://login.example.com/lnurl-auth",
      k1: "a".repeat(64),
      host: "login.example.com",
    });
    performLnurlAuthMock.mockResolvedValue(undefined);

    // The origin must be connected (webln.enable()) for any request to pass the
    // connection gate, with the signMessage capability LNURL_AUTH maps to.
    await approveWebAppOrigin(ORIGIN, ["signMessage"]);
    // The handler reads the mnemonic from the in-memory session module.
    setWalletMnemonic(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    );

    // Manager with no connected protocol: getActiveProtocol() === null and
    // getActiveAdapter() throws like the real ProtocolManager does.
    const protocolManager = {
      getAdapter: () => {
        throw new Error("No active protocol set");
      },
      getActiveAdapter: () => {
        throw new Error("No active protocol set");
      },
      getActiveProtocol: () => null,
      getSupportedProtocols: () => [],
    } as any;

    const handlers = createBackgroundMessageHandlers({
      protocolManager,
      saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
      isWalletLocked: vi.fn().mockResolvedValue(false),
      ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
      getWalletMnemonic: () =>
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    });

    const request = handlers.handleWebAppRequest({
      type: "LNURL_AUTH",
      params: {
        lnurl: bech32.encode(
          "lnurl",
          bech32.toWords(
            new TextEncoder().encode(
              `https://login.example.com/lnurl-auth?tag=login&k1=${"a".repeat(64)}`,
            ),
          ),
          2048,
        ),
      },
      origin: ORIGIN,
      domain: "login.example.com",
    });

    await approvePendingConfirmation(handlers);

    const result = (await request) as { success: boolean; key: string };
    expect(result.success).toBe(true);
    expect(result.key).toEqual(expect.stringMatching(/^[0-9a-f]+$/));
    expect(performLnurlAuthMock).toHaveBeenCalledOnce();
  });
});
