import { decodeInvoice as decodeBolt11Invoice } from "@getalby/lightning-tools";
import { decodeBolt11Locally } from "@/lib/transfers/invoice-decode";
import { classifyDestination } from "@kaleidoswap/wallet-engine";

import { formatRawAmount } from "@/lib/assets/amounts";
import { toEngineProtocol } from "@/lib/wallet/routing";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import {
  arkadeAmountIssueMessage,
  arkadeDustSat,
  arkadeSendKind,
  getArkadeAmountIssue,
} from "@/lib/transfers/send-review-fee";
import type { ArkadeIntentsSendQuote } from "@/lib/runtime/background-api-protocol";
import type { ResolvedSendRoute } from "@/lib/transfers/route-resolver";
import { getLightningCapacityError } from "@/lib/transfers/route-resolver";
import type { ProtocolType } from "@/protocols/types/base";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import { BTC_ASSET_ID } from "@/types/wallet";
import type { TransferValidationIssue } from "@/lib/transfers/shared";
import { log } from "@/lib/log";
import { normalizeRgbAssignment, type RgbAssignment } from "@/lib/transfers/rgb-invoice-amount";
import { isValidSparkAddress } from "@/lib/transfers/spark-address";

export type WithdrawAddressType =
  "bitcoin" | "spark" | "arkade" | "lightning" | "lightning-address" | "lnurl-pay" | "rgb";

// `"liquid"` is extension-local: kaleido-ui's WithdrawAddressType (v0.1.88)
// doesn't enumerate it yet, so we widen the detected type here and cast at the
// few kaleido-ui component boundaries. Drop the extra member once kaleido-ui
// adds `liquid` to WithdrawAddressType.
// `"crosschain"` is extension-local too — an EVM/Solana recipient handled by
// the Flashnet Orchestra cross-chain withdraw panel, not by the standard send
// plan builder (so it is deliberately NOT an ExecutableWithdrawAddressType).
export type WithdrawDetectedAddressType =
  WithdrawAddressType | "unknown" | "invalid" | "liquid" | "crosschain";

export interface WithdrawDecodedLnInvoice {
  paymentHash: string;
  amount?: number;
  amountMsat?: number;
  description?: string;
  expiresAt: number;
  destination: string;
  asset_id?: string;
  asset_amount?: number;
}

export interface WithdrawDecodedRgbInvoice {
  recipient_id?: string;
  asset_id?: string;
  assignment?: { type: string; value: number } | null;
  transport_endpoints?: string[];
  recipient_type?: string;
  /** Unix seconds; present when the decoder reported an expiry. */
  expiration_timestamp?: number;
}

export interface WithdrawAssetOption {
  asset_id: string;
  ticker: string;
  name?: string;
  precision: number;
  accountId?: WalletAccountId;
  protocol?: ProtocolType;
  balance?: {
    spendable?: number;
    available?: number;
    settled?: number;
    total?: number;
  };
  /** Engine layer tag (e.g. "BTC_LIQUID" marks the L-BTC policy-asset row). */
  layer?: string;
  icon?: string;
  /** Set for an RGB collectible: a UDA is one token, a CFA a fungible series. */
  collectibleSchema?: "Uda" | "Cfa";
}

export interface WithdrawBalanceRequest {
  assetId: string;
  mode: "spendable" | "offchain_outbound";
}

export type WithdrawExecutionPlan =
  | {
      kind: "lightning-nwc";
      bolt11: string;
      amountSats?: number;
      requestId: string;
      paymentHash?: string;
    }
  | {
      kind: "lightning";
      protocol?: ProtocolType;
      paymentRequest: { invoice: string; amount?: number };
      paymentHash?: string;
    }
  | {
      kind: "btc-onchain";
      protocol?: ProtocolType;
      address: string;
      amountSats: number;
      feeRate: number;
    }
  | {
      kind: "spark-transfer";
      protocol: "SPARK";
      address: string;
      amountSats: number;
    }
  | {
      kind: "spark-token-transfer";
      protocol: "SPARK";
      address: string;
      tokenIdentifier: string;
      tokenAmount: number;
    }
  | {
      // Arkade -> Lightning over the Intents corridor: an RFQ quote the
      // background already derived and holds. Carrying the id rather than an
      // address is the fund-safety property — execution funds what the
      // background derived, never something the popup hands it — and it is
      // why the quote is fetched for the review rather than at execute time:
      // funding is irreversible, so the spread must be on screen first.
      kind: "arkade-intents-lightning";
      rfqId: string;
      fundAmountSats: number;
      invoiceAmountSats: number;
      feeSats: number;
    }
  | {
      // Bitcoin (RGB-L1) -> Lightning through a maker-rs v2 submarine swap.
      // The swap is created at execute time, not for the review, because it
      // exists on the maker from creation; `maxLockupSat` is what the review
      // showed, and nothing above it is ever locked.
      kind: "maker-submarine";
      invoice: string;
      maxLockupSat: number;
    }
  | {
      kind: "arkade-offboard";
      address: string;
      amountSats: number;
    }
  | {
      kind: "arkade-transfer";
      paymentRequest: { invoice: string; amount: number };
      protocol: "ARKADE";
    }
  | {
      // Liquid send — L-BTC or a Liquid asset (USDt). lwk's sendAsset takes any
      // asset id (incl. the L-BTC policy asset), so both route uniformly.
      kind: "liquid-transfer";
      assetId: string;
      address: string;
      amount: number;
      /** sat/kvB (lwk convention) — omitted so lwk's 0.1 sat/vB default applies. */
      feeRate?: number;
      /**
       * L-BTC only: drain the account to the recipient. `amount` is then the
       * balance the review showed, and the fee comes out of it rather than
       * on top; the result reports what the recipient actually received.
       */
      sendMax?: boolean;
    }
  | {
      kind: "asset-transfer";
      request: {
        assetId: string;
        amount: number;
        recipientId: string;
        assignment: { type: string; value: number } | null;
        transportEndpoints: string[];
        feeRate: number;
        witnessData?: { amount_sat: number; blinding?: number };
        donation?: boolean;
        protocol: "RGB_LN" | "RGB_L1" | "ARKADE";
      };
    }
  | {
      kind: "rgb";
      request: {
        assetId: string;
        amount: number;
        recipientId: string;
        /** The pasted invoice: an RGB-L1 send reads the recipient's key and expiry from it. */
        invoice?: string;
        assignment: { type: string; value: number } | null;
        transportEndpoints: string[];
        feeRate: number;
        witnessData?: { amount_sat: number; blinding?: number };
        donation?: boolean;
        protocol: "RGB_LN" | "RGB_L1";
        minConfirmations?: number;
      };
    };

export type WithdrawExecutionResult =
  | {
      status: "pending";
      txResult: unknown;
      paymentProtocol?: ProtocolType;
      paymentHash: string;
    }
  | {
      status: "confirmed";
      txResult: unknown;
      paymentProtocol?: ProtocolType;
      successTitle: string;
      successDescription: string;
      refetchDelayMs: number;
    }
  | {
      /** An Intents lockup is funded; the swap, not this call, decides paid or refunded. */
      status: "swap-funded";
      txResult: unknown;
      paymentProtocol?: ProtocolType;
      swapId: string;
      refetchDelayMs: number;
    };

export class LightningNwcPaymentOutcomeError extends Error {
  readonly ambiguous: boolean;
  readonly retryable = false;
  readonly paymentHash?: string;

  constructor(message: string, options: { ambiguous: boolean; paymentHash?: string }) {
    super(message);
    this.name = "LightningNwcPaymentOutcomeError";
    this.ambiguous = options.ambiguous;
    this.paymentHash = options.paymentHash;
  }
}

export function classifyWithdrawDestination(input: string): WithdrawDetectedAddressType {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return "unknown";

  // Delegate to wallet-engine's hardened, anchored, fail-closed classifier so
  // every client shares one source of truth for what a destination string is.
  // The engine's classifier is anchored, so it does not match a loose
  // `startsWith("ln")` against arbitrary text, and it covers base58 BTC
  // addresses (1…/3…/m/n) plus the full set of Spark HRPs
  // (sparkt1/sparkl1/spl1 …). Two extension-specific concerns are
  // handled here on top of the engine's `DestinationKind`:
  //  1. Strip a Lightning URI scheme so the engine sees the bare payload
  //     (`bitcoin:` URIs are parsed upstream in use-withdraw-destination).
  //  2. Split LNURL-pay from a plain lightning-address — the engine collapses
  //     both into LN_ADDRESS, but the extension routes them differently.
  const payload = trimmed.replace(/^(?:web\+)?lightning:/i, "");
  if (payload.toLowerCase().startsWith("lnurl1")) return "lnurl-pay";
  // Signet BOLT11 uses the `lnsb` HRP on some nodes (incl. RLN signet). The
  // engine's `classifyDestination` only knows the `lntbs` signet form and its
  // canonical mainnet/testnet/regtest prefixes, so it would mis-classify a bare
  // `lnsb…` invoice as UNKNOWN. Recognize it here (the engine's own bolt11 lib
  // lists `lnsb` as a valid bare prefix) so signet withdrawals route correctly.
  if (/^lnsb[0-9]/i.test(payload)) return "lightning";

  switch (classifyDestination(payload).kind) {
    case "BOLT11":
    case "BOLT12":
      return "lightning";
    case "LN_ADDRESS":
      return "lightning-address";
    case "RGB_INVOICE":
      return "rgb";
    case "SPARK":
      // The engine validates the checksum and identity payload; retain the local guard.
      return isValidSparkAddress(payload) ? "spark" : "invalid";
    case "ARKADE":
      return "arkade";
    case "BTC_ONCHAIN":
    case "BIP21":
      return "bitcoin";
    // Liquid is a first-class account now — a Liquid address routes to it.
    case "LIQUID":
      return "liquid";
    case "UNKNOWN":
    default:
      return "invalid";
  }
}

/** Executable destination types — kaleido-ui's WithdrawAddressType plus our local "liquid". */
export type ExecutableWithdrawAddressType = WithdrawAddressType | "liquid";

export function isExecutableWithdrawAddressType(
  addressType: WithdrawDetectedAddressType,
): addressType is ExecutableWithdrawAddressType {
  return (
    addressType === "lightning" ||
    addressType === "lightning-address" ||
    addressType === "lnurl-pay" ||
    addressType === "bitcoin" ||
    addressType === "spark" ||
    addressType === "arkade" ||
    addressType === "rgb" ||
    addressType === "liquid"
  );
}

export function getWithdrawNetworkLabel(args: {
  addressType: WithdrawDetectedAddressType;
  selectedAssetId: string;
}): string {
  const { addressType, selectedAssetId } = args;

  switch (addressType) {
    case "lightning":
    case "lightning-address":
    case "lnurl-pay":
      return selectedAssetId === BTC_ASSET_ID ? "Lightning" : "RGB Lightning";
    case "bitcoin":
      return "On-chain";
    case "spark":
      return "Spark";
    case "arkade":
      return "Arkade";
    case "rgb":
      return "RGB On-chain";
    case "liquid":
      return "Liquid";
    case "crosschain":
      return "Cross-chain";
    default:
      return "";
  }
}

export function normalizeWithdrawDecodedLnInvoice(
  decoded: Record<string, unknown>,
  options: { rawInvoice?: string } = {},
): WithdrawDecodedLnInvoice {
  let amountMsat = Number(decoded.amountMsat ?? decoded.amount_msat ?? 0) || undefined;
  let amount = Number(decoded.amount ?? 0) || (amountMsat ? amountMsat / 1000 : undefined);
  let paymentHash = String(decoded.paymentHash ?? decoded.payment_hash ?? "");
  let description = decoded.description ? String(decoded.description) : undefined;
  let expiresAt = Number(decoded.expiresAt ?? decoded.expires_at ?? 0);
  const destination = String(decoded.destination ?? decoded.payee_pubkey ?? "");

  // Spark and Arkade may supply only a subset of the invoice fields.
  if (options.rawInvoice && (!amountMsat || !paymentHash || !expiresAt || !description)) {
    const local = decodeBolt11Locally(options.rawInvoice);
    if (local.amountExceedsSafeRange) {
      throw new Error("Lightning invoice amount exceeds the supported millisatoshi range");
    }
    amountMsat ||= local.amountMsat;
    amount ??= amountMsat ? amountMsat / 1000 : local.amount;
    paymentHash ||= local.paymentHash ?? "";
    description ||= local.description;
    expiresAt ||= local.expiresAt ?? 0;
  }

  return {
    paymentHash,
    amount,
    amountMsat,
    description,
    expiresAt,
    destination,
    asset_id: decoded.asset_id ? String(decoded.asset_id) : undefined,
    asset_amount: decoded.asset_amount ? Number(decoded.asset_amount) : undefined,
  };
}

export function normalizeWithdrawDecodedRgbInvoice(
  decoded: Record<string, unknown>,
): WithdrawDecodedRgbInvoice {
  return {
    recipient_id: decoded.recipient_id
      ? String(decoded.recipient_id)
      : decoded.recipientId
        ? String(decoded.recipientId)
        : undefined,
    asset_id: decoded.asset_id
      ? String(decoded.asset_id)
      : decoded.assetId
        ? String(decoded.assetId)
        : undefined,
    assignment: normalizeRgbAssignment(decoded.assignment as RgbAssignment),
    transport_endpoints:
      (decoded.transport_endpoints as string[] | undefined) ??
      (decoded.transportEndpoints as string[] | undefined),
    recipient_type: decoded.recipient_type
      ? String(decoded.recipient_type)
      : decoded.recipientType
        ? String(decoded.recipientType)
        : undefined,
    expiration_timestamp:
      typeof decoded.expiration_timestamp === "number"
        ? decoded.expiration_timestamp
        : typeof decoded.expirationTimestamp === "number"
          ? decoded.expirationTimestamp
          : undefined,
  };
}

export function resolveWithdrawLightningInvoiceState(args: {
  invoice: WithdrawDecodedLnInvoice;
  assets: WithdrawAssetOption[];
}): {
  selectedAssetId: string;
  amount: string;
  balanceRequest: WithdrawBalanceRequest;
} {
  const { invoice, assets } = args;

  if (invoice.asset_id && invoice.asset_amount) {
    const precision = assets.find((asset) => asset.asset_id === invoice.asset_id)?.precision ?? 0;
    return {
      selectedAssetId: invoice.asset_id,
      amount: formatRawAmount(invoice.asset_amount, precision),
      balanceRequest: {
        assetId: invoice.asset_id,
        mode: "offchain_outbound",
      },
    };
  }

  return {
    selectedAssetId: BTC_ASSET_ID,
    amount: invoice.amount && invoice.amount > 0 ? String(invoice.amount) : "",
    balanceRequest: {
      assetId: BTC_ASSET_ID,
      mode: "spendable",
    },
  };
}

export function resolveWithdrawRgbInvoiceState(args: {
  invoice: WithdrawDecodedRgbInvoice;
  assets: WithdrawAssetOption[];
  witnessAmountSat: number;
  selectedAssetId?: string;
}): {
  selectedAssetId?: string;
  amount: string;
  balanceRequest?: WithdrawBalanceRequest;
  validationMessage?: string;
  nextWitnessAmountSat?: number;
} {
  const { invoice, assets, witnessAmountSat } = args;
  const nextWitnessAmountSat =
    invoice.recipient_type === "Witness" && witnessAmountSat < 512 ? 1200 : undefined;

  if (invoice.asset_id) {
    const assetExists = assets.some((asset) => asset.asset_id === invoice.asset_id);
    if (!assetExists && invoice.asset_id !== BTC_ASSET_ID) {
      return {
        selectedAssetId: invoice.asset_id,
        amount: "",
        validationMessage: `Error: You don't have the requested asset: ${invoice.asset_id.substring(0, 8)}...`,
        nextWitnessAmountSat,
      };
    }

    const precision = assets.find((asset) => asset.asset_id === invoice.asset_id)?.precision ?? 0;
    return {
      selectedAssetId: invoice.asset_id,
      amount:
        invoice.assignment?.value && invoice.assignment.value > 0
          ? formatRawAmount(invoice.assignment.value, precision)
          : "",
      balanceRequest: {
        assetId: invoice.asset_id,
        mode: "spendable",
      },
      nextWitnessAmountSat,
    };
  }

  const rgbAssets = assets.filter(
    (asset) =>
      asset.asset_id !== BTC_ASSET_ID &&
      (asset.accountId === "RGB" ||
        asset.accountId === "RGB_L1" ||
        asset.protocol === "RGB_LN" ||
        asset.protocol === "RGB_L1" ||
        (!asset.accountId && !asset.protocol)),
  );
  const firstRgb =
    rgbAssets.find((asset) => asset.asset_id === args.selectedAssetId) ??
    rgbAssets.find(
      (asset) =>
        (asset.balance?.spendable ??
          asset.balance?.available ??
          asset.balance?.settled ??
          asset.balance?.total ??
          0) > 0,
    ) ??
    rgbAssets[0];
  if (!firstRgb) {
    return {
      amount: "",
      validationMessage: "Warning: No RGB assets available to send.",
      nextWitnessAmountSat,
    };
  }

  return {
    selectedAssetId: firstRgb.asset_id,
    amount:
      invoice.assignment?.value && invoice.assignment.value > 0
        ? formatRawAmount(invoice.assignment.value, firstRgb.precision ?? 0)
        : "",
    balanceRequest: {
      assetId: firstRgb.asset_id,
      mode: "spendable",
    },
    nextWitnessAmountSat,
  };
}

/** An RGB send expires this long before the invoice it pays (rgb-lib's margin). */
export const RGB_INVOICE_EXPIRY_MARGIN_SECS = 600;

export type RgbInvoiceExpiryIssue = "expired" | "expires-too-soon";

/** Whether an RGB invoice (expiry in unix seconds) can no longer be paid. */
export function rgbInvoiceExpiryIssue(
  expirationTimestamp: number | null | undefined,
  nowMs: number = Date.now(),
): RgbInvoiceExpiryIssue | null {
  if (typeof expirationTimestamp !== "number" || !Number.isFinite(expirationTimestamp)) {
    return null;
  }
  const nowSecs = Math.floor(nowMs / 1000);
  if (expirationTimestamp <= nowSecs) return "expired";
  if (expirationTimestamp - RGB_INVOICE_EXPIRY_MARGIN_SECS <= nowSecs) return "expires-too-soon";
  return null;
}

export function rgbInvoiceExpiryMessage(
  issue: RgbInvoiceExpiryIssue,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  return issue === "expired" ? t("errors.rgbInvoiceExpired") : t("errors.rgbInvoiceExpiresTooSoon");
}

export function validateWithdrawReview(args: {
  validationError?: string | null;
  addressType: ExecutableWithdrawAddressType;
  enteredAssetAmountRaw: number;
  enteredBtcAmountSats?: number;
  selectedAssetId?: string;
  assetBalance: number;
  route?: Pick<ResolvedSendRoute, "account"> | null;
  decodedLnInvoice?: Pick<
    WithdrawDecodedLnInvoice,
    "asset_id" | "asset_amount" | "amountMsat"
  > | null;
  maxRgbLightningCapacityMsat: number;
  maxAssetCapacities?: Record<string, number>;
  /**
   * Liquid only: the spendable L-BTC that pays the send's network fee
   * (undefined while it has not loaded), and what that fee is estimated at.
   * An L-BTC send must cover amount plus fee; an asset send must still cover
   * the fee, and is refused until the L-BTC balance is known.
   */
  liquidFee?: { spendableLbtcSat: number | undefined; feeSat: number } | null;
  /** Liquid L-BTC only: a drain pays the fee out of the amount, not on top. */
  liquidSendMax?: boolean;
  /** RGB only: the invoice expiry (unix seconds), checked against the clock at review. */
  rgbInvoiceExpiresAt?: number | null;
  /** Arkade BTC only: the operator's dust and an exit's output fee, when known. */
  arkade?: { dustSat: number | null | undefined; offboardFeeSat: number | null | undefined };
  formatAvailableBalance: (rawAmount: number) => string;
  t: (key: string, options?: Record<string, unknown>) => string;
}): TransferValidationIssue | null {
  const {
    validationError,
    addressType,
    enteredAssetAmountRaw,
    enteredBtcAmountSats,
    selectedAssetId,
    assetBalance,
    route,
    decodedLnInvoice,
    maxRgbLightningCapacityMsat,
    maxAssetCapacities,
    liquidFee,
    liquidSendMax,
    rgbInvoiceExpiresAt,
    arkade,
    formatAvailableBalance,
    t,
  } = args;

  if (!Number.isSafeInteger(enteredAssetAmountRaw)) {
    return { title: "Cannot proceed", description: "Amount too high" };
  }

  if (addressType === "rgb") {
    const expiry = rgbInvoiceExpiryIssue(rgbInvoiceExpiresAt);
    if (expiry) {
      return { title: "Cannot proceed", description: rgbInvoiceExpiryMessage(expiry, t) };
    }
  }

  if (validationError?.startsWith("Error:")) {
    return {
      title: "Cannot proceed",
      description: validationError,
    };
  }

  if (
    (addressType === "bitcoin" ||
      addressType === "rgb" ||
      addressType === "spark" ||
      addressType === "liquid") &&
    enteredAssetAmountRaw > assetBalance
  ) {
    return {
      title: "Insufficient funds",
      description: t("errors.insufficientBalanceOf", {
        balance: formatAvailableBalance(assetBalance),
      }),
    };
  }

  if (addressType === "liquid" && liquidFee) {
    const lbtcSend = selectedAssetId === BTC_ASSET_ID;
    // For an L-BTC send the selected asset's balance is the L-BTC balance
    // itself. For an asset send the fee is paid from a balance this screen may
    // not have loaded yet; until it has, the send is refused, not waved through.
    const spendableLbtcSat = lbtcSend
      ? (liquidFee.spendableLbtcSat ?? assetBalance)
      : liquidFee.spendableLbtcSat;
    if (spendableLbtcSat === undefined) {
      return {
        title: "L-BTC balance not loaded",
        description:
          "The network fee of a Liquid asset send is paid in L-BTC, and your L-BTC balance has not loaded yet. Wait a moment and review again.",
      };
    }
    // A drain pays the fee out of the amount, so it only needs the amount
    // itself; the plain balance check above already covers that.
    const feeOnTop = lbtcSend && liquidSendMax ? 0 : liquidFee.feeSat;
    const needsLbtcSat = (lbtcSend ? enteredAssetAmountRaw : 0) + feeOnTop;
    if (needsLbtcSat > spendableLbtcSat) {
      return {
        title: "Insufficient funds",
        description: lbtcSend
          ? `Amount plus the estimated network fee (${liquidFee.feeSat.toLocaleString()} sats) exceeds your spendable L-BTC of ${spendableLbtcSat.toLocaleString()} sats.`
          : `The network fee of a Liquid asset send is paid in L-BTC. This send needs about ${liquidFee.feeSat.toLocaleString()} sats of L-BTC; you have ${spendableLbtcSat.toLocaleString()}.`,
      };
    }
  }

  if (addressType === "arkade") {
    // For BTC sends to an Arkade address, use enteredBtcAmountSats; enteredAssetAmountRaw
    // tracks token amounts and is 0 for BTC sends, which would bypass the check.
    const enteredAmount =
      selectedAssetId === BTC_ASSET_ID
        ? (enteredBtcAmountSats ?? enteredAssetAmountRaw)
        : enteredAssetAmountRaw;
    if (enteredAmount > assetBalance) {
      return {
        title: "Insufficient funds",
        description: t("errors.insufficientBalanceOf", {
          balance: formatAvailableBalance(assetBalance),
        }),
      };
    }
  }

  const arkadeIssue = getArkadeAmountIssue({
    kind: arkadeSendKind({
      addressType,
      routeAccount: route?.account,
      assetId: selectedAssetId ?? "",
    }),
    amountSat: enteredBtcAmountSats ?? enteredAssetAmountRaw,
    dustSat: arkadeDustSat(arkade?.dustSat),
    offboardFeeSat: arkade?.offboardFeeSat,
  });
  if (arkadeIssue) {
    return {
      title: t("walletUx.amountTooSmall"),
      description: arkadeAmountIssueMessage(arkadeIssue, t),
    };
  }

  if (
    (addressType === "lightning" ||
      addressType === "lightning-address" ||
      addressType === "lnurl-pay") &&
    !decodedLnInvoice?.asset_id
  ) {
    const capacityError = getLightningCapacityError({
      route,
      invoiceAmountMsat: decodedLnInvoice?.amountMsat,
      maxRgbLightningCapacityMsat,
    });

    if (capacityError) {
      return {
        title: "Insufficient capacity",
        description: capacityError,
      };
    }
  }

  if (
    addressType === "lightning" &&
    decodedLnInvoice?.asset_id &&
    decodedLnInvoice.asset_amount &&
    route?.account === "RGB"
  ) {
    const maxAssetAmount = maxAssetCapacities?.[decodedLnInvoice.asset_id] ?? 0;
    if (decodedLnInvoice.asset_amount > maxAssetAmount) {
      return {
        title: "Insufficient capacity",
        description: t("errors.invoiceExceedsCapacity", {
          amount: decodedLnInvoice.asset_amount,
          assetId: decodedLnInvoice.asset_id.substring(0, 8),
          max: maxAssetAmount,
        }),
      };
    }
  }

  return null;
}

export function buildWithdrawExecutionPlan(args: {
  addressType: ExecutableWithdrawAddressType;
  destination: string;
  selectedAssetId: string;
  enteredBtcAmountSats: number;
  enteredAssetAmountRaw: number;
  feeRate: number;
  route?: ResolvedSendRoute | null;
  decodedLnInvoice?: WithdrawDecodedLnInvoice | null;
  decodedRgbInvoice?: WithdrawDecodedRgbInvoice | null;
  witnessAmountSat: number;
  donation: boolean;
  lightningNwc?: { requestId: string };
  /**
   * An Intents quote for this invoice, when the route is Arkade and the
   * corridor can serve it. Absent means there is no Arkade route — see
   * {@link buildWithdrawExecutionPlan}'s Lightning branch.
   */
  arkadeIntentsQuote?: ArkadeIntentsSendQuote | null;
  /** The lockup the review showed, when the route is a maker submarine swap. */
  makerSubmarine?: { maxLockupSat: number } | null;
  /** Liquid L-BTC only: the user chose Max, so the send drains the account. */
  liquidSendMax?: boolean;
}): WithdrawExecutionPlan {
  const {
    addressType,
    destination,
    selectedAssetId,
    enteredBtcAmountSats,
    enteredAssetAmountRaw,
    feeRate,
    route,
    decodedLnInvoice,
    decodedRgbInvoice,
    witnessAmountSat,
    donation,
    lightningNwc,
    arkadeIntentsQuote,
    makerSubmarine,
    liquidSendMax,
  } = args;

  // Every rail signs an integer count of its smallest unit. An amount that is
  // not one would be rounded somewhere below the review, so it stops here.
  if (!Number.isSafeInteger(enteredBtcAmountSats) || !Number.isSafeInteger(enteredAssetAmountRaw)) {
    throw new Error("Amount must be a whole number of the asset's smallest unit");
  }

  if (
    addressType === "lightning" ||
    addressType === "lightning-address" ||
    addressType === "lnurl-pay"
  ) {
    if (lightningNwc) {
      if (selectedAssetId !== BTC_ASSET_ID || decodedLnInvoice?.asset_id) {
        throw new Error("Lightning can only pay Bitcoin Lightning invoices");
      }
      const amountless = !decodedLnInvoice?.amountMsat || decodedLnInvoice.amountMsat === 0;
      if (amountless && enteredBtcAmountSats <= 0) {
        throw new Error("Amount is required for zero-amount Lightning invoices");
      }
      return {
        kind: "lightning-nwc",
        bolt11: destination.trim(),
        ...(amountless ? { amountSats: enteredBtcAmountSats } : {}),
        requestId: lightningNwc.requestId,
        paymentHash: decodedLnInvoice?.paymentHash,
      };
    }

    if (route?.method === "maker_submarine") {
      if (addressType !== "lightning" || selectedAssetId !== BTC_ASSET_ID) {
        throw new Error("A swap can only pay a Bitcoin Lightning invoice");
      }
      if (!decodedLnInvoice?.amountMsat || decodedLnInvoice.amountMsat <= 0) {
        throw new Error("A swap can only pay an invoice that carries an amount");
      }
      if (!makerSubmarine || makerSubmarine.maxLockupSat <= 0) {
        throw new Error("The swap is not priced yet. Go back and review it again.");
      }
      return {
        kind: "maker-submarine",
        invoice: destination.trim().replace(/^lightning:/i, ""),
        maxLockupSat: makerSubmarine.maxLockupSat,
      };
    }

    const paymentRequest: { invoice: string; amount?: number } = {
      invoice: destination.trim(),
    };

    if (
      decodedLnInvoice &&
      (!decodedLnInvoice.amountMsat || decodedLnInvoice.amountMsat === 0) &&
      !decodedLnInvoice.asset_amount
    ) {
      if (enteredBtcAmountSats <= 0) {
        throw new Error("Amount is required for zero-amount Lightning invoices");
      }
      paymentRequest.amount = enteredBtcAmountSats;
    }

    const protocol = decodedLnInvoice?.asset_id
      ? "RGB_LN"
      : route?.protocol
        ? toEngineProtocol(route.protocol)
        : undefined;
    if (!protocol) {
      throw new Error("No compatible account is available for this Lightning payment");
    }

    // Arkade -> Lightning goes over Intents, and only over Intents. An Intents
    // solver is selectable per network (ours, Ark Labs', or none), so any
    // fallback would silently route around a provider choice the operator
    // made — and keep alive a path nobody prices, monitors, or has proven can
    // complete a ScriptV2 claim. No quote therefore means no route: with no
    // provider configured the corridor genuinely cannot serve this payment.
    if (protocol === "ARKADE") {
      if (!arkadeIntentsQuote) {
        throw new Error(
          "No Intents solver is available for this payment. Choose a solver in " +
            "Arkade settings, or pay from another account.",
        );
      }
      return {
        kind: "arkade-intents-lightning",
        rfqId: arkadeIntentsQuote.rfqId,
        fundAmountSats: arkadeIntentsQuote.fundAmountSats,
        invoiceAmountSats: arkadeIntentsQuote.invoiceAmountSats,
        feeSats: arkadeIntentsQuote.feeSats,
      };
    }

    return {
      kind: "lightning",
      protocol,
      paymentRequest,
      paymentHash: decodedLnInvoice?.paymentHash,
    };
  }

  if (addressType === "spark") {
    if (selectedAssetId !== BTC_ASSET_ID) {
      // Spark token (BTKN) transfer
      if (enteredAssetAmountRaw <= 0) {
        throw new Error("Amount is required for Spark token transfers");
      }

      return {
        kind: "spark-token-transfer",
        protocol: "SPARK",
        address: destination.trim(),
        tokenIdentifier: selectedAssetId,
        tokenAmount: enteredAssetAmountRaw,
      };
    }

    if (enteredBtcAmountSats <= 0) {
      throw new Error("Amount is required for Spark transfers");
    }

    return {
      kind: "spark-transfer",
      protocol: "SPARK",
      address: destination.trim(),
      amountSats: enteredBtcAmountSats,
    };
  }

  if (addressType === "bitcoin") {
    if (selectedAssetId !== BTC_ASSET_ID) {
      throw new Error("Bitcoin address payments require BTC");
    }
    if (enteredBtcAmountSats <= 0) {
      throw new Error("Amount is required for Bitcoin payments");
    }

    if (route?.protocol === "ARKADE") {
      return {
        kind: "arkade-offboard",
        address: destination.trim(),
        amountSats: enteredBtcAmountSats,
      };
    }

    return {
      kind: "btc-onchain",
      protocol: route?.protocol ? toEngineProtocol(route.protocol) : undefined,
      address: destination.trim(),
      amountSats: enteredBtcAmountSats,
      feeRate,
    };
  }

  if (addressType === "arkade") {
    if (selectedAssetId === BTC_ASSET_ID) {
      if (enteredBtcAmountSats <= 0) {
        throw new Error("Amount is required for Arkade payments");
      }

      return {
        kind: "arkade-transfer",
        protocol: "ARKADE",
        paymentRequest: {
          invoice: destination.trim(),
          amount: enteredBtcAmountSats,
        },
      };
    }

    return {
      kind: "asset-transfer",
      request: {
        assetId: selectedAssetId,
        amount: enteredAssetAmountRaw,
        recipientId: destination.trim(),
        assignment: { type: "Fungible", value: enteredAssetAmountRaw },
        transportEndpoints: [],
        feeRate,
        donation,
        protocol: "ARKADE",
      },
    };
  }

  if (addressType === "liquid") {
    // Two cases: (1) L-BTC — the unified "BTC" asset sent to a Liquid address
    // (send via lwk transfer / policy asset, amount in sats); (2) a Liquid asset
    // like USDt (send via lwk sendAsset with the asset id, amount in its units).
    const isLbtc = selectedAssetId === BTC_ASSET_ID;
    const amount = isLbtc ? enteredBtcAmountSats : enteredAssetAmountRaw;
    if (amount <= 0) {
      throw new Error("Amount is required for Liquid transfers");
    }
    return {
      kind: "liquid-transfer",
      assetId: selectedAssetId,
      address: destination.trim(),
      amount,
      ...(isLbtc && liquidSendMax ? { sendMax: true } : {}),
      // No fee rate: lwk's TxBuilder expects sat/kvB (its default 100 = the
      // 0.1 sat/vB Liquid minimum), NOT the Bitcoin-style sat/vB presets this
      // screen works with — passing those would be read 1000× too low and fail
      // min-relay. Liquid has no fee market (federated 1-min blocks), so the
      // lwk default is always right; no user fee input needed.
      feeRate: undefined,
    };
  }

  if (!decodedRgbInvoice) {
    throw new Error("RGB invoice is missing required data");
  }

  if (!decodedRgbInvoice.recipient_id) {
    throw new Error("RGB invoice missing recipient ID");
  }

  const sendAmount =
    decodedRgbInvoice.assignment?.type === "Fungible" && decodedRgbInvoice.assignment.value > 0
      ? decodedRgbInvoice.assignment.value
      : enteredAssetAmountRaw;
  if (!(sendAmount > 0)) {
    throw new Error("Amount is required for an RGB invoice that does not state one");
  }
  const protocol = route?.protocol === "RGB_L1" ? "RGB_L1" : "RGB_LN";
  log.info("[Withdraw] RGB invoice send plan", {
    selectedAssetId,
    invoiceAssetId: decodedRgbInvoice.asset_id,
    sendAssetId: decodedRgbInvoice.asset_id ?? selectedAssetId,
    enteredAssetAmountRaw,
    sendAmount,
    routeAccount: route?.account,
    routeProtocol: route?.protocol,
    protocol,
    feeRate,
    assignment: decodedRgbInvoice.assignment,
    recipientType: decodedRgbInvoice.recipient_type,
    transportEndpointCount: decodedRgbInvoice.transport_endpoints?.length ?? 0,
    minConfirmations: protocol === "RGB_L1" ? 0 : undefined,
  });

  return {
    kind: "rgb",
    request: {
      assetId: decodedRgbInvoice.asset_id ?? selectedAssetId,
      amount: sendAmount,
      recipientId: decodedRgbInvoice.recipient_id,
      invoice: destination.trim(),
      // Rebuilt from the resolved figure, never forwarded: an unconstrained
      // invoice's own assignment carries no amount to send.
      assignment: { type: "Fungible", value: sendAmount },
      transportEndpoints: decodedRgbInvoice.transport_endpoints ?? [],
      feeRate,
      witnessData:
        decodedRgbInvoice.recipient_type === "Witness"
          ? { amount_sat: witnessAmountSat }
          : undefined,
      donation,
      protocol,
      // RGB-L1 is node-less and on-chain only. rgb-lib's `send` defaults to
      // min_confirmations=1, which excludes any colored UTXO with 0 confs —
      // including the wallet's own freshly-created change/witness UTXO from a
      // prior operation. That UTXO is already counted in the `spendable`
      // balance the UI offers, so the send must accept it too; otherwise the
      // user sees funds but the send fails "Insufficient total assignments".
      // The node-backed RGB_LN path keeps its own min_confirmations=1 default.
      minConfirmations: protocol === "RGB_L1" ? 0 : undefined,
    },
  };
}

export async function executeWithdrawPlan(
  plan: WithdrawExecutionPlan,
): Promise<WithdrawExecutionResult> {
  switch (plan.kind) {
    case "lightning-nwc": {
      const result = await backgroundApi.lightningNwcPayInvoice({
        bolt11: plan.bolt11,
        ...(plan.amountSats === undefined ? {} : { amountSats: plan.amountSats }),
        requestId: plan.requestId,
      });
      const paymentHash = result.paymentHash || plan.paymentHash;
      if (result.status !== "succeeded") {
        const ambiguous =
          result.status === "pending" ||
          result.status === "unknown" ||
          result.status === "not-found";
        throw new LightningNwcPaymentOutcomeError(
          ambiguous
            ? "Lightning payment outcome is unknown. Check Activity before taking any further action."
            : `Lightning payment failed with status: ${result.status}`,
          { ambiguous, paymentHash },
        );
      }

      // Keep only the background protocol's public payment view in popup state.
      // This is defense in depth against a compromised/mis-typed provider mock
      // growing fields such as a preimage or raw response body.
      const txResult = {
        paymentHash: result.paymentHash,
        ...(result.amountMsat === undefined ? {} : { amountMsat: result.amountMsat }),
        ...(result.amountSats === undefined ? {} : { amountSats: result.amountSats }),
        ...(result.feeMsat === undefined ? {} : { feeMsat: result.feeMsat }),
        ...(result.feeSats === undefined ? {} : { feeSats: result.feeSats }),
        status: result.status,
        ...(result.createdAtUnixSeconds === undefined
          ? {}
          : { createdAtUnixSeconds: result.createdAtUnixSeconds }),
        ...(result.settledAtUnixSeconds === undefined
          ? {}
          : { settledAtUnixSeconds: result.settledAtUnixSeconds }),
      };
      return {
        status: "confirmed",
        txResult,
        paymentProtocol: undefined,
        successTitle: "Payment successful",
        successDescription: "Lightning payment completed!",
        refetchDelayMs: 1_000,
      };
    }
    case "lightning": {
      const result = await backgroundApi.sendPayment(plan.paymentRequest, plan.protocol);
      const pollHash = result?.paymentHash ?? plan.paymentHash;
      const isSparkSendRequest =
        typeof result?.paymentHash === "string" &&
        result.paymentHash.startsWith("SparkLightningSendRequest:");
      const invoicePaymentHash =
        plan.paymentHash ||
        (() => {
          try {
            return bolt11PaymentHash(plan.paymentRequest.invoice);
          } catch {
            return undefined;
          }
        })();
      const txResult =
        result && isSparkSendRequest && invoicePaymentHash
          ? { ...result, paymentHash: invoicePaymentHash }
          : result;

      if (pollHash && result?.status === "pending") {
        return {
          status: "pending",
          txResult,
          paymentProtocol: plan.protocol,
          paymentHash: pollHash,
        };
      }

      if (pollHash && result?.status && result.status !== "confirmed") {
        throw new Error(`Payment failed with status: ${result.status}`);
      }

      return {
        status: "confirmed",
        txResult,
        paymentProtocol: plan.protocol,
        successTitle: pollHash ? "Payment successful" : "Payment sent",
        successDescription: pollHash
          ? "Lightning payment completed!"
          : "Lightning payment initiated",
        refetchDelayMs: 1000,
      };
    }
    case "maker-submarine": {
      // Read the pin first: an invoice that cannot be pinned must not even
      // create a swap on the maker.
      const paymentHash = bolt11PaymentHash(plan.invoice);
      const quote = await backgroundApi.quoteMakerV2Submarine({
        from: "BTC",
        to: "BTC",
        invoice: plan.invoice,
      });
      if (quote.expectedAmount > plan.maxLockupSat) {
        throw new Error(
          `The maker now asks for ${quote.expectedAmount.toLocaleString()} sats, more than the ${plan.maxLockupSat.toLocaleString()} sats you approved. Review the payment again.`,
        );
      }
      // Fund by id, pinned to the invoice the review showed: the background
      // refuses a swap that pays any other.
      const funded = await backgroundApi.fundMakerV2Submarine(quote.id, paymentHash);
      // `confirmed` because this flow is done: the maker pays
      // once the lockup confirms, and the swap watcher settles or refunds it.
      return {
        status: "confirmed",
        txResult: funded,
        paymentProtocol: "RGB_L1",
        successTitle: "Payment sent through a swap",
        successDescription: `${funded.amount.toLocaleString()} sats sent; the maker pays the invoice once it confirms`,
        refetchDelayMs: 1000,
      };
    }
    case "arkade-intents-lightning": {
      // Funding accepts the quote and is irreversible, so it takes the id and
      // nothing else: the background funds the lockup it derived. A success
      // here means the lockup is funded, not that the invoice is paid — the
      // solver pays it and the alarm's reconcile pass resolves the record.
      const funded = await backgroundApi.fundArkadeIntentsSend(plan.rfqId);
      return {
        status: "swap-funded",
        txResult: funded,
        paymentProtocol: "ARKADE",
        swapId: plan.rfqId,
        refetchDelayMs: 1000,
      };
    }
    case "spark-transfer": {
      const result = await backgroundApi.sendPayment(
        { invoice: plan.address, amount: plan.amountSats },
        plan.protocol,
      );

      return {
        status: "confirmed",
        txResult: result,
        paymentProtocol: plan.protocol,
        successTitle: "Spark transfer sent",
        successDescription: "Transfer completed on Spark network",
        refetchDelayMs: 1000,
      };
    }
    case "spark-token-transfer": {
      const result = await backgroundApi.sendRgbAsset({
        assetId: plan.tokenIdentifier,
        amount: plan.tokenAmount,
        recipientId: plan.address,
        assignment: { type: "Fungible", value: plan.tokenAmount },
        transportEndpoints: [],
        feeRate: 0,
        protocol: "SPARK",
      });

      return {
        status: "confirmed",
        txResult: result,
        paymentProtocol: plan.protocol,
        successTitle: "Spark token transfer sent",
        successDescription: "Token transfer completed on Spark network",
        refetchDelayMs: 1000,
      };
    }
    case "btc-onchain": {
      const result = await backgroundApi.sendOnchainBtc(
        plan.address,
        plan.amountSats,
        plan.feeRate,
        plan.protocol,
      );

      return {
        status: "confirmed",
        txResult: result,
        paymentProtocol: plan.protocol,
        successTitle: "BTC sent",
        successDescription: "On-chain transaction broadcast successfully",
        refetchDelayMs: 1500,
      };
    }
    case "arkade-offboard": {
      const result = await backgroundApi.arkOffboard(plan.address, plan.amountSats);
      // arkOffboard returns once the operator accepts the exit; Activity shows
      // it pending until its commitment transaction confirms.
      return {
        status: "confirmed",
        txResult: result,
        paymentProtocol: "ARKADE",
        successTitle: "Withdrawal to Bitcoin submitted",
        successDescription:
          "Arkade settles it on-chain in its next batch. Activity shows it pending until it confirms.",
        refetchDelayMs: 1500,
      };
    }
    case "arkade-transfer": {
      const result = await backgroundApi.sendPayment(plan.paymentRequest, plan.protocol);
      // An Ark-to-Ark send is valid for the recipient once sendPayment resolves;
      // round settlement shows in Activity. The adapter reports "pending" when
      // it cannot recognise the destination as an Ark address (e.g. a BIP21
      // URI), which would leave the Send screen polling for nothing.
      return {
        status: "confirmed",
        txResult: result,
        paymentProtocol: plan.protocol,
        successTitle: "Arkade payment sent",
        successDescription: "Arkade transfer completed successfully",
        refetchDelayMs: 1000,
      };
    }
    case "asset-transfer": {
      const result = await backgroundApi.sendRgbAsset(plan.request);

      return {
        status: "confirmed",
        txResult: result,
        paymentProtocol: plan.request.protocol,
        successTitle: plan.request.protocol === "ARKADE" ? "Arkade asset sent" : "Asset sent",
        successDescription: "Transaction broadcast successfully",
        refetchDelayMs: 1500,
      };
    }
    case "liquid-transfer": {
      // L-BTC (the unified "BTC" asset) sends via SEND_BTC → lwk transfer (policy
      // asset). A Liquid asset (USDt, …) sends via SEND_ASSET → lwk sendAsset with
      // the asset id. Both dispatch to the LIQUID adapter; sendAsset maps
      // recipientId → address for the engine adapter.
      const result =
        plan.assetId === BTC_ASSET_ID
          ? await backgroundApi.sendOnchainBtc(plan.address, plan.amount, plan.feeRate, "LIQUID", {
              sendMax: plan.sendMax,
            })
          : await backgroundApi.sendRgbAsset({
              assetId: plan.assetId,
              amount: plan.amount,
              recipientId: plan.address,
              transportEndpoints: [],
              feeRate: plan.feeRate,
              protocol: "LIQUID",
            });

      // A drain reports what reached the recipient, net of the fee it paid.
      const received = plan.sendMax ? Number((result as { amount?: unknown }).amount) : NaN;
      return {
        status: "confirmed",
        txResult: result,
        paymentProtocol: "LIQUID",
        successTitle: "Liquid transfer sent",
        successDescription: Number.isFinite(received)
          ? `Transaction broadcast on the Liquid Network: ${received.toLocaleString()} sats reached the recipient after the network fee`
          : "Transaction broadcast on the Liquid Network",
        refetchDelayMs: 1500,
      };
    }
    case "rgb": {
      log.info("[Withdraw] executing RGB asset send", {
        assetId: plan.request.assetId,
        amount: plan.request.amount,
        assignment: plan.request.assignment,
        protocol: plan.request.protocol,
        feeRate: plan.request.feeRate,
        minConfirmations: plan.request.minConfirmations,
        transportEndpointCount: plan.request.transportEndpoints.length,
        hasWitnessData: Boolean(plan.request.witnessData),
      });
      const result = await backgroundApi.sendRgbAsset(plan.request);

      return {
        status: "confirmed",
        txResult: result,
        paymentProtocol: plan.request.protocol,
        // Without donation rgb-lib holds the transaction until the recipient
        // accepts; a later refresh broadcasts it.
        ...(plan.request.donation
          ? {
              successTitle: "RGB asset sent",
              successDescription: "Transaction broadcast successfully",
            }
          : {
              successTitle: "RGB transfer created",
              successDescription:
                "Waiting for the recipient to accept it. The wallet broadcasts it once they do.",
            }),
        refetchDelayMs: 1500,
      };
    }
  }
}

/**
 * The payment hash of a BOLT11 invoice. Throws when it does not decode: the
 * hash pins what gets funded, so a send without it is refused, not unpinned.
 */
function bolt11PaymentHash(invoice: string): string {
  let hash: string | undefined;
  try {
    hash = (decodeBolt11Invoice(invoice) as { paymentHash?: string }).paymentHash?.toLowerCase();
  } catch {
    hash = undefined;
  }
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error("The invoice's payment hash could not be read, so the swap cannot be funded");
  }
  return hash;
}
