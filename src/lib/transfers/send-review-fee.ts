import type { WalletAccountId } from "@/lib/wallet/accounts";
import type { WithdrawDetectedAddressType } from "@/lib/transfers/execution";
import { BTC_ASSET_ID } from "@/types/wallet";

/** arkd's usual dust when the operator's own figure has not loaded. */
export const ARKADE_DEFAULT_DUST_SAT = 330;

export function arkadeDustSat(serverDustSat: number | null | undefined): number {
  return typeof serverDustSat === "number" && Number.isFinite(serverDustSat) && serverDustSat > 0
    ? serverDustSat
    : ARKADE_DEFAULT_DUST_SAT;
}

/** The Arkade send the route makes: an Ark transfer, or a collaborative exit on-chain. */
export function arkadeSendKind(args: {
  addressType: WithdrawDetectedAddressType;
  routeAccount: WalletAccountId | undefined;
  assetId: string;
}): "transfer" | "offboard" | null {
  if (args.assetId !== BTC_ASSET_ID) return null;
  if (args.addressType === "arkade") return "transfer";
  if (args.addressType === "bitcoin" && args.routeAccount === "ARKADE") return "offboard";
  return null;
}

export type ArkadeAmountIssue =
  | { reason: "below-dust"; dustSat: number }
  | { reason: "below-dust-after-fee"; dustSat: number; feeSat: number };

/**
 * An Arkade BTC amount the operator will refuse. Below its dust an Ark
 * transfer only makes an unspendable sub-dust output, and an exit output
 * cannot exist at all; an exit pays its fee out of the amount, so what is
 * left after that fee must clear dust too. Null when fine or not entered yet.
 */
export function getArkadeAmountIssue(args: {
  kind: "transfer" | "offboard" | null;
  amountSat: number;
  dustSat: number;
  offboardFeeSat?: number | null;
}): ArkadeAmountIssue | null {
  const { kind, amountSat, dustSat, offboardFeeSat } = args;
  if (!kind || !(amountSat > 0)) return null;
  if (amountSat < dustSat) return { reason: "below-dust", dustSat };
  if (kind === "offboard" && typeof offboardFeeSat === "number" && offboardFeeSat > 0) {
    if (amountSat - offboardFeeSat < dustSat) {
      return { reason: "below-dust-after-fee", dustSat, feeSat: offboardFeeSat };
    }
  }
  return null;
}

export function arkadeAmountIssueMessage(
  issue: ArkadeAmountIssue,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  return issue.reason === "below-dust"
    ? t("walletUx.arkadeBelowDust", { dust: issue.dustSat.toLocaleString("en-US") })
    : t("walletUx.arkadeBelowDustAfterFee", {
        dust: issue.dustSat.toLocaleString("en-US"),
        fee: issue.feeSat.toLocaleString("en-US"),
      });
}

export type SendReviewFee =
  /** A fee paid on top of the amount, or out of it when `deducted`. */
  | {
      kind: "amount";
      feeSat: number;
      exact: boolean;
      deducted: boolean;
      /** The part of `feeSat` that goes to the partner of a maker swap. */
      partnerFeeSat?: number;
    }
  /** The rail charges no network fee for this send. */
  | { kind: "none" }
  /** A fee is charged but its size is not known before the send. */
  | { kind: "unknown"; deducted: boolean }
  /** No estimate to show (e.g. a Lightning routing fee, settled when paid). */
  | { kind: "hidden" };

/**
 * The fee the review shows for a route. Ark transfers and Spark transfers
 * carry no fee. An Arkade exit pays the operator's on-chain output fee out of
 * the amount, not the fee rate this screen offers. A Liquid drain pays its fee
 * out of the amount too. Everything else is the estimate the screen computed,
 * if it has one.
 */
export function resolveSendReviewFee(args: {
  addressType: WithdrawDetectedAddressType;
  routeAccount: WalletAccountId | undefined;
  assetId: string;
  estimatedFeeSat: number;
  arkadeOffboardFeeSat: number | null | undefined;
  sparkLightningFeeSat?: number | null | undefined;
  liquidDrain: boolean;
}): SendReviewFee {
  const arkade = arkadeSendKind(args);
  if (arkade === "transfer") return { kind: "none" };
  if (arkade === "offboard") {
    const fee = args.arkadeOffboardFeeSat;
    return typeof fee === "number" && Number.isFinite(fee) && fee >= 0
      ? { kind: "amount", feeSat: Math.ceil(fee), exact: false, deducted: true }
      : { kind: "unknown", deducted: true };
  }
  if (args.addressType === "lightning" && args.routeAccount === "SPARK") {
    const fee = args.sparkLightningFeeSat;
    return typeof fee === "number" && Number.isFinite(fee) && fee >= 0
      ? { kind: "amount", feeSat: Math.ceil(fee), exact: false, deducted: false }
      : { kind: "hidden" };
  }
  if (args.addressType === "spark") return { kind: "none" };
  if (args.addressType === "arkade") return { kind: "none" };
  if (args.addressType === "liquid") {
    return {
      kind: "amount",
      feeSat: args.estimatedFeeSat,
      exact: false,
      deducted: args.liquidDrain,
    };
  }
  return args.estimatedFeeSat > 0
    ? { kind: "amount", feeSat: args.estimatedFeeSat, exact: false, deducted: false }
    : { kind: "hidden" };
}

/**
 * What the recipient gets and what leaves the balance, in sats. A deducted
 * fee comes out of what the recipient receives; any other fee is added on top
 * of the amount (BTC only: an asset send pays its fee in another balance).
 */
export function sendReviewAmounts(args: { amount: number; fee: SendReviewFee; btc: boolean }): {
  recipientReceives: number;
  totalDeducted: number | null;
} {
  const { amount, fee, btc } = args;
  if (fee.kind === "amount") {
    if (fee.deducted) {
      return { recipientReceives: Math.max(0, amount - fee.feeSat), totalDeducted: amount };
    }
    return { recipientReceives: amount, totalDeducted: btc ? amount + fee.feeSat : null };
  }
  if (fee.kind === "unknown" && fee.deducted) {
    return { recipientReceives: amount, totalDeducted: amount };
  }
  return { recipientReceives: amount, totalDeducted: btc && fee.kind === "none" ? amount : null };
}

/**
 * Whether a Bitcoin destination is this wallet's own Arkade boarding address:
 * a top-up into Arkade, paid from another account, never from Arkade itself.
 */
export function isOwnArkadeBoardingAddress(
  destination: string,
  boardingAddress: string | undefined,
): boolean {
  const target = destination.trim();
  if (!target || !boardingAddress) return false;
  return target.toLowerCase() === boardingAddress.trim().toLowerCase();
}
