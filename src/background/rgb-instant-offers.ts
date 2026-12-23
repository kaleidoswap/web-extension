/**
 * window.rgb instant offers: pre-signed RGB sales on the RGB-L1 wallet.
 *
 * A seller signs a sale once and goes offline; a buyer completes it with its
 * own coins. Offers are bound to the origin that created them: a page sees and
 * cancels only its own. Every call that signs or moves funds prompts, and a
 * purchase runs all its checks before the prompt.
 */
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { RunWithDappAuthority } from "./dapp-authority";
import { ProviderRequestError } from "./provider-errors";
import type { RgbInstantOfferListing } from "@kaleidoswap/wallet-engine";
import type { InstantOfferAdapter, InstantOfferStage } from "@/protocols/rgb-l1/instant-offers";

export type { InstantOfferAdapter } from "@/protocols/rgb-l1/instant-offers";

export const INSTANT_OFFER_REQUEST_TYPES = [
  "RGB_GET_INSTANT_OFFER_CAPACITY",
  "RGB_CREATE_INSTANT_OFFER",
  "RGB_SIGN_INSTANT_OFFER",
  "RGB_GET_INSTANT_OFFER",
  "RGB_CANCEL_INSTANT_OFFER",
  "RGB_LIST_INSTANT_OFFERS",
  "RGB_BUY_INSTANT_OFFER",
] as const;
export type InstantOfferRequestType = (typeof INSTANT_OFFER_REQUEST_TYPES)[number];

/** Request types that sign or move funds: gated by the `trade` capability. */
export const INSTANT_OFFER_TRADE_TYPES: ReadonlySet<string> = new Set([
  "RGB_CREATE_INSTANT_OFFER",
  "RGB_SIGN_INSTANT_OFFER",
  "RGB_CANCEL_INSTANT_OFFER",
  "RGB_BUY_INSTANT_OFFER",
]);

/** The page-facing methods, for getInfo().methods. */
export const INSTANT_OFFER_METHODS = [
  "getInstantOfferCapacity",
  "createInstantOffer",
  "signInstantOffer",
  "getInstantOffer",
  "cancelInstantOffer",
  "listInstantOffers",
  "buyInstantOffer",
] as const;

export interface InstantOfferDeps {
  /** The connected RGB-L1 adapter; throws when none is. */
  getAdapter(): Promise<InstantOfferAdapter>;
  /** Show the confirmation popup; resolves whether the user approved. */
  confirm(request: {
    type: string;
    domain: string;
    params: Record<string, unknown>;
  }): Promise<boolean>;
  runWithAuthority: RunWithDappAuthority;
  /** Wallet state changed: schedule a backup. */
  stateChanged(): void;
  now?(): number;
  randomId?(): string;
}

/** What the extension keeps per offer, beside the wallet's own record. */
interface OfferRecord {
  origin: string;
  offerId: string;
  assetId: string;
  amount: string;
  priceSats: string;
  createdAt: number;
  /** Set once signed: the wallet's own offer id. */
  sellerOutpoint?: string;
  /** The move that puts the tokens on their own output, while `moving`. */
  moveTxid?: string;
}

type OfferStore = Record<string, OfferRecord>;

/** A purchase this wallet made, for the wallet's own Offers screen and activity. */
export interface InstantPurchaseRecord {
  txid: string;
  origin: string;
  assetId: string;
  amount: string;
  priceSats: string;
  createdAt: number;
  /**
   * Accepted but not broadcast yet: the history of the tokens bought is not deep enough. The
   * wallet broadcasts it on a later refresh, once it is.
   */
  waitingSafeHeight?: boolean;
}

const MAX_PURCHASES = 200;

async function readPurchases(): Promise<InstantPurchaseRecord[]> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_INSTANT_PURCHASES);
  const list = stored[STORAGE_KEYS.RGB_L1_INSTANT_PURCHASES];
  return Array.isArray(list) ? (list as InstantPurchaseRecord[]) : [];
}

let purchaseWriteQueue: Promise<unknown> = Promise.resolve();
let offerWriteQueue: Promise<unknown> = Promise.resolve();

function serializePurchaseWrite<T>(fn: () => Promise<T>): Promise<T> {
  const next = purchaseWriteQueue.then(fn, fn);
  purchaseWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function serializeOfferWrite<T>(fn: () => Promise<T>): Promise<T> {
  const next = offerWriteQueue.then(fn, fn);
  offerWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function recordPurchase(purchase: InstantPurchaseRecord): Promise<void> {
  return serializePurchaseWrite(async () => {
    const list = (await readPurchases()).filter((p) => p.txid !== purchase.txid);
    await chrome.storage.local.set({
      [STORAGE_KEYS.RGB_L1_INSTANT_PURCHASES]: [...list, purchase].slice(-MAX_PURCHASES),
    });
  });
}

const MAX_OFFER_ID_LENGTH = 128;
const MAX_FEE_RATE = 1000;

function invalid(message: string): ProviderRequestError {
  return new ProviderRequestError(message, "INVALID_PARAMS");
}

function recordKey(origin: string, offerId: string): string {
  return `${origin}\u0000${offerId}`;
}

async function readStore(): Promise<OfferStore> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_INSTANT_OFFERS);
  const value = stored[STORAGE_KEYS.RGB_L1_INSTANT_OFFERS];
  return value && typeof value === "object" ? (value as OfferStore) : {};
}

async function writeRecord(record: OfferRecord): Promise<void> {
  return serializeOfferWrite(async () => {
    const store = await readStore();
    store[recordKey(record.origin, record.offerId)] = record;
    await chrome.storage.local.set({ [STORAGE_KEYS.RGB_L1_INSTANT_OFFERS]: store });
  });
}

async function deleteRecord(origin: string, offerId: string): Promise<void> {
  return serializeOfferWrite(async () => {
    const store = await readStore();
    delete store[recordKey(origin, offerId)];
    await chrome.storage.local.set({ [STORAGE_KEYS.RGB_L1_INSTANT_OFFERS]: store });
  });
}

/** A positive integer as a decimal string: base units or sats. */
function amountParam(value: unknown, what: string): string {
  const s =
    typeof value === "number"
      ? Number.isSafeInteger(value)
        ? String(value)
        : ""
      : typeof value === "string"
        ? value.trim()
        : "";
  if (!/^[1-9][0-9]{0,19}$/.test(s)) throw invalid(`${what} must be a positive integer`);
  return s;
}

function assetIdParam(value: unknown): string {
  if (typeof value !== "string" || !/^rgb:[A-Za-z0-9~!_-]{8,}$/.test(value)) {
    throw invalid("assetId must be an RGB asset id (rgb:…)");
  }
  return value;
}

function offerIdParam(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > MAX_OFFER_ID_LENGTH) {
    throw invalid(
      `offerId must be a non-empty string of at most ${MAX_OFFER_ID_LENGTH} characters`,
    );
  }
  if (!/^[\w.:-]+$/.test(value))
    throw invalid("offerId may hold letters, digits, '_', '.', ':' and '-'");
  return value;
}

function feeRateParam(value: unknown): number | undefined {
  if (value == null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > MAX_FEE_RATE) {
    throw invalid(`feeRate must be between 1 and ${MAX_FEE_RATE} sat/vB`);
  }
  return value;
}

/** wallet-engine's offer/purchase codes as page codes; anything else passes through. */
function providerError(error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "OFFER_INVALID":
    case "OFFER_UNAVAILABLE":
    case "SPEND_LIMIT_EXCEEDED":
      return new ProviderRequestError(message, code);
    case "INVALID_PARAMS":
    case "INVALID_REQUEST":
      return new ProviderRequestError(message, "INVALID_PARAMS");
    case "ASSET_NOT_FOUND":
      return new ProviderRequestError(message, "ASSET_NOT_FOUND");
    case "NOT_SUPPORTED":
      return new ProviderRequestError(message, "METHOD_NOT_SUPPORTED");
    default:
      return error;
  }
}

async function adapterWithOffers(deps: InstantOfferDeps): Promise<InstantOfferAdapter> {
  const adapter = await deps.getAdapter();
  if (!(await adapter.supportsInstantOffers())) {
    throw new ProviderRequestError(
      "Instant offers are not supported by the connected RGB wallet",
      "METHOD_NOT_SUPPORTED",
    );
  }
  return adapter;
}

/** Ticker and precision for a prompt; without them the amount shown could be off, so refuse. */
async function assetLabel(adapter: InstantOfferAdapter, assetId: string) {
  const a = await adapter.getAsset?.(assetId).catch(() => null);
  if (!a || !Number.isInteger(a.precision) || (a.precision as number) < 0) {
    throw new Error("The wallet cannot read this asset's details to show the amount");
  }
  return { ticker: a.ticker ?? null, name: a.name ?? null, precision: a.precision as number };
}

async function offerView(adapter: InstantOfferAdapter, record: OfferRecord) {
  const base = {
    offerId: record.offerId,
    assetId: record.assetId,
    amount: record.amount,
    priceSats: record.priceSats,
    origin: record.origin,
    createdAt: record.createdAt,
  };
  if (!record.sellerOutpoint) {
    return {
      ...base,
      stage: "moving" as const,
      ...(record.moveTxid ? { txid: record.moveTxid } : {}),
    };
  }
  const offer = await adapter.getInstantOffer(record.sellerOutpoint);
  if (!offer) return { ...base, stage: "cancelled" as const };
  return {
    ...base,
    stage: offer.stage,
    ...(offer.txid ? { txid: offer.txid } : {}),
    ...(offer.stage === "ready" || offer.stage === "cancelling" ? { listing: offer.listing } : {}),
  };
}

async function ownRecord(origin: string, offerIdRaw: unknown): Promise<OfferRecord> {
  const offerId = offerIdParam(offerIdRaw);
  const record = (await readStore())[recordKey(origin, offerId)];
  if (!record) throw invalid(`No instant offer '${offerId}' of this site`);
  return record;
}

/** Sign the listing of `record` from the ready output `outpoint`. */
async function signOffer(
  adapter: InstantOfferAdapter,
  deps: InstantOfferDeps,
  record: OfferRecord,
  outpoint: string,
  domain: string,
) {
  const label = await assetLabel(adapter, record.assetId);
  const confirmed = await deps.confirm({
    type: "RGB_CREATE_INSTANT_OFFER",
    domain,
    params: {
      assetId: record.assetId,
      ...label,
      offerAmount: record.amount,
      priceSats: record.priceSats,
      needsMove: false,
    },
  });
  if (!confirmed) throw new Error("Instant offer cancelled by user");
  const offer = await deps.runWithAuthority(() =>
    adapter
      .createInstantOffer({
        assetId: record.assetId,
        amount: record.amount,
        priceSats: record.priceSats,
        outpoint,
      })
      .catch((e) => {
        throw providerError(e);
      }),
  );
  const signed: OfferRecord = { ...record, sellerOutpoint: offer.offerId, moveTxid: undefined };
  await writeRecord(signed);
  deps.stateChanged();
  return { offerId: record.offerId, stage: "ready" as const, listing: offer.listing };
}

export async function handleInstantOfferRequest(
  type: InstantOfferRequestType,
  params: Record<string, unknown>,
  context: { origin: string; domain: string },
  deps: InstantOfferDeps,
): Promise<unknown> {
  const { origin, domain } = context;
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  switch (type) {
    case "RGB_GET_INSTANT_OFFER_CAPACITY": {
      const assetId = assetIdParam(params.assetId);
      const adapter = await adapterWithOffers(deps);
      const capacity = await adapter.getInstantOfferCapacity({ assetId });
      return {
        spendable: capacity.spendable,
        readyAmounts: [...new Set(capacity.ready.map((r) => r.amount))],
      };
    }

    case "RGB_CREATE_INSTANT_OFFER": {
      const assetId = assetIdParam(params.assetId);
      const amount = amountParam(params.amount, "amount");
      const priceSats = amountParam(params.priceSats, "priceSats");
      const feeRate = feeRateParam(params.feeRate);
      const offerId =
        params.offerId == null
          ? (deps.randomId ?? (() => crypto.randomUUID()))()
          : offerIdParam(params.offerId);
      const adapter = await adapterWithOffers(deps);
      const existing = (await readStore())[recordKey(origin, offerId)];
      if (existing) {
        const view = await offerView(adapter, existing);
        if (view.stage !== "sold" && view.stage !== "cancelled") {
          throw invalid(`Instant offer '${offerId}' already exists`);
        }
      }
      const capacity = await adapter.getInstantOfferCapacity({ assetId });
      if (BigInt(amount) > BigInt(capacity.spendable)) {
        throw invalid(`amount ${amount} is above the spendable ${capacity.spendable}`);
      }
      const record: OfferRecord = { origin, offerId, assetId, amount, priceSats, createdAt: now() };
      const ready = capacity.ready.find((r) => r.amount === amount);
      if (ready) return await signOffer(adapter, deps, record, ready.outpoint, domain);

      // The tokens first move alone onto a new output; the page signs once it confirms.
      const label = await assetLabel(adapter, assetId);
      const confirmed = await deps.confirm({
        type: "RGB_CREATE_INSTANT_OFFER",
        domain,
        params: {
          assetId,
          ...label,
          offerAmount: amount,
          priceSats,
          needsMove: true,
          ...(feeRate ? { feeRate } : {}),
        },
      });
      if (!confirmed) throw new Error("Instant offer cancelled by user");
      const move = await deps.runWithAuthority(() =>
        adapter.prepareInstantOfferOutput({ assetId, amount, feeRate }).catch((e) => {
          throw providerError(e);
        }),
      );
      await writeRecord({ ...record, moveTxid: move.txid });
      deps.stateChanged();
      return { offerId, stage: "moving" as const, txid: move.txid };
    }

    case "RGB_SIGN_INSTANT_OFFER": {
      const record = await ownRecord(origin, params.offerId);
      if (record.sellerOutpoint) throw invalid("The offer is already signed");
      const adapter = await adapterWithOffers(deps);
      await adapter.refreshBalances();
      const { ready } = await adapter.getInstantOfferCapacity({ assetId: record.assetId });
      // Only the output this offer's own move created: never another one holding the amount.
      const output = record.moveTxid
        ? ready.find(
            (r) => r.amount === record.amount && r.outpoint.startsWith(`${record.moveTxid}:`),
          )
        : undefined;
      if (!output) {
        throw new ProviderRequestError(
          "The tokens are not on their own confirmed output yet: wait for the move to confirm",
          "OFFER_UNAVAILABLE",
        );
      }
      return await signOffer(adapter, deps, record, output.outpoint, domain);
    }

    case "RGB_GET_INSTANT_OFFER": {
      const record = await ownRecord(origin, params.offerId);
      return await offerView(await adapterWithOffers(deps), record);
    }

    case "RGB_LIST_INSTANT_OFFERS": {
      const adapter = await adapterWithOffers(deps);
      const records = Object.values(await readStore())
        .filter((r) => r.origin === origin)
        .sort((a, b) => b.createdAt - a.createdAt);
      const views = [];
      for (const r of records) {
        const view: Record<string, unknown> = { ...(await offerView(adapter, r)) };
        delete view.listing;
        views.push(view);
      }
      return views;
    }

    case "RGB_CANCEL_INSTANT_OFFER": {
      const record = await ownRecord(origin, params.offerId);
      const feeRate = feeRateParam(params.feeRate);
      const adapter = await adapterWithOffers(deps);
      if (!record.sellerOutpoint) {
        // Nothing was signed: the moved tokens are already back in the wallet.
        await deleteRecord(origin, record.offerId);
        return { stage: "cancelled" as const };
      }
      const view = await offerView(adapter, record);
      if (view.stage !== "ready" && view.stage !== "cancelling") {
        throw invalid(`The offer is ${view.stage}`);
      }
      const label = await assetLabel(adapter, record.assetId);
      const confirmed = await deps.confirm({
        type: "RGB_CANCEL_INSTANT_OFFER",
        domain,
        params: {
          assetId: record.assetId,
          ...label,
          offerAmount: record.amount,
          priceSats: record.priceSats,
          ...(feeRate ? { feeRate } : {}),
        },
      });
      if (!confirmed) throw new Error("Instant offer cancellation cancelled by user");
      const { txid } = await deps.runWithAuthority(() =>
        adapter.cancelInstantOffer({ offerId: record.sellerOutpoint!, feeRate }).catch((e) => {
          throw providerError(e);
        }),
      );
      deps.stateChanged();
      return { stage: "cancelling" as const, txid };
    }

    case "RGB_BUY_INSTANT_OFFER": {
      const offer = (params.offer ?? {}) as Record<string, unknown>;
      const terms = {
        assetId: assetIdParam(offer.assetId),
        amount: amountParam(offer.amount, "offer.amount"),
        priceSats: amountParam(offer.priceSats, "offer.priceSats"),
      };
      const maxBtcSpend = Number(amountParam(params.maxBtcSpend, "maxBtcSpend"));
      const feeRate = feeRateParam(params.feeRate);
      const listing = params.listing;
      if (!listing || typeof listing !== "object") throw invalid("listing is required");
      let marketFee: { address: string; sats: number } | undefined;
      if (params.marketFee != null) {
        const m = params.marketFee as Record<string, unknown>;
        if (typeof m.address !== "string" || !m.address)
          throw invalid("marketFee.address is required");
        marketFee = { address: m.address, sats: Number(amountParam(m.sats, "marketFee.sats")) };
      }
      const broadcast = params.broadcast !== false;
      const adapter = await adapterWithOffers(deps);
      // Every check runs before the prompt.
      const purchase = await deps.runWithAuthority(() =>
        adapter
          .beginInstantOfferPurchase({
            listing: listing as RgbInstantOfferListing,
            offer: terms,
            maxBtcSpend,
            marketFee,
            feeRate,
          })
          .catch((e) => {
            throw providerError(e);
          }),
      );
      let dispatched = false;
      let result;
      try {
        const label = await assetLabel(adapter, purchase.assetId);
        const confirmed = await deps.confirm({
          type: "RGB_BUY_INSTANT_OFFER",
          domain,
          params: {
            assetId: purchase.assetId,
            ...label,
            offerAmount: purchase.amount,
            priceSats: purchase.priceSats,
            feeSats: purchase.feeSats,
            ...(marketFee
              ? { marketFeeSats: marketFee.sats, marketFeeAddress: marketFee.address }
              : {}),
            netSpendSats: purchase.netSpendSats,
            payoutAddress: purchase.payoutAddress,
            minConfirmations: purchase.minConfirmations,
            broadcast,
          },
        });
        if (!confirmed) throw new Error("Instant offer purchase cancelled by user");
        result = await deps.runWithAuthority(() =>
          adapter
            .completeInstantOfferPurchase({ purchaseId: purchase.purchaseId, broadcast })
            .catch((e) => {
              throw providerError(e);
            }),
        );
        dispatched = true;
      } finally {
        if (!dispatched)
          await adapter.abortInstantOfferPurchase(purchase.purchaseId).catch(() => {});
      }
      await recordPurchase({
        txid: result.txid,
        origin,
        assetId: purchase.assetId,
        amount: purchase.amount,
        priceSats: purchase.priceSats,
        createdAt: now(),
        ...(result.waitingSafeHeight ? { waitingSafeHeight: true } : {}),
      }).catch(() => {});
      deps.stateChanged();
      return broadcast
        ? { txid: result.txid, ...(result.waitingSafeHeight ? { waitingSafeHeight: true } : {}) }
        : { txid: result.txid, signedPsbt: result.signedPsbt };
    }
  }
}

/** An offer as the wallet's own Offers screen shows it, whichever site created it. */
export interface WalletInstantOfferView {
  offerId: string;
  origin: string;
  assetId: string;
  amount: string;
  priceSats: string;
  stage: InstantOfferStage;
  createdAt: number;
  /** The move (stage `moving`) or the confirmed TX that spent the offer's output. */
  txid?: string;
}

/**
 * Clear the waiting mark of purchases the wallet has broadcast since: their receive left
 * `WaitingSafeHeight`. A wallet that cannot list transfers leaves the marks as they are.
 */
async function settleWaitingPurchases(
  adapter: InstantOfferAdapter,
  purchases: InstantPurchaseRecord[],
): Promise<InstantPurchaseRecord[]> {
  const waiting = purchases.filter((p) => p.waitingSafeHeight);
  if (waiting.length === 0 || typeof adapter.listTransfers !== "function") return purchases;
  const sent = new Set<string>();
  for (const assetId of new Set(waiting.map((p) => p.assetId))) {
    try {
      const raw = await adapter.listTransfers({ asset_id: assetId });
      const rows: Array<{ txid?: unknown; status?: unknown }> = Array.isArray(raw) ? raw : [];
      for (const p of waiting.filter((w) => w.assetId === assetId)) {
        const row = rows.find((r) => r?.txid === p.txid);
        if (row && row.status !== "WaitingSafeHeight") sent.add(p.txid);
      }
    } catch {
      // keep the mark: checked again on the next listing
    }
  }
  if (sent.size === 0) return purchases;
  const settled = purchases.map((p) => {
    if (!sent.has(p.txid)) return p;
    const { waitingSafeHeight: _waiting, ...rest } = p;
    return rest;
  });
  for (const p of settled.filter((s) => sent.has(s.txid))) await recordPurchase(p).catch(() => {});
  return settled;
}

/** Every site's offers, newest first, and the purchases this wallet made. */
export async function listWalletInstantOffers(adapter: InstantOfferAdapter): Promise<{
  offers: WalletInstantOfferView[];
  purchases: InstantPurchaseRecord[];
}> {
  const purchases = await settleWaitingPurchases(
    adapter,
    (await readPurchases()).sort((a, b) => b.createdAt - a.createdAt),
  );
  if (!(await adapter.supportsInstantOffers())) return { offers: [], purchases };
  const records = Object.values(await readStore()).sort((a, b) => b.createdAt - a.createdAt);
  const offers: WalletInstantOfferView[] = [];
  for (const r of records) {
    const { listing: _listing, ...view } = (await offerView(
      adapter,
      r,
    )) as WalletInstantOfferView & {
      listing?: unknown;
    };
    offers.push(view);
  }
  return { offers, purchases };
}

/**
 * Cancel an offer from the wallet's own Offers screen (the screen asks first): the tokens move
 * back to the wallet; until that TX confirms a buyer can still take the offer.
 */
export async function cancelWalletInstantOffer(
  adapter: InstantOfferAdapter,
  origin: string,
  offerId: string,
  feeRate?: number,
): Promise<{ stage: "cancelling" | "cancelled"; txid?: string }> {
  const record = await ownRecord(origin, offerId);
  if (!record.sellerOutpoint) {
    await deleteRecord(origin, record.offerId);
    return { stage: "cancelled" };
  }
  const view = await offerView(adapter, record);
  if (view.stage !== "ready" && view.stage !== "cancelling") {
    throw invalid(`The offer is ${view.stage}`);
  }
  const { txid } = await adapter
    .cancelInstantOffer({ offerId: record.sellerOutpoint, feeRate: feeRateParam(feeRate) })
    .catch((e) => {
      throw providerError(e);
    });
  return { stage: "cancelling", txid };
}
