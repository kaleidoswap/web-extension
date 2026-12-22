/**
 * What a `liquidnetwork:`/`liquidtestnet:` payment URI asks the wallet to send,
 * resolved without guessing: the scheme must agree with the address, the
 * address with the Liquid account's chain, and an amount is only accepted in
 * the unit of an asset whose precision is known — L-BTC from the pinned policy
 * asset ids, anything else from the wallet's inventory.
 */
import { decimalToBaseUnits, findAssetPrecision } from "@/lib/assets/amounts";
import type { LiquidUriParams } from "@/lib/transfers/bip21";
import {
  canonicalLiquidAssetId,
  isLiquidPolicyAsset,
  liquidPolicyAssetId,
} from "@/lib/wallet/liquid-assets";
import {
  detectLiquidAddressNetwork,
  validateDestinationNetworkCompatibility,
  type WalletAccountNetwork,
} from "@/lib/wallet/networks";
import { BTC_ASSET_ID } from "@/types/wallet";

export interface LiquidUriAssetOption {
  asset_id: string;
  precision: number;
  protocol?: string;
  layer?: string;
}

export type LiquidUriResolution =
  | {
      ok: true;
      /** The unified BTC id for L-BTC, else the Liquid asset's id. */
      assetId: string;
      /** The amount as the entry field shows it: sats for L-BTC, whole units otherwise. */
      amountDisplay?: string;
    }
  | { ok: false; error: string };

/**
 * Resolve a decoded Liquid URI against the connected Liquid account's network
 * and the assets the wallet knows. Every refusal names what did not line up.
 */
export function resolveLiquidUriPayment(args: {
  uri: LiquidUriParams;
  /** The Liquid account's network; undefined while it is not connected. */
  liquidNetwork: WalletAccountNetwork | undefined;
  assets: LiquidUriAssetOption[];
}): LiquidUriResolution {
  const { uri, liquidNetwork, assets } = args;

  // The scheme names a chain; the address names one too. They must agree,
  // or the URI is contradicting itself and nothing about it can be trusted.
  const addressNetwork = detectLiquidAddressNetwork(uri.address);
  if (!addressNetwork) {
    return {
      ok: false,
      error: "Error: Could not determine which Liquid network this address belongs to.",
    };
  }
  const schemeIsMainnet = uri.scheme === "liquidnetwork";
  if (schemeIsMainnet !== (addressNetwork === "mainnet")) {
    return {
      ok: false,
      error: `Error: This ${uri.scheme}: URI carries a ${addressNetwork === "mainnet" ? "mainnet" : "test-network"} address.`,
    };
  }
  if (liquidNetwork) {
    const mismatch = validateDestinationNetworkCompatibility({
      destination: uri.address,
      addressType: "liquid",
      accountNetwork: liquidNetwork,
    });
    if (mismatch) return { ok: false, error: mismatch };
  }

  // The target asset. L-BTC is recognised from its pinned id, so a URI that
  // names it resolves the same way whether or not the inventory has loaded.
  let assetId: string;
  let precision: number;
  const uriAssetId = uri.assetid ? canonicalLiquidAssetId(uri.assetid) : null;
  if (uri.assetid && !uriAssetId) {
    return { ok: false, error: "Error: Liquid URI names an invalid asset id." };
  }
  if (!uriAssetId) {
    assetId = BTC_ASSET_ID;
    precision = 8;
  } else if (isLiquidPolicyAsset(uriAssetId)) {
    if (liquidNetwork && uriAssetId !== liquidPolicyAssetId(liquidNetwork)) {
      return { ok: false, error: "Error: This URI asks for L-BTC of another Liquid network." };
    }
    assetId = BTC_ASSET_ID;
    precision = 8;
  } else {
    const matched = assets.find(
      (asset) => asset.protocol === "LIQUID" && asset.asset_id.toLowerCase() === uriAssetId,
    );
    if (!matched) {
      return {
        ok: false,
        error:
          "Error: This Liquid asset is not in your wallet yet, so its amount unit is unknown. Wait for the Liquid balance to load and try again.",
      };
    }
    if (matched.layer === "BTC_LIQUID") {
      assetId = BTC_ASSET_ID;
      precision = 8;
    } else {
      assetId = matched.asset_id;
      const known = findAssetPrecision(assets, matched.asset_id);
      if (known === null) {
        return { ok: false, error: "Error: The precision of this Liquid asset is unknown." };
      }
      precision = known;
    }
  }

  if (uri.amountText === undefined) return { ok: true, assetId };
  // Exact: the URI's decimal shifted by the asset's precision, no float in
  // between. L-BTC is entered in sats, other assets in whole units.
  const baseUnits = decimalToBaseUnits(uri.amountText, precision);
  if (baseUnits === null || baseUnits <= 0) {
    return {
      ok: false,
      error: `Error: Liquid URI amount ${uri.amountText} has more decimals than this asset allows (${precision}).`,
    };
  }
  return {
    ok: true,
    assetId,
    amountDisplay: assetId === BTC_ASSET_ID ? String(baseUnits) : uri.amountText,
  };
}
