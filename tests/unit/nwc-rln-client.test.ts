import { describe, it, expect, beforeEach, vi } from "vitest";

// Mock the NWC transport so we can assert how the shim translates RlnClient
// calls into NWC requests, and feed canned responses / errors back.
const { requestMock, getInfoMock, makeInvoiceMock, payInvoiceMock, closeMock, NwcErrorMock } =
  vi.hoisted(() => {
    class NwcError extends Error {
      code: string;
      constructor(code: string, message: string) {
        super(message);
        this.name = "NwcError";
        this.code = code;
      }
    }
    return {
      requestMock: vi.fn(),
      getInfoMock: vi.fn(),
      makeInvoiceMock: vi.fn(),
      payInvoiceMock: vi.fn(),
      closeMock: vi.fn(),
      NwcErrorMock: NwcError,
    };
  });

vi.mock("@/protocols/nwc/client", () => {
  class NWCClient {
    request = requestMock;
    getInfo = getInfoMock;
    makeInvoice = makeInvoiceMock;
    payInvoice = payInvoiceMock;
    close = closeMock;
  }
  return { NWCClient, NwcError: NwcErrorMock, parseNwcUri: () => ({}) };
});

import { NwcRlnClient } from "@/protocols/rgb/nwc-rln-client";

const URI = "nostr+walletconnect://pubkey?relay=wss://r&secret=deadbeef";

function notImplemented() {
  return new NwcErrorMock("NOT_IMPLEMENTED", "method not implemented");
}

describe("NwcRlnClient", () => {
  let client: NwcRlnClient;

  beforeEach(() => {
    requestMock.mockReset();
    getInfoMock.mockReset();
    makeInvoiceMock.mockReset();
    payInvoiceMock.mockReset();
    closeMock.mockReset();
    client = new NwcRlnClient(URI);
  });

  it("maps listAssets() to rln_list_assets and passes the response through", async () => {
    const payload = { nia: [{ asset_id: "rgb:abc" }], uda: [], cfa: [] };
    requestMock.mockResolvedValueOnce(payload);
    const out = await client.listAssets();
    expect(requestMock).toHaveBeenCalledWith("rln_list_assets", {}, undefined);
    expect(out).toBe(payload);
  });

  it("maps getBtcBalance() to rln_btc_balance with skip_sync", async () => {
    const balance = { vanilla: { settled: 1, future: 1, spendable: 1 }, colored: {} };
    requestMock.mockResolvedValueOnce(balance);
    const out = await client.getBtcBalance();
    expect(requestMock).toHaveBeenCalledWith("rln_btc_balance", { skip_sync: false }, undefined);
    expect(out).toBe(balance);
  });

  it("maps getAssetBalance() to rln_asset_balance with the body", async () => {
    requestMock.mockResolvedValueOnce({ settled: 5 });
    await client.getAssetBalance({ asset_id: "rgb:abc" });
    expect(requestMock).toHaveBeenCalledWith("rln_asset_balance", { asset_id: "rgb:abc" }, undefined);
  });

  it("returns getNodeInfo() from rln_node_info when supported", async () => {
    requestMock.mockResolvedValueOnce({ pubkey: "node-pubkey", num_channels: 2 });
    const out = await client.getNodeInfo();
    expect(requestMock).toHaveBeenCalledWith("rln_node_info", {}, undefined);
    expect(out.pubkey).toBe("node-pubkey");
  });

  it("falls back getNodeInfo() to the standard get_info when rln_node_info is unsupported", async () => {
    requestMock.mockRejectedValueOnce(notImplemented());
    getInfoMock.mockResolvedValueOnce({ pubkey: "p", alias: "alias", block_height: 9, methods: [] });
    const out = await client.getNodeInfo();
    expect(getInfoMock).toHaveBeenCalledTimes(1);
    expect(out.pubkey).toBe("p");
    expect(out.alias).toBe("alias");
  });

  it("degrades list reads to empty shapes when the method is unsupported", async () => {
    requestMock.mockRejectedValueOnce(notImplemented());
    expect(await client.listChannels()).toEqual({ channels: [] });

    requestMock.mockRejectedValueOnce(notImplemented());
    expect(await client.listSwaps()).toEqual({ maker: [], taker: [] });

    requestMock.mockRejectedValueOnce(notImplemented());
    expect(await client.listAssets()).toEqual({ nia: [], uda: [], cfa: [] });
  });

  it("propagates non-'unsupported' errors instead of swallowing them", async () => {
    requestMock.mockRejectedValueOnce(new NwcErrorMock("INTERNAL", "relay exploded"));
    await expect(client.listChannels()).rejects.toThrow("relay exploded");
  });

  it("sends payments via rln_send_payment with an extended timeout", async () => {
    requestMock.mockResolvedValueOnce({ payment_hash: "h", status: "Succeeded" });
    await client.sendPayment({ invoice: "lnbc1" });
    expect(requestMock).toHaveBeenCalledWith("rln_send_payment", { invoice: "lnbc1" }, 90_000);
  });

  it("falls back a BTC LN invoice to make_invoice when rln_ln_invoice is unsupported", async () => {
    requestMock.mockRejectedValueOnce(notImplemented());
    makeInvoiceMock.mockResolvedValueOnce({ invoice: "lnbc1", payment_hash: "ph" });
    const out = await client.createLNInvoice({ amt_msat: 1000, expiry_sec: 3600 });
    expect(makeInvoiceMock).toHaveBeenCalledWith({ amount: 1000, expiry: 3600 });
    expect(out).toEqual({ invoice: "lnbc1", payment_hash: "ph" });
  });

  it("does NOT fall back an RGB-asset LN invoice (no make_invoice equivalent)", async () => {
    requestMock.mockRejectedValueOnce(notImplemented());
    await expect(
      client.createLNInvoice({ amt_msat: 3_000_000, asset_id: "rgb:abc", asset_amount: 5 }),
    ).rejects.toThrow();
    expect(makeInvoiceMock).not.toHaveBeenCalled();
  });

  it("throws UNSUPPORTED_OVER_NWC for node-management operations", async () => {
    await expect(client.backup()).rejects.toMatchObject({ code: "UNSUPPORTED_OVER_NWC" });
    await expect(client.lockWallet()).rejects.toMatchObject({ code: "UNSUPPORTED_OVER_NWC" });
    await expect(client.shutdown()).rejects.toMatchObject({ code: "UNSUPPORTED_OVER_NWC" });
    // These never hit the relay.
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("normalizes whitelistSwap(string) into a swapstring param", async () => {
    requestMock.mockResolvedValueOnce(undefined);
    await client.whitelistSwap("swap-abc");
    expect(requestMock).toHaveBeenCalledWith(
      "rln_whitelist_swap",
      { swapstring: "swap-abc" },
      undefined,
    );
  });

  // RLN 0.7.1 made `filter` mandatory on /refreshtransfers; a body without it is
  // rejected with a 400 before the node syncs, so incoming transfers never settle.
  // The remote wallet service forwards this payload to its own node verbatim.
  it("sends the mandatory filter on refreshTransfers", async () => {
    requestMock.mockResolvedValueOnce(undefined);
    await client.refreshTransfers();
    expect(requestMock).toHaveBeenCalledWith(
      "rln_refresh_transfers",
      { skip_sync: false, filter: [] },
      undefined,
    );
  });

  it("lets a caller override refresh defaults without dropping the filter", async () => {
    requestMock.mockResolvedValueOnce(undefined);
    await client.refreshTransfers({ skip_sync: true, asset_id: "rgb:abc" });
    expect(requestMock).toHaveBeenCalledWith(
      "rln_refresh_transfers",
      { skip_sync: true, filter: [], asset_id: "rgb:abc" },
      undefined,
    );
  });

  // `body` is an untyped Record here, so an explicitly-present undefined/null
  // must not be able to blank out the fields the node requires.
  it("keeps the filter when a caller passes an explicit undefined", async () => {
    requestMock.mockResolvedValueOnce(undefined);
    await client.refreshTransfers({ filter: undefined, skip_sync: undefined });
    expect(requestMock).toHaveBeenCalledWith(
      "rln_refresh_transfers",
      { skip_sync: false, filter: [] },
      undefined,
    );
  });

  it("closes the underlying NWC client", () => {
    client.close();
    expect(closeMock).toHaveBeenCalledTimes(1);
  });
});
