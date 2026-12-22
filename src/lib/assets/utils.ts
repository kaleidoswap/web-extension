/**
 * Shared asset helpers.
 *
 * Centralises the UnifiedAsset → WalletAsset mapping and RGB filter logic
 * that was previously duplicated in wallet-store.ts and Dashboard.tsx.
 */

import type { UnifiedAsset } from "@/protocols/types/base";
import {
  BTC_ASSET_ID,
  type WalletAsset,
  type UnifiedAssetView,
  type AssetFamily,
} from "@/types/wallet";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import { isRgbProtocolValue } from "@/lib/wallet/routing";
import { getKnownAsset } from "@/lib/assets/known-assets";
import type { WalletAccountNetwork } from "@/lib/wallet/networks";
import { collectibleFromMetadata } from "@/protocols/rgb-l1/collectibles";

export function isCanonicalRgbAssetId(assetId: string | null | undefined): boolean {
  return typeof assetId === "string" && assetId.startsWith("rgb:");
}

export function getAccountIdForProtocol(protocol: UnifiedAsset["protocol"]): WalletAccountId {
  switch (protocol) {
    case "RGB_L1":
      return "RGB_L1";
    case "SPARK":
      return "SPARK";
    case "ARKADE":
      return "ARKADE";
    case "BARK":
      return "BARK";
    case "LIQUID":
      return "LIQUID";
    default:
      return "RGB";
  }
}

export function getAssetFamilyForUnifiedAsset(asset: UnifiedAsset): AssetFamily {
  // Liquid policy assets have their own IDs and stay in the LIQUID family.
  if (asset.id === BTC_ASSET_ID) return "BTC";
  switch (asset.protocol) {
    case "SPARK":
      return "SPARK";
    case "ARKADE":
      return "ARKADE";
    case "LIQUID":
      return "LIQUID";
    default:
      return "RGB";
  }
}

/**
 * A CFA has no ticker, and the engine falls back to the start of its contract
 * ID; its name reads better as the unit.
 */
function collectibleUnit(
  asset: UnifiedAsset,
  collectible: ReturnType<typeof collectibleFromMetadata>,
): string | undefined {
  if (collectible?.schema !== "Cfa" || !asset.name) return undefined;
  return asset.ticker && asset.ticker !== asset.id.slice(0, 6) ? asset.ticker : asset.name;
}

export function mapUnifiedToAssetView(
  asset: UnifiedAsset,
  accountNetwork?: WalletAccountNetwork,
): UnifiedAssetView {
  const accountId = getAccountIdForProtocol(asset.protocol);
  const assetFamily = getAssetFamilyForUnifiedAsset(asset);
  const richerBalance = asset.balance as UnifiedAsset["balance"] & {
    settled?: number;
    future?: number;
    spendable?: number;
    offchain_outbound?: number;
    offchain_inbound?: number;
  };

  const known = getKnownAsset(accountId, accountNetwork, asset.id);
  const collectible = collectibleFromMetadata(asset.metadata);

  return {
    key: `${accountId}:${asset.protocol}:${asset.id}:${asset.layer}`,
    asset_id: asset.id,
    ticker: known?.ticker ?? collectibleUnit(asset, collectible) ?? asset.ticker,
    name: known?.name ?? asset.name,
    icon: known?.logoUri ?? asset.icon,
    ...(accountNetwork && { accountNetwork }),
    protocol: asset.protocol,
    layer: asset.layer,
    precision: asset.precision,
    accountId,
    assetFamily,
    isNativeBtc: asset.id === BTC_ASSET_ID,
    balance: {
      total: asset.balance.total || 0,
      available: asset.balance.available || 0,
      pending: asset.balance.pending || 0,
      locked: asset.balance.locked || 0,
      settled: richerBalance.settled ?? asset.balance.available ?? 0,
      future: richerBalance.future ?? asset.balance.pending ?? 0,
      spendable: richerBalance.spendable ?? asset.balance.available ?? 0,
      offchain_outbound: richerBalance.offchain_outbound ?? asset.balance.locked ?? 0,
      offchain_inbound: richerBalance.offchain_inbound ?? 0,
    },
    capabilities: {
      ...asset.capabilities,
    },
    ...(collectible && { collectible }),
  };
}

/** BTC is not an RGB asset — filter it out from RGB asset lists. Covers both
 * RGB-over-Lightning (`RGB`/`RGB_LN`) and node-less on-chain RGB (`RGB_L1`),
 * which the UI presents under the single "RGB" account. */
export const isRgbAsset = (asset: UnifiedAsset): boolean =>
  (isRgbProtocolValue(asset.protocol) || asset.protocol === "RGB_L1") && asset.id !== BTC_ASSET_ID;

export const isRgbAssetView = (asset: UnifiedAssetView): boolean =>
  (asset.accountId === "RGB" || asset.accountId === "RGB_L1") && asset.assetFamily === "RGB";

export const mapAssetViewToWalletAsset = (asset: UnifiedAssetView): WalletAsset => ({
  asset_id: asset.asset_id,
  ticker: asset.ticker,
  name: asset.name,
  precision: asset.precision,
  protocol: asset.protocol,
  layer: asset.layer,
  balance: {
    settled: asset.balance.settled || 0,
    future: asset.balance.future || 0,
    spendable: asset.balance.spendable || 0,
    offchain_outbound: asset.balance.offchain_outbound || 0,
    offchain_inbound: asset.balance.offchain_inbound || 0,
  },
});

export const mapUnifiedToWalletAsset = (asset: UnifiedAsset): WalletAsset =>
  mapAssetViewToWalletAsset(mapUnifiedToAssetView(asset));
