import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelWalletInstantOffer,
  handleInstantOfferRequest,
  listWalletInstantOffers,
  type InstantOfferAdapter,
  type InstantOfferDeps,
} from "@/background/rgb-instant-offers";
import type { RgbInstantOffer, RgbInstantOfferPackage } from "@kaleidoswap/wallet-engine";
import { clearStorage } from "./setup";

const SITE = { origin: "https://market.example", domain: "market.example" };
const OTHER_SITE = { origin: "https://other.example", domain: "other.example" };
const ASSET = "rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd";
const SELLER_OP = `${"aa".repeat(32)}:1`;
const MOVE_TXID = "cc".repeat(32);

function engineOffer(stage: RgbInstantOffer["stage"] = "ready"): RgbInstantOffer {
  return {
    offerId: SELLER_OP,
    assetId: ASSET,
    amount: "300",
    priceSats: "20000",
    stage,
    createdAt: 1,
    listing: { version: 1, transferId: SELLER_OP, psbt: "cHNidP8=" } as RgbInstantOfferPackage,
  };
}

function fakeAdapter(over: Partial<InstantOfferAdapter> = {}): InstantOfferAdapter {
  return {
    supportsInstantOffers: vi.fn(async () => true),
    getInstantOfferCapacity: vi.fn(async () => ({
      spendable: "500",
      ready: [{ outpoint: SELLER_OP, amount: "300" }],
    })),
    prepareInstantOfferOutput: vi.fn(async () => ({ txid: MOVE_TXID, recipientId: "wvout:self" })),
    createInstantOffer: vi.fn(async () => engineOffer()),
    getInstantOffer: vi.fn(async () => engineOffer()),
    cancelInstantOffer: vi.fn(async () => ({ txid: "dd".repeat(32) })),
    beginInstantOfferPurchase: vi.fn(async () => ({
      purchaseId: "ee".repeat(32),
      assetId: ASSET,
      amount: "300",
      priceSats: "20000",
      feeSats: 300,
      marketFeeSats: 0,
      netSpendSats: 20300,
      payoutAddress: "bcrt1pseller",
      sellerOutpoint: SELLER_OP,
      minConfirmations: 3,
    })),
    completeInstantOfferPurchase: vi.fn(async (p) => ({
      txid: "ee".repeat(32),
      ...(p.broadcast === false ? { signedPsbt: "SIGNED" } : {}),
    })),
    abortInstantOfferPurchase: vi.fn(async () => {}),
    refreshBalances: vi.fn(async () => {}),
    getAsset: vi.fn(async () => ({ ticker: "USDT", name: "Tether", precision: 0 })),
    ...over,
  };
}

function deps(adapter: InstantOfferAdapter, approve = true) {
  const confirm = vi.fn(
    async (_request: { type: string; domain: string; params: Record<string, unknown> }) => approve,
  );
  const stateChanged = vi.fn();
  const d: InstantOfferDeps = {
    runWithAuthority: (operation) => Promise.resolve(operation()),
    getAdapter: async () => adapter,
    confirm,
    stateChanged,
    now: () => 1000,
    randomId: () => "generated-id",
  };
  return { d, confirm, stateChanged };
}

const create = { assetId: ASSET, amount: 300, priceSats: "20000", offerId: "trade-1" };

describe("window.rgb instant offers", () => {
  beforeEach(() => clearStorage());

  it("lists an output that already holds the amount, after a prompt", async () => {
    const adapter = fakeAdapter();
    const { d, confirm, stateChanged } = deps(adapter);
    const res = (await handleInstantOfferRequest("RGB_CREATE_INSTANT_OFFER", create, SITE, d)) as Record<
      string,
      unknown
    >;
    expect(res).toMatchObject({ offerId: "trade-1", stage: "ready" });
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "RGB_CREATE_INSTANT_OFFER",
        domain: "market.example",
        params: expect.objectContaining({ offerAmount: "300", priceSats: "20000", needsMove: false, ticker: "USDT" }),
      }),
    );
    expect(adapter.createInstantOffer).toHaveBeenCalledWith({
      assetId: ASSET,
      amount: "300",
      priceSats: "20000",
      outpoint: SELLER_OP,
    });
    expect(stateChanged).toHaveBeenCalled();

    const view = await handleInstantOfferRequest("RGB_GET_INSTANT_OFFER", { offerId: "trade-1" }, SITE, d);
    expect(view).toMatchObject({ offerId: "trade-1", stage: "ready", origin: SITE.origin });
    // another site does not see it, cannot cancel it
    await expect(
      handleInstantOfferRequest("RGB_GET_INSTANT_OFFER", { offerId: "trade-1" }, OTHER_SITE, d),
    ).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(await handleInstantOfferRequest("RGB_LIST_INSTANT_OFFERS", {}, OTHER_SITE, d)).toEqual([]);
    const list = (await handleInstantOfferRequest("RGB_LIST_INSTANT_OFFERS", {}, SITE, d)) as unknown[];
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty("listing");
    // the same live offer id is refused
    await expect(handleInstantOfferRequest("RGB_CREATE_INSTANT_OFFER", create, SITE, d)).rejects.toMatchObject({
      code: "INVALID_PARAMS",
    });
  });

  it("moves the tokens first when no output holds the amount alone, then signs", async () => {
    const adapter = fakeAdapter({
      getInstantOfferCapacity: vi
        .fn()
        .mockResolvedValueOnce({ spendable: "500", ready: [] })
        .mockResolvedValueOnce({ spendable: "500", ready: [{ outpoint: `${MOVE_TXID}:0`, amount: "300" }] }),
    });
    const { d, confirm } = deps(adapter);
    const res = await handleInstantOfferRequest("RGB_CREATE_INSTANT_OFFER", create, SITE, d);
    expect(res).toEqual({ offerId: "trade-1", stage: "moving", txid: MOVE_TXID });
    expect(confirm.mock.calls[0]?.[0].params).toMatchObject({ needsMove: true });
    expect(await handleInstantOfferRequest("RGB_GET_INSTANT_OFFER", { offerId: "trade-1" }, SITE, d)).toMatchObject({
      stage: "moving",
      txid: MOVE_TXID,
    });
    const signed = await handleInstantOfferRequest("RGB_SIGN_INSTANT_OFFER", { offerId: "trade-1" }, SITE, d);
    expect(signed).toMatchObject({ stage: "ready" });
    expect(adapter.refreshBalances).toHaveBeenCalled();
    expect(adapter.createInstantOffer).toHaveBeenCalledWith(expect.objectContaining({ outpoint: `${MOVE_TXID}:0` }));
  });

  it("refuses bad params before any prompt", async () => {
    const adapter = fakeAdapter();
    const { d, confirm } = deps(adapter);
    for (const bad of [
      { ...create, assetId: "nope" },
      { ...create, amount: 0 },
      { ...create, amount: 1.5 },
      { ...create, priceSats: "-1" },
      { ...create, offerId: "has space" },
      { ...create, feeRate: 5000 },
      { ...create, amount: 501 },
    ]) {
      await expect(handleInstantOfferRequest("RGB_CREATE_INSTANT_OFFER", bad, SITE, d)).rejects.toMatchObject({
        code: "INVALID_PARAMS",
      });
    }
    expect(confirm).not.toHaveBeenCalled();
  });

  it("reports a wallet without instant offers as unsupported", async () => {
    const { d } = deps(fakeAdapter({ supportsInstantOffers: vi.fn(async () => false) }));
    await expect(
      handleInstantOfferRequest("RGB_GET_INSTANT_OFFER_CAPACITY", { assetId: ASSET }, SITE, d),
    ).rejects.toMatchObject({ code: "METHOD_NOT_SUPPORTED" });
  });

  it("does not sign when the user declines", async () => {
    const adapter = fakeAdapter();
    const { d } = deps(adapter, false);
    await expect(handleInstantOfferRequest("RGB_CREATE_INSTANT_OFFER", create, SITE, d)).rejects.toThrow(
      /cancelled by user/,
    );
    expect(adapter.createInstantOffer).not.toHaveBeenCalled();
  });

  it("cancels its own signed offer after a prompt", async () => {
    const adapter = fakeAdapter();
    const { d } = deps(adapter);
    await handleInstantOfferRequest("RGB_CREATE_INSTANT_OFFER", create, SITE, d);
    const res = await handleInstantOfferRequest("RGB_CANCEL_INSTANT_OFFER", { offerId: "trade-1", feeRate: 3 }, SITE, d);
    expect(res).toEqual({ stage: "cancelling", txid: "dd".repeat(32) });
    expect(adapter.cancelInstantOffer).toHaveBeenCalledWith({ offerId: SELLER_OP, feeRate: 3 });
    (adapter.getInstantOffer as ReturnType<typeof vi.fn>).mockResolvedValue(engineOffer("sold"));
    await expect(
      handleInstantOfferRequest("RGB_CANCEL_INSTANT_OFFER", { offerId: "trade-1" }, SITE, d),
    ).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  });

  const buy = {
    listing: { psbt: "cHNidP8=", consignment: "AAEC", templateTxid: "bb".repeat(32), sellerOutpoint: SELLER_OP },
    offer: { assetId: ASSET, amount: "300", priceSats: 20000 },
    maxBtcSpend: 25000,
  };

  it("buys after every check, showing the full cost", async () => {
    const adapter = fakeAdapter();
    const { d, confirm } = deps(adapter);
    expect(await handleInstantOfferRequest("RGB_BUY_INSTANT_OFFER", buy, SITE, d)).toEqual({ txid: "ee".repeat(32) });
    expect(adapter.beginInstantOfferPurchase).toHaveBeenCalledWith(
      expect.objectContaining({
        offer: { assetId: ASSET, amount: "300", priceSats: "20000" },
        maxBtcSpend: 25000,
      }),
    );
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({
      type: "RGB_BUY_INSTANT_OFFER",
      params: { netSpendSats: 20300, feeSats: 300, payoutAddress: "bcrt1pseller", minConfirmations: 3 },
    });
    expect(adapter.completeInstantOfferPurchase).toHaveBeenCalledWith({ purchaseId: "ee".repeat(32), broadcast: true });
  });

  it("returns the signed PSBT when the site broadcasts", async () => {
    const { d } = deps(fakeAdapter());
    expect(await handleInstantOfferRequest("RGB_BUY_INSTANT_OFFER", { ...buy, broadcast: false }, SITE, d)).toEqual({
      txid: "ee".repeat(32),
      signedPsbt: "SIGNED",
    });
  });

  it("aborts the purchase when the user declines", async () => {
    const adapter = fakeAdapter();
    const { d } = deps(adapter, false);
    await expect(handleInstantOfferRequest("RGB_BUY_INSTANT_OFFER", buy, SITE, d)).rejects.toThrow(/cancelled by user/);
    expect(adapter.abortInstantOfferPurchase).toHaveBeenCalledWith("ee".repeat(32));
    expect(adapter.completeInstantOfferPurchase).not.toHaveBeenCalled();
  });

  it("refuses to prompt a purchase when the asset's precision is unknown", async () => {
    const adapter = fakeAdapter({ getAsset: vi.fn(async () => Promise.reject(new Error("no asset"))) });
    const { d, confirm } = deps(adapter);
    await expect(handleInstantOfferRequest("RGB_BUY_INSTANT_OFFER", buy, SITE, d)).rejects.toThrow(/asset's details/);
    expect(confirm).not.toHaveBeenCalled();
    expect(adapter.abortInstantOfferPurchase).toHaveBeenCalled();
  });

  it("signs a moved offer only from the output its move created", async () => {
    const adapter = fakeAdapter({
      getInstantOfferCapacity: vi
        .fn()
        .mockResolvedValueOnce({ spendable: "900", ready: [] })
        .mockResolvedValueOnce({ spendable: "900", ready: [{ outpoint: `${"ab".repeat(32)}:0`, amount: "300" }] }),
    });
    const { d } = deps(adapter);
    await handleInstantOfferRequest("RGB_CREATE_INSTANT_OFFER", create, SITE, d);
    await expect(
      handleInstantOfferRequest("RGB_SIGN_INSTANT_OFFER", { offerId: "trade-1" }, SITE, d),
    ).rejects.toMatchObject({ code: "OFFER_UNAVAILABLE" });
    expect(adapter.createInstantOffer).not.toHaveBeenCalled();
  });

  it("maps the engine's refusals to page codes, with no prompt", async () => {
    for (const code of ["OFFER_INVALID", "OFFER_UNAVAILABLE", "SPEND_LIMIT_EXCEEDED"]) {
      const adapter = fakeAdapter({
        beginInstantOfferPurchase: vi.fn(async () => {
          throw Object.assign(new Error("refused"), { code });
        }),
      });
      const { d, confirm } = deps(adapter);
      await expect(handleInstantOfferRequest("RGB_BUY_INSTANT_OFFER", buy, SITE, d)).rejects.toMatchObject({ code });
      expect(confirm).not.toHaveBeenCalled();
    }
    const { d } = deps(fakeAdapter());
    await expect(
      handleInstantOfferRequest("RGB_BUY_INSTANT_OFFER", { ...buy, maxBtcSpend: undefined }, SITE, d),
    ).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  });

  it("lists every site's offers and the purchases for the wallet's Offers screen", async () => {
    const adapter = fakeAdapter();
    const { d } = deps(adapter);
    await handleInstantOfferRequest("RGB_CREATE_INSTANT_OFFER", create, SITE, d);
    await handleInstantOfferRequest("RGB_BUY_INSTANT_OFFER", buy, OTHER_SITE, d);
    const { offers, purchases } = await listWalletInstantOffers(adapter);
    expect(offers).toEqual([
      expect.objectContaining({ offerId: "trade-1", origin: SITE.origin, stage: "ready", priceSats: "20000" }),
    ]);
    expect(offers[0]).not.toHaveProperty("listing");
    expect(purchases).toEqual([
      expect.objectContaining({
        txid: "ee".repeat(32),
        origin: OTHER_SITE.origin,
        assetId: ASSET,
        amount: "300",
        priceSats: "20000",
      }),
    ]);
  });

  it("reports and records a purchase waiting for the safe height until it is sent", async () => {
    let status = "WaitingSafeHeight";
    const adapter = fakeAdapter({
      completeInstantOfferPurchase: vi.fn(async () => ({ txid: "ee".repeat(32), waitingSafeHeight: true })),
      listTransfers: vi.fn(async () => [{ txid: "ee".repeat(32), status }]),
    });
    const { d } = deps(adapter);
    expect(await handleInstantOfferRequest("RGB_BUY_INSTANT_OFFER", buy, SITE, d)).toEqual({
      txid: "ee".repeat(32),
      waitingSafeHeight: true,
    });
    expect((await listWalletInstantOffers(adapter)).purchases[0]).toMatchObject({ waitingSafeHeight: true });
    // the wallet broadcast it on a refresh: the mark goes, and stays gone
    status = "WaitingConfirmations";
    expect((await listWalletInstantOffers(adapter)).purchases[0]).not.toHaveProperty("waitingSafeHeight");
    status = "WaitingSafeHeight";
    expect((await listWalletInstantOffers(adapter)).purchases[0]).not.toHaveProperty("waitingSafeHeight");
    expect(adapter.listTransfers).toHaveBeenLastCalledWith({ asset_id: ASSET });
  });

  it("does not record a purchase the user declined", async () => {
    const adapter = fakeAdapter();
    const { d } = deps(adapter, false);
    await expect(handleInstantOfferRequest("RGB_BUY_INSTANT_OFFER", buy, SITE, d)).rejects.toThrow();
    expect((await listWalletInstantOffers(adapter)).purchases).toEqual([]);
  });

  it("shows only purchases when the wallet has no instant offers", async () => {
    const adapter = fakeAdapter({ supportsInstantOffers: vi.fn(async () => false) });
    expect(await listWalletInstantOffers(adapter)).toEqual({ offers: [], purchases: [] });
  });

  it("cancels from the wallet's screen for any site, only while ready or cancelling", async () => {
    const adapter = fakeAdapter();
    const { d } = deps(adapter);
    await handleInstantOfferRequest("RGB_CREATE_INSTANT_OFFER", create, SITE, d);
    expect(await cancelWalletInstantOffer(adapter, SITE.origin, "trade-1", 2)).toEqual({
      stage: "cancelling",
      txid: "dd".repeat(32),
    });
    expect(adapter.cancelInstantOffer).toHaveBeenCalledWith({ offerId: SELLER_OP, feeRate: 2 });
    await expect(cancelWalletInstantOffer(adapter, OTHER_SITE.origin, "trade-1")).rejects.toMatchObject({
      code: "INVALID_PARAMS",
    });
    (adapter.getInstantOffer as ReturnType<typeof vi.fn>).mockResolvedValue(engineOffer("sold"));
    await expect(cancelWalletInstantOffer(adapter, SITE.origin, "trade-1")).rejects.toMatchObject({
      code: "INVALID_PARAMS",
    });
  });
});
