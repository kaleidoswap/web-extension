import type { WalletAccountId } from "@/lib/wallet/accounts";
import type { WithdrawDetectedAddressType } from "./withdraw-execution";

/**
 * Destination formats that can receive a non-BTC asset, by the account that
 * holds it. Send opened from an asset's page stays on that asset, so any other
 * destination is refused instead of silently switching to BTC.
 */
const LOCKED_ASSET_DESTINATIONS: Partial<
  Record<WalletAccountId, readonly WithdrawDetectedAddressType[]>
> = {
  RGB: ["rgb", "lightning"],
  RGB_L1: ["rgb", "lightning"],
  SPARK: ["spark", "crosschain"],
  ARKADE: ["arkade"],
  LIQUID: ["liquid"],
};

const LOCKED_ASSET_FORMATS: Partial<Record<WalletAccountId, string>> = {
  RGB: "RGB invoice · RGB Lightning invoice",
  RGB_L1: "RGB invoice · RGB Lightning invoice",
  SPARK: "Spark address",
  ARKADE: "Arkade address",
  LIQUID: "Liquid address",
};

export function lockedAssetDestinationTypes(
  accountId: WalletAccountId | undefined,
): readonly WithdrawDetectedAddressType[] {
  return (accountId && LOCKED_ASSET_DESTINATIONS[accountId]) || [];
}

export function lockedAssetFormats(accountId: WalletAccountId | undefined): string | null {
  return (accountId && LOCKED_ASSET_FORMATS[accountId]) || null;
}

/** Whether the detected destination type can receive an asset held by `accountId`. */
export function canDestinationReceiveLockedAsset(
  accountId: WalletAccountId | undefined,
  addressType: WithdrawDetectedAddressType,
): boolean {
  return lockedAssetDestinationTypes(accountId).includes(addressType);
}

/**
 * Destination types whose detection falls back to BTC even though the locked
 * asset can be sent there; the screen re-selects the locked asset for them.
 */
export function shouldReselectLockedAsset(addressType: WithdrawDetectedAddressType): boolean {
  return addressType === "spark" || addressType === "arkade" || addressType === "liquid";
}
