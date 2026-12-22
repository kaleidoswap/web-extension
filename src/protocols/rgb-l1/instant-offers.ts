/**
 * The wallet-engine instant-offer (pre-signed RGB sale) calls the extension
 * uses on the RGB-L1 adapter. An engine or wasm build without them reports
 * `supportsInstantOffers() === false`.
 */
import type { IRgbInstantOfferOperations } from "@kaleidoswap/wallet-engine";

export type InstantOfferStage = "moving" | "ready" | "cancelling" | "sold" | "cancelled";

export type InstantOfferAdapter = Pick<
  IRgbInstantOfferOperations,
  | "getInstantOfferCapacity"
  | "prepareInstantOfferOutput"
  | "createInstantOffer"
  | "getInstantOffer"
  | "cancelInstantOffer"
  | "beginInstantOfferPurchase"
  | "completeInstantOfferPurchase"
  | "abortInstantOfferPurchase"
> & {
  supportsInstantOffers(): Promise<boolean>;
  refreshBalances(opts?: { signal?: AbortSignal }): Promise<void>;
  getAsset?(assetId: string): Promise<{ ticker?: string; name?: string; precision?: number }>;
  /** The asset's transfers, to see when a purchase waiting for the safe height went out. */
  listTransfers?(options?: { asset_id?: string }): Promise<unknown>;
};
