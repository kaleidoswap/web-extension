import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import type { ProtocolType } from "@/protocols/types/base";
import type { UnifiedAssetView } from "@/types/wallet";
import { getLightningSpendableBalanceSat } from "@/lib/wallet/node-info";
import { BTC_ASSET_ID } from "@/types/wallet";
import type { WithdrawDetectedAddressType } from "@/lib/transfers/execution";
import { estimateLiquidSendFeeSat } from "@/lib/transfers/liquid-fees";
import { maxSendableRawAmount } from "@/lib/assets/amounts";

const WITHDRAW_BALANCE_ERROR_PREFIXES = ["Error: You don't have this asset"] as const;

/**
 * Unit label for the raw balance on the Send screen's balance card. BTC
 * balances are sats; the asset's ticker ("BTC") would misread them by 10^8.
 */
export function withdrawBalanceUnitLabel(
  assetId: string,
  ticker: string | undefined,
): string | undefined {
  return assetId === BTC_ASSET_ID ? "sats" : ticker;
}

export function clearWithdrawBalanceValidationError(current: string | null): string | null {
  if (!current) return null;
  if (WITHDRAW_BALANCE_ERROR_PREFIXES.some((prefix) => current.startsWith(prefix))) {
    return null;
  }
  return current;
}

/** Vbytes reserved for an on-chain BTC send's network fee on Max. */
export const ONCHAIN_SEND_FEE_RESERVE_VBYTES = 150;
/** Routing-fee headroom kept on Max for a Lightning send: max(floor, rate × balance). */
export const LIGHTNING_ROUTING_FEE_RESERVE_MIN_SAT = 10;
export const LIGHTNING_ROUTING_FEE_RESERVE_RATE = 0.01;
/** Arkade pays Lightning through an Intents swap whose spread is only quoted per amount. */
export const ARKADE_LIGHTNING_SWAP_FEE_RESERVE_MIN_SAT = 100;
export const ARKADE_LIGHTNING_SWAP_FEE_RESERVE_RATE = 0.02;

/**
 * Sats Max leaves unspent so a BTC send can still pay its own fee from the same
 * balance. Direct Spark/Arkade/bark transfers and asset amounts reserve nothing.
 */
export function withdrawMaxFeeReserveSat(args: {
  assetId: string;
  addressType: WithdrawDetectedAddressType;
  routeAccount: WalletAccountId | undefined;
  balanceSat: number;
  feeRateSatPerVb: number;
}): number {
  const { assetId, addressType, routeAccount, balanceSat, feeRateSatPerVb } = args;
  if (assetId !== BTC_ASSET_ID) return 0;
  if (
    addressType === "lightning" ||
    addressType === "lightning-address" ||
    addressType === "lnurl-pay"
  ) {
    const [minSat, rate] =
      routeAccount === "ARKADE"
        ? [ARKADE_LIGHTNING_SWAP_FEE_RESERVE_MIN_SAT, ARKADE_LIGHTNING_SWAP_FEE_RESERVE_RATE]
        : [LIGHTNING_ROUTING_FEE_RESERVE_MIN_SAT, LIGHTNING_ROUTING_FEE_RESERVE_RATE];
    return Math.max(minSat, Math.ceil(balanceSat * rate));
  }
  // Liquid pays lwk's default rate, not the Bitcoin presets this screen
  // works with: reserve what that send will actually cost.
  if (addressType === "liquid") return estimateLiquidSendFeeSat(false);
  if (routeAccount !== "ARKADE" && (addressType === "bitcoin" || addressType === "rgb")) {
    return Math.ceil(ONCHAIN_SEND_FEE_RESERVE_VBYTES * feeRateSatPerVb);
  }
  return 0;
}

/**
 * The most the selected route can send: the balance less the fee it pays from
 * that same balance. This is what Max fills in. A drainable Liquid L-BTC send
 * pays its fee out of the amount, so it can send the whole balance.
 */
export function withdrawMaxSendableRaw(args: {
  assetId: string;
  addressType: WithdrawDetectedAddressType;
  routeAccount: WalletAccountId | undefined;
  balanceRaw: number;
  feeRateSatPerVb: number;
  liquidDrainable: boolean;
}): number {
  const { balanceRaw, liquidDrainable, ...rest } = args;
  if (liquidDrainable) return Math.max(0, Math.floor(balanceRaw));
  return maxSendableRawAmount(
    balanceRaw,
    withdrawMaxFeeReserveSat({ ...rest, balanceSat: balanceRaw }),
  );
}

/**
 * Set when the entered amount is more than Max would fill in. Above the balance
 * the send cannot happen, so Review stays closed (`blocking`). Between the max
 * and the balance it only may not leave enough for the fee: the reserve behind
 * the max is an estimate, so the form warns and the send's own review decides.
 * An empty account is reported by the empty-account notice, and an amount fixed
 * by the invoice is not checked.
 */
export function getWithdrawAmountOverMax(args: {
  enteredRaw: number;
  amountEnterable: boolean;
  balanceRaw: number;
  maxSendableRaw: number;
}): { maxSendableRaw: number; blocking: boolean } | null {
  if (!args.amountEnterable || args.balanceRaw <= 0) return null;
  if (!(args.enteredRaw > 0) || args.enteredRaw <= args.maxSendableRaw) return null;
  return { maxSendableRaw: args.maxSendableRaw, blocking: args.enteredRaw > args.balanceRaw };
}

interface ResolveWithdrawBalanceArgs {
  assetId: string;
  mode: "spendable" | "offchain_outbound";
  protocol?: ProtocolType;
  addressType: WithdrawDetectedAddressType;
  balance: number;
  assetInventory: UnifiedAssetView[];
  firstConnectedProtocol: ProtocolType | undefined;
  selectedAssetAccount: WalletAccountId | null;
  selectedAssetProtocol: ProtocolType | undefined;
}

interface ResolvedWithdrawBalance {
  balance: number;
  validationError: string | null;
  /**
   * The paying account holds none of the asset. Information, not an error:
   * the destination is fine, the account just needs funds first.
   */
  accountEmpty: boolean;
}

export interface WithdrawEmptyAccountNotice {
  assetTicker: string;
  accountLabel?: string;
}

/**
 * The neutral "this account is empty" notice for the Send screen. A blocking
 * validation error (invalid address, network mismatch) takes precedence.
 */
export function getWithdrawEmptyAccountNotice(args: {
  accountEmpty: boolean;
  validationError: string | null;
  assetTicker: string;
  accountLabel: string | undefined;
}): WithdrawEmptyAccountNotice | null {
  if (!args.accountEmpty) return null;
  if (args.validationError?.startsWith("Error:")) return null;
  return { assetTicker: args.assetTicker, accountLabel: args.accountLabel };
}

/**
 * Another route that reaches the same destination from a funded account, to
 * offer when the selected account is empty. The first match keeps the
 * resolver's preference order.
 */
export function findFundedAlternativeRoute<
  T extends { account: WalletAccountId; disabled?: boolean },
>(args: {
  routes: readonly T[];
  activeAccount: WalletAccountId | undefined;
  balanceSatFor: (account: WalletAccountId) => number | undefined;
  /** Offer only accounts on the active account's network, so a test-network
   * send is never switched onto mainnet funds (or the reverse). */
  networkFor?: (account: WalletAccountId) => string | undefined;
}): T | null {
  const activeNetwork =
    args.activeAccount && args.networkFor ? args.networkFor(args.activeAccount) : undefined;
  return (
    args.routes.find(
      (route) =>
        route.account !== args.activeAccount &&
        !route.disabled &&
        (args.balanceSatFor(route.account) ?? 0) > 0 &&
        (activeNetwork === undefined || args.networkFor?.(route.account) === activeNetwork),
    ) ?? null
  );
}

/** Whether the balance state alone keeps the Review button disabled. */
export function isWithdrawBlockedByBalance(
  validationError: string | null,
  emptyAccountNotice: WithdrawEmptyAccountNotice | null,
): boolean {
  return Boolean(validationError?.startsWith("Error:")) || emptyAccountNotice !== null;
}

export async function resolveWithdrawBalance(
  args: ResolveWithdrawBalanceArgs,
): Promise<ResolvedWithdrawBalance> {
  const {
    assetId,
    mode,
    protocol,
    addressType,
    balance,
    assetInventory,
    firstConnectedProtocol,
    selectedAssetAccount,
    selectedAssetProtocol,
  } = args;

  if (assetId === BTC_ASSET_ID) {
    let spendable = balance ?? 0;

    if (
      protocol === "RGB_LN" &&
      (addressType === "lightning" || addressType === "lightning-address")
    ) {
      const info = await backgroundApi.getNodeInfo("RGB_LN");
      spendable = getLightningSpendableBalanceSat(info);
    } else if (protocol) {
      const btcBalance = await backgroundApi.getOnchainBalance(protocol);
      spendable = btcBalance?.confirmed ?? btcBalance?.total ?? balance ?? 0;
    } else if (firstConnectedProtocol) {
      const btcBalance = await backgroundApi.getOnchainBalance(firstConnectedProtocol);
      spendable = btcBalance?.confirmed ?? btcBalance?.total ?? balance ?? 0;
    }

    return { balance: spendable, validationError: null, accountEmpty: spendable === 0 };
  }

  const localAsset = assetInventory.find((asset) => asset.asset_id === assetId);
  if (localAsset) {
    const availableBalance =
      mode === "offchain_outbound"
        ? (localAsset.balance?.offchain_outbound ?? 0)
        : (localAsset.balance?.spendable ?? localAsset.balance?.available ?? 0);

    return {
      balance: availableBalance,
      validationError: null,
      accountEmpty: availableBalance === 0,
    };
  }

  try {
    const fallbackProtocol =
      protocol ??
      selectedAssetProtocol ??
      (selectedAssetAccount === "ARKADE"
        ? "ARKADE"
        : selectedAssetAccount === "SPARK"
          ? "SPARK"
          : "RGB_LN");
    const assetBalance = await backgroundApi.getAssetBalance(assetId, fallbackProtocol);
    const availableBalance =
      mode === "offchain_outbound"
        ? (assetBalance?.offchain_outbound ?? 0)
        : (assetBalance?.spendable ?? assetBalance?.available ?? 0);

    return {
      balance: availableBalance,
      validationError: null,
      accountEmpty: availableBalance === 0,
    };
  } catch {
    return {
      balance: 0,
      validationError: "Error: You don't have this asset. Cannot proceed with withdrawal.",
      accountEmpty: false,
    };
  }
}
