import { RgbSpendability } from "./rgb/RgbSpendability";
import { useArkadeIntentsRoute, useArkadeLnurlInvoice } from "@/hooks/use-arkade-intents-route";
import { useArkadeIntentsSolver } from "@/hooks/use-arkade-intents-solver";
import { useArkadeIntentsSendTerms } from "@/hooks/use-arkade-intents-send-terms";
import { arkadeLightningRouteNote } from "@/lib/intents/arkade-send-route";
import { corridorRangeMessage, indicativeCorridorQuote } from "@/lib/intents/indicative-quote";
import { IntentsQuoteCard } from "@/components/intents/IntentsQuoteCard";
import {
  arkadeIntentsReviewAmounts,
  arkadeIntentsSolverLabel,
} from "@/lib/transfers/arkade-intents-review";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  useToast,
  AssetSelector,
  WithdrawSuccess,
  WithdrawDestinationInput,
  WithdrawInvoiceInfo,
  WithdrawRouteSelector,
  WithdrawAmountInput,
  ErrorBoundary,
  PageHeader,
  Icon,
  InfoPanel,
  ScrollArea,
  ArkadeNetworkIcon,
  LightningNetworkIcon,
  RgbNetworkIcon,
  LiquidNetworkIcon,
  OnchainNetworkIcon,
  SparkNetworkIcon,
  type AssetSelectorOption,
  type NetworkType,
} from "kaleido-ui";
import { NetworkBadgeWrapper } from "./shared/NetworkBadgeWrapper";
import { useWalletStore } from "@/store/wallet-store";
import { useBalance } from "@/hooks/use-balance";
import { useNetworkBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { useNodeData, getOnchainBalance, getLightningBalance } from "@/hooks/use-node-data";
import { useDelayedBalanceRefresh } from "@/hooks/use-delayed-balance-refresh";
import { useWithdrawDestination } from "@/hooks/use-withdraw-destination";
import { useWithdrawExecution } from "@/hooks/use-withdraw-execution";
import { useRgbSendFeePreview } from "@/hooks/use-rgb-send-fee-preview";
import { CreateRgbUtxosModal } from "@/components/rgb/CreateRgbUtxosModal";
import { RgbSendReview } from "@/components/rgb/RgbSendReview";
import { RgbSendStatus } from "@/components/rgb/RgbSendStatus";
import { ArkadeIntentsSwapDetail } from "@/components/intents/ArkadeIntentsSwapDetail";
import { CrossChainWithdrawPanel } from "@/components/withdraw/CrossChainWithdrawPanel";
import { WithdrawDestinationsHint } from "@/components/withdraw/WithdrawDestinationsHint";
import { ActiveLayerPill, type SendLayer } from "@/components/payments/ActiveLayerBar";
import { PaymentNoRouteError } from "@/components/payments/PaymentNoRouteError";
import { mapPaymentError } from "@/lib/transfers/payment-error-mapping";
import { decodeQrFromImage } from "@/lib/qr/decode-image";
import { BarkIcon } from "@/components/shared/BarkIcon";
import { BTC_ASSET_ID } from "@/types/wallet";
import { lnurlPayDisplayData } from "@/lib/transfers/lnurl";
import type { ProtocolType } from "@/protocols/types/base";
import { formatRawAmount, getAssetPrecisionForId, parseDisplayAmount } from "@/lib/assets/amounts";
import { useWithdrawAssetData } from "@/hooks/use-withdraw-balances";
import { useAmountEntryUnit } from "@/hooks/use-amount-entry-unit";
import { AmountConversionHint, AmountUnitSelector } from "@/components/shared/AmountUnitSelector";
import { isWithdrawAmountEnterable } from "@/lib/transfers/withdraw-amount-entry";
import { useWithdrawRouting } from "@/hooks/use-withdraw-review";
import { useArkadeSendTerms } from "@/hooks/use-arkade-send-terms";
import { SendReview } from "@/components/withdraw/SendReview";
import {
  arkadeAmountIssueMessage,
  arkadeDustSat,
  arkadeSendKind,
  getArkadeAmountIssue,
  isOwnArkadeBoardingAddress,
  resolveSendReviewFee,
  type SendReviewFee,
} from "@/lib/transfers/send-review-fee";
import { sendRouteBalancesForDestination } from "@/lib/transfers/route-resolver";
import { useConnection } from "@/hooks/use-connection";
import {
  getAccountNetworkLabel,
  isLiquidConfidentialAddress,
  wasNetworkRecentlyChanged,
} from "@/lib/wallet/networks";
import { ACCOUNT_META, METHOD_META, type AccountId } from "@/lib/wallet/routing";
import {
  clearWithdrawBalanceValidationError,
  findFundedAlternativeRoute,
  getWithdrawAmountOverMax,
  getWithdrawEmptyAccountNotice,
  isWithdrawBlockedByBalance,
  resolveWithdrawBalance,
  withdrawBalanceUnitLabel,
  withdrawMaxSendableRaw,
} from "@/lib/transfers/withdraw-balance";
import { estimateLiquidSendFeeSat } from "@/lib/transfers/liquid-fees";
import {
  getWithdrawDisplayedAddressType,
  hasActiveWithdrawRoute,
  isBlockingWithdrawValidationError,
  withdrawRequiresActiveRoute,
} from "@/lib/transfers/withdraw-destination-validation";
import {
  getWithdrawNetworkLabel,
  isExecutableWithdrawAddressType,
  validateWithdrawReview,
} from "@/lib/transfers/execution";
import type { Bip21Option, Bip21OptionType } from "@/lib/transfers/bip21";
import {
  buildWithdrawExecutionPlan,
  type WithdrawDecodedLnInvoice,
} from "@/lib/transfers/withdraw-execution";
import type { IconName, WithdrawAddressType } from "kaleido-ui";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { resolveLightningWithdrawBalance } from "@/lib/transfers/external-lightning";
import { isFiatValuedNetwork, lightningNodeNetwork } from "@/lib/portfolio/fiat-valuation";
import { confirmAction } from "@/lib/confirm-action";
import { applyAmountFieldEdit, isValidWholeUnitInput } from "@/lib/assets/amounts";
import { formatSats } from "@/lib/intents/format-sats";
import {
  canDestinationReceiveLockedAsset,
  lockedAssetFormats,
  shouldReselectLockedAsset,
} from "@/lib/transfers/withdraw-asset-lock";
import { useMakerSubmarineSend, type MakerSubmarineIssue } from "@/hooks/use-maker-submarine-send";

type FeeRatePreset = "slow" | "normal" | "fast";
const ARKADE_ONLY: readonly AccountId[] = ["ARKADE"];
type FeeRateMode = FeeRatePreset | "custom";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Per-route account logo. Uses the same NetworkBadgeWrapper sm chip as the dashboard
 * AccountStatusTabs so the visual language is consistent across the wallet.
 */
function getRouteAccountIcon(account: AccountId) {
  if (account === "RGB") return <NetworkBadgeWrapper network="RGB-LN" size="sm" />;
  if (account === "RGB_L1") return <NetworkBadgeWrapper network="RGB-L1" size="sm" />;
  if (account === "SPARK") return <NetworkBadgeWrapper network="Spark" size="sm" />;
  if (account === "LIQUID") return <NetworkBadgeWrapper network="Liquid" size="sm" />;
  // bark has no kaleido-ui badge; its own mark keeps it from being mistaken
  // for the Arkade account, which the fallthrough below would do.
  if (account === "BARK") return <BarkIcon className="size-5 text-network-arkade" />;
  return <NetworkBadgeWrapper network="Arkade" size="sm" />;
}

function getWithdrawAssetNetwork(asset: {
  asset_id: string;
  accountId?: string;
  protocol?: string;
}): NetworkType {
  if (asset.asset_id === BTC_ASSET_ID) return "Bitcoin";
  if (asset.accountId === "ARKADE" || asset.protocol === "ARKADE") return "Arkade";
  if (asset.accountId === "SPARK" || asset.protocol === "SPARK") return "Spark";
  if (asset.accountId === "LIQUID" || asset.protocol === "LIQUID") return "Liquid";
  return "RGB20";
}

function isRgbWithdrawAsset(asset: {
  asset_id: string;
  accountId?: string;
  protocol?: string;
}): boolean {
  return (
    asset.asset_id !== BTC_ASSET_ID &&
    (asset.accountId === "RGB" ||
      asset.accountId === "RGB_L1" ||
      asset.protocol === "RGB_LN" ||
      asset.protocol === "RGB_L1" ||
      (!asset.accountId && !asset.protocol))
  );
}

/**
 * Detail card for paying an RGB-over-Lightning invoice. The shared kaleido-ui
 * WithdrawInvoiceInfo is suppressed for the "lightning" address type, so an RGB
 * LN invoice would otherwise show only the asset amount (auto-filled into the
 * amount field) with no sign of the Bitcoin leg that also moves with the asset.
 * This surfaces both — and explains that the BTC is deducted on top of the
 * asset — so the user isn't surprised by the sats leaving their channel.
 */
function RgbLnPaymentInfo({
  decodedLnInvoice,
  allAssets,
}: {
  decodedLnInvoice: WithdrawDecodedLnInvoice;
  allAssets: Array<{ asset_id: string; ticker: string; precision?: number }>;
}) {
  const assetId = decodedLnInvoice.asset_id ?? "";
  const ticker =
    allAssets.find((a) => a.asset_id === assetId)?.ticker ?? `${assetId.substring(0, 12)}...`;
  const btcSats = decodedLnInvoice.amount ?? 0;
  return (
    <div className="space-y-3 rounded-2xl bg-card p-5 shadow-inner">
      <p className="text-xs font-medium uppercase tracking-wide text-primary">
        RGB Lightning Invoice
      </p>
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">Asset</span>
        <span className="font-mono text-xs text-white">{ticker}</span>
      </div>
      {decodedLnInvoice.asset_amount != null && decodedLnInvoice.asset_amount > 0 && (
        <div className="flex justify-between text-sm">
          <span className="text-muted-foreground">Asset Amount</span>
          <span className="font-bold text-white">
            {formatRawAmount(
              decodedLnInvoice.asset_amount,
              getAssetPrecisionForId(allAssets, assetId),
            )}{" "}
            {ticker}
          </span>
        </div>
      )}
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">Bitcoin Amount</span>
        <span className="font-bold text-white">{formatSats(btcSats)} sats</span>
      </div>
      <p className="flex items-start gap-1.5 text-xxs leading-snug text-white/45">
        <Icon name="info" className="mt-[1px] flex-shrink-0 text-icon-xxs" />
        <span>
          RGB assets sent over Lightning carry a small amount of Bitcoin in the same payment. This
          Bitcoin leaves your channel balance in addition to the asset.
        </span>
      </p>
    </div>
  );
}

/** Why the Bitcoin account cannot pay this invoice through a swap. */
const MAKER_SUBMARINE_ISSUE_COPY: Record<MakerSubmarineIssue, string> = {
  unavailable: "Swaps to Lightning are not available right now.",
  no_amount: "A swap can only pay an invoice with an amount.",
  below_minimum: "This invoice is below the swap minimum.",
  above_maximum: "This invoice is above the swap maximum.",
  expires_too_soon: "This invoice expires before a swap could pay it.",
};

/**
 * Format the spendable BTC balance for a route into a compact "X sats
 * available" string. Returns undefined when the balance is unknown so
 * WithdrawRouteSelector skips the line entirely.
 */
function formatRouteBalanceLabel(
  sats: number | undefined,
  fmt: (n: number) => string,
): string | undefined {
  if (sats === undefined) return undefined;
  return `${fmt(sats)} avail.`;
}

function wholeSatsFromMsat(msat: string | undefined): number | undefined {
  if (!msat || !/^\d+$/.test(msat)) return undefined;
  const whole = BigInt(msat) / 1_000n;
  const value = Number(whole);
  return Number.isSafeInteger(value) ? value : undefined;
}

// ---------------------------------------------------------------------------
// BIP21 payment method picker
// ---------------------------------------------------------------------------

const BIP21_OPTION_META: Record<Bip21OptionType, { icon: IconName; description: string }> = {
  lightning: { icon: "bolt", description: "Instant, low-fee Lightning payment" },
  bitcoin: { icon: "currency_bitcoin", description: "On-chain Bitcoin transaction" },
  ark: { icon: "hub", description: "Arkade off-chain settlement" },
  spark: { icon: "payments", description: "Spark off-chain payment" },
};

function Bip21PaymentPicker({
  options,
  onSelect,
}: {
  options: Bip21Option[];
  onSelect: (option: Bip21Option) => void;
}) {
  return (
    <div className="rounded-2xl bg-card/70 overflow-hidden">
      <p className="px-4 pt-4 pb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
        Choose how to pay
      </p>
      <div className="space-y-0.5 py-1">
        {options.map((opt) => {
          const meta = BIP21_OPTION_META[opt.type];
          return (
            <button
              key={opt.type}
              onClick={() => onSelect(opt)}
              className="w-full flex items-center gap-3 px-4 py-3.5 text-left hover:bg-white/5 active:bg-white/10 transition-colors"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10">
                <Icon name={meta.icon} className="text-primary text-icon-lg" />
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-foreground">{opt.label}</span>
                <span className="block text-xs text-muted-foreground">{meta.description}</span>
              </span>
              <Icon name="chevron_right" className="text-muted-foreground text-icon-sm shrink-0" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function WithdrawInner() {
  const btcFormatFor = useNetworkBitcoinFormat();
  const assetInventory = useWalletStore((state) => state.assetInventory);
  const loadAssets = useWalletStore((state) => state.loadAssets);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const goBack = useWalletStore((state) => state.goBack);
  const withdrawPreSelectedAssetId = useWalletStore((state) => state.withdrawPreSelectedAssetId);
  const setWithdrawPreSelectedAssetId = useWalletStore(
    (state) => state.setWithdrawPreSelectedAssetId,
  );
  const setDepositPreSelectedAssetId = useWalletStore(
    (state) => state.setDepositPreSelectedAssetId,
  );
  const accounts = useWalletStore((state) => state.accounts);
  const activeNetwork = useWalletStore((state) => state.activeNetwork);
  const { isConnected, firstConnectedProtocol } = useConnection();
  const { totalBalance: balance, refetch: refetchBalance } = useBalance({ enabled: true });
  // Per-account BTC balances feed the LN-route balance filter so the
  // picker can soft-disable underfunded wallets.
  const anyConnected = Object.values(isConnected).some(Boolean);
  const {
    rgbNodeInfo,
    btcBalanceRgb,
    btcBalanceSpark,
    btcBalanceArkade,
    btcBalanceLiquid,
    btcBalanceBark,
  } = useNodeData({
    enabled: anyConnected,
    refreshInterval: 30_000,
  });
  const spendableBalancesSats = useMemo(() => {
    // A connected account whose balance has not loaded is unknown, not zero:
    // left out, the route picker neither calls it empty nor rejects the amount.
    // An account that is not connected has nothing to spend.
    const confirmedSat = (connected: boolean, balance: Parameters<typeof getOnchainBalance>[0]) =>
      !connected ? 0 : balance == null ? undefined : getOnchainBalance(balance).confirmedSat;
    return {
      // RGB: outbound Lightning capacity (channels' next_outbound_htlc_limit)
      RGB: !isConnected.RGB
        ? 0
        : rgbNodeInfo.data == null
          ? undefined
          : getLightningBalance(rgbNodeInfo.data).localSat,
      // RGB-L1: on-chain spendable BTC. useNodeData fetches btcBalanceRgb from the
      // live RGB backing (RGB_LN when up, else RGB_L1), so when only L1 is
      // connected this is the L1 on-chain balance.
      RGB_L1: confirmedSat(isConnected.RGB_L1, btcBalanceRgb.data),
      // Spark: full balance is spendable on LN via SSP
      SPARK: confirmedSat(isConnected.SPARK, btcBalanceSpark.data),
      // Arkade: VTXO spendable (before the Intents solver fee)
      ARKADE: confirmedSat(isConnected.ARKADE, btcBalanceArkade.data),
      // Liquid: spendable L-BTC — used when sending "BTC on Liquid" to a Liquid address.
      LIQUID: confirmedSat(isConnected.LIQUID, btcBalanceLiquid.data),
      // bark: spendable VTXOs, synced by the background before the read.
      BARK: confirmedSat(isConnected.BARK, btcBalanceBark.data),
    };
  }, [
    rgbNodeInfo.data,
    btcBalanceRgb.data,
    btcBalanceSpark.data,
    btcBalanceArkade.data,
    btcBalanceLiquid.data,
    btcBalanceBark.data,
    isConnected,
  ]);
  const { toast } = useToast();
  const { t } = useTranslation();
  // Force a backend rescan after a payment so the dashboard shows the new
  // balance when it remounts (Liquid is served from a cached snapshot; a
  // client-only refetch would re-read the pre-send value).
  const scheduleBalanceRefresh = useDelayedBalanceRefresh(refetchBalance, {
    forceBackendRefresh: true,
  });

  // Refresh RGB assets every time the withdraw screen opens
  useEffect(() => {
    loadAssets();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Form fields ----
  const [amount, setAmount] = useState("");
  // Liquid L-BTC only: Max drains the account (fee deducted from the amount)
  // rather than leaving a reserve. Any edit of the amount or destination
  // turns it back into a fixed-amount send.
  const [liquidSendMax, setLiquidSendMax] = useState(false);
  const [selectedAssetId, setSelectedAssetId] = useState<string>(BTC_ASSET_ID);
  const [selectorBottomSpacer, setSelectorBottomSpacer] = useState(0);
  const [feeRate, setFeeRate] = useState<FeeRatePreset>("normal");
  const [feeRateMode, setFeeRateMode] = useState<FeeRateMode>("normal");
  // Optional custom on-chain fee rate (sat/vB). Empty string ⇒ use the
  // slow/normal/fast preset. Only offered for on-chain Bitcoin sends.
  const [customFeeRate, setCustomFeeRate] = useState("");
  const [witnessAmountSat, setWitnessAmountSat] = useState(1200);
  const [donation, setDonation] = useState(false);
  const [reviewCreateUtxosOpen, setReviewCreateUtxosOpen] = useState(false);
  const [reviewCreateUtxoSize, setReviewCreateUtxoSize] = useState<number | undefined>(undefined);
  const [rgbPreviewNonce, setRgbPreviewNonce] = useState(0);

  // Parsed custom fee (sat/vB); >0 means it overrides the preset.
  const customFeeRateSatPerVb = useMemo(() => {
    const n = parseFloat(customFeeRate);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [customFeeRate]);

  // ---- Wallet picker (BTC/LN only, when multiple wallets are connected) ----
  const [walletChoice, setWalletChoice] = useState<AccountId>("RGB");
  const [lightningNwcSelected, setLightningNwcSelected] = useState(false);
  const [lightningNwcStatus, setLightningNwcStatus] =
    useState<backgroundApi.LightningNwcStatusView | null>(null);
  const [lightningNwcBalance, setLightningNwcBalance] =
    useState<backgroundApi.LightningNwcBalanceView | null>(null);
  // Set to true once the user manually clicks a route — we stop overriding
  // their pick with the recommended one after that. Resets when destination
  // is cleared/changed (handled below).
  const userPickedRouteRef = useRef(false);

  const refreshLightningNwc = useCallback(async () => {
    try {
      const status = await backgroundApi.lightningNwcGetStatus();
      setLightningNwcStatus(status);
      if (!status.connected || !status.configured) {
        setLightningNwcBalance(null);
        setLightningNwcSelected(false);
        return;
      }
      setLightningNwcBalance(await backgroundApi.lightningNwcGetBalance());
    } catch {
      setLightningNwcBalance(null);
    }
  }, []);

  useEffect(() => {
    void refreshLightningNwc();
  }, [refreshLightningNwc]);

  // Send opened from an asset's page stays on that asset (BTC keeps the
  // universal screen, where every route is a valid choice).
  const [lockedAssetId, setLockedAssetId] = useState<string | null>(null);

  useEffect(() => {
    if (!withdrawPreSelectedAssetId) return;
    setSelectedAssetId(withdrawPreSelectedAssetId);
    setLockedAssetId(
      withdrawPreSelectedAssetId === BTC_ASSET_ID ? null : withdrawPreSelectedAssetId,
    );
    setWithdrawPreSelectedAssetId(null);
  }, [withdrawPreSelectedAssetId, setWithdrawPreSelectedAssetId]);

  const {
    allAssets,
    selectedAsset,
    selectedAssetAccount,
    selectedAssetProtocol,
    feeRates,
    maxLightningCapacity,
    maxAssetCapacities,
  } = useWithdrawAssetData({
    assetInventory,
    selectedAssetId,
    // RGB assets are sendable over either backing — node-backed RGB_LN or
    // node-less RGB_L1 (on-chain). Hiding them only when BOTH are disconnected
    // keeps L1-only wallets able to withdraw their assets.
    isRgbConnected: isConnected.RGB || isConnected.RGB_L1,
  });

  const [assetBalance, setAssetBalance] = useState(0);
  const [accountEmpty, setAccountEmpty] = useState(false);
  const balanceFetchSeqRef = useRef(0);

  type FetchBalanceFn = (
    assetId: string,
    mode?: "spendable" | "offchain_outbound",
    protocol?: ProtocolType,
  ) => Promise<void>;

  const fetchBalanceRef = useRef<FetchBalanceFn>(async () => {});
  const fetchBalance: FetchBalanceFn = useCallback(
    (assetId, mode, protocol) => fetchBalanceRef.current(assetId, mode, protocol),
    [],
  );

  // =========================================================================
  // Destination hook
  // =========================================================================

  const {
    destination,
    setDestination,
    resolvedDestination,
    setResolvedDestination,
    addressType,
    isDecoding,
    validationError,
    setValidationError,
    destinationError,
    decodedLnInvoice,
    setDecodedLnInvoice,
    decodedRgbInvoice,
    lnurlPayData,
    isResolvingLnurl,
    lnurlUnreachable,
    retryLnurlResolution,
    lastDecodedPaymentHash,
    bip21Options,
    selectBip21Option,
    crossChain,
    handlePaste,
    clearDestination,
  } = useWithdrawDestination({
    isConnected,
    firstConnectedProtocol,
    allAssets,
    selectedAssetId,
    setSelectedAssetId,
    setAmount,
    setWalletChoice,
    fetchBalance,
    witnessAmountSat,
    setWitnessAmountSat,
    toast,
  });

  const lockedAsset = lockedAssetId
    ? allAssets.find((asset) => asset.asset_id === lockedAssetId)
    : undefined;
  const destinationDetected =
    destination.trim() !== "" &&
    !isDecoding &&
    !isResolvingLnurl &&
    addressType !== "unknown" &&
    addressType !== "invalid";
  const lockedAssetError =
    lockedAsset &&
    destinationDetected &&
    (!canDestinationReceiveLockedAsset(lockedAsset.accountId, addressType) ||
      (!shouldReselectLockedAsset(addressType) && selectedAssetId !== lockedAsset.asset_id))
      ? t("walletUx.sendAssetWrongDestination", { ticker: lockedAsset.ticker })
      : null;

  // Destination detection and Reset fall back to BTC; bring the locked asset
  // back wherever it can still be sent.
  useEffect(() => {
    if (!lockedAsset || selectedAssetId === lockedAsset.asset_id) return;
    if (!destination.trim()) {
      setSelectedAssetId(lockedAsset.asset_id);
      return;
    }
    if (
      destinationDetected &&
      shouldReselectLockedAsset(addressType) &&
      canDestinationReceiveLockedAsset(lockedAsset.accountId, addressType)
    ) {
      setSelectedAssetId(lockedAsset.asset_id);
      void fetchBalance(
        lockedAsset.asset_id,
        "spendable",
        addressType === "spark" ? "SPARK" : addressType === "arkade" ? "ARKADE" : "LIQUID",
      );
    }
  }, [lockedAsset, selectedAssetId, destination, destinationDetected, addressType, fetchBalance]);

  // kaleido-ui's WithdrawAddressType (v0.1.88) doesn't enumerate our local
  // "liquid" detected type; cast at the component boundary. Our own
  // getWithdrawNetworkLabel already renders "Liquid" for the network chip.
  const uiAddressType = addressType as WithdrawAddressType;
  const externalWalletSelected =
    lightningNwcStatus?.selectedNode === "nwc" || lightningNwcStatus?.selectedNode === "lnd";
  const externalWalletCanPay =
    lightningNwcStatus?.selectedNode === "lnd"
      ? true
      : (lightningNwcStatus?.capabilities?.includes("payInvoice") ?? false);
  const lightningNwcRouteAvailable =
    selectedAssetId === BTC_ASSET_ID &&
    (addressType === "lightning" ||
      addressType === "lightning-address" ||
      addressType === "lnurl-pay") &&
    externalWalletSelected &&
    Boolean(
      lightningNwcStatus.configured &&
      lightningNwcStatus.connected &&
      lightningNwcStatus.selectedConnected,
    ) &&
    lightningNwcStatus?.network !== "bitcoin" &&
    externalWalletCanPay;
  const lightningNwcSpendableSats = resolveLightningWithdrawBalance({
    selectedNode: lightningNwcStatus?.selectedNode ?? null,
    rlnSpendableSats: spendableBalancesSats.RGB,
    nwcSpendableSats: wholeSatsFromMsat(lightningNwcBalance?.balanceMsat),
  });

  // Prefill from a bitcoin:/lightning: URI the user clicked (page link, deep
  // link, or OS protocol handler). Read once at mount and cleared immediately:
  // re-running would fight the user if they edit or clear the field, and the
  // URI must not reappear the next time they open Withdraw.
  useEffect(() => {
    const { pendingSendUri, setPendingSendUri } = useWalletStore.getState();
    if (!pendingSendUri) return;
    setPendingSendUri(null);
    setDestination(pendingSendUri);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // An in-flight balance read belongs to the previous destination.
    balanceFetchSeqRef.current++;
    setLiquidSendMax(false);
    setAccountEmpty(false);
  }, [destination]);

  useEffect(() => {
    fetchBalanceRef.current = async (
      assetId: string,
      mode: "spendable" | "offchain_outbound" = "spendable",
      protocol?: ProtocolType,
    ) => {
      const seq = ++balanceFetchSeqRef.current;
      // BTC is driven by the live per-route balance effect below; a one-shot
      // read here could resolve late against the wrong account.
      if (assetId === BTC_ASSET_ID) {
        setValidationError(clearWithdrawBalanceValidationError);
        return;
      }
      try {
        const nextBalance = await resolveWithdrawBalance({
          assetId,
          mode,
          protocol,
          addressType,
          balance: balance ?? 0,
          assetInventory,
          firstConnectedProtocol,
          selectedAssetAccount,
          selectedAssetProtocol,
        });
        if (seq !== balanceFetchSeqRef.current) return;

        setAssetBalance(nextBalance.balance);
        setAccountEmpty(nextBalance.accountEmpty);
        setValidationError(
          (current) => nextBalance.validationError ?? clearWithdrawBalanceValidationError(current),
        );
      } catch {
        if (seq === balanceFetchSeqRef.current) setAssetBalance(0);
      }
    };
  }, [
    addressType,
    assetInventory,
    balance,
    firstConnectedProtocol,
    selectedAssetAccount,
    selectedAssetProtocol,
    setValidationError,
  ]);

  const enteredAmount = useMemo(() => {
    if (selectedAssetId === BTC_ASSET_ID && !isValidWholeUnitInput(amount)) return 0;
    return parseFloat(amount.replace(/,/g, "") || "0");
  }, [amount, selectedAssetId]);

  // Arkade's operator terms: its dust, the fee on an exit, and the wallet's
  // own boarding address (a top-up into Arkade that Arkade cannot pay).
  const arkadeOffboardCandidate =
    addressType === "bitcoin" && selectedAssetId === BTC_ASSET_ID && walletChoice === "ARKADE";
  const arkadeTerms = useArkadeSendTerms({
    connected: isConnected.ARKADE,
    offboard: arkadeOffboardCandidate
      ? { address: (resolvedDestination || destination).trim(), amountSat: enteredAmount }
      : null,
  });
  const ownArkadeBoarding =
    addressType === "bitcoin" &&
    isOwnArkadeBoardingAddress(resolvedDestination || destination, arkadeTerms.boardingAddress);
  // What each account would pay this destination from: the RGB account pays a
  // Bitcoin address from its on-chain wallet, not its Lightning channels.
  const routeBalancesSats = useMemo(
    () =>
      sendRouteBalancesForDestination({
        destinationType: addressType === "crosschain" ? "invalid" : addressType,
        balances: spendableBalancesSats,
        rgbOnchainSat: isConnected.RGB
          ? getOnchainBalance(btcBalanceRgb.data).confirmedSat
          : undefined,
      }),
    [addressType, spendableBalancesSats, isConnected.RGB, btcBalanceRgb.data],
  );

  const lightningDestination =
    addressType === "lightning" ||
    addressType === "lightning-address" ||
    addressType === "lnurl-pay";
  const invoiceAmountSats =
    decodedLnInvoice?.amountMsat && decodedLnInvoice.amountMsat > 0
      ? Math.ceil(decodedLnInvoice.amountMsat / 1000)
      : undefined;
  const amountlessLightningInvoice =
    addressType === "lightning" && !!decodedLnInvoice && invoiceAmountSats === undefined;
  const arkadeIntentsSendTerms = useArkadeIntentsSendTerms(
    lightningDestination && Boolean(isConnected.ARKADE),
  );
  const typedAmountSats = isValidWholeUnitInput(amount)
    ? Math.trunc(parseFloat(amount.replace(/,/g, "") || "0"))
    : 0;
  const arkadeLightningNote = useMemo(
    () =>
      lightningDestination
        ? arkadeLightningRouteNote(
            {
              terms: arkadeIntentsSendTerms,
              amountSats: invoiceAmountSats ?? typedAmountSats,
              amountlessInvoice: amountlessLightningInvoice,
            },
            t as (k: string, o?: Record<string, unknown>) => string,
          )
        : null,
    [
      lightningDestination,
      arkadeIntentsSendTerms,
      invoiceAmountSats,
      typedAmountSats,
      amountlessLightningInvoice,
      t,
    ],
  );

  const {
    resolvedRoutes,
    availableRouteAccounts,
    recommendedRouteAccount,
    selectedRouteSummary,
    activeRouteAccount,
    activeRouteAccountState,
    effectiveValidationError: routedValidationError,
    destinationNetworkError,
    routeAccountLabel: routedAccountLabel,
  } = useWithdrawRouting({
    addressType,
    // The bare address: a `liquidnetwork:` or `bitcoin:` wrapper must not hide
    // the recipient's chain from the network check.
    destination: resolvedDestination || destination,
    selectedAssetId,
    selectedAssetAccount,
    walletChoice,
    isConnected,
    accounts,
    activeNetwork,
    validationError,
    spendableBalancesSats: routeBalancesSats,
    excludedAccounts: ownArkadeBoarding ? ARKADE_ONLY : undefined,
    requiredAmountSats: invoiceAmountSats,
    isAmountlessLightningInvoice: amountlessLightningInvoice,
    arkadeLightningNote,
  });

  useEffect(() => {
    if (!destination) {
      setLightningNwcSelected(false);
      return;
    }
    if (!lightningNwcRouteAvailable) {
      setLightningNwcSelected(false);
      return;
    }
    if (
      resolvedRoutes.routes.length === 0 &&
      !destinationNetworkError &&
      !userPickedRouteRef.current
    ) {
      setLightningNwcSelected(true);
    }
  }, [
    destination,
    resolvedRoutes.routes.length,
    lightningNwcRouteAvailable,
    destinationNetworkError,
  ]);

  const lightningNwcNetwork =
    lightningNwcStatus?.selectedNode === "rln"
      ? accounts.RGB.network
      : lightningNodeNetwork(lightningNwcStatus?.network);
  const sendNetwork = lightningNwcSelected
    ? lightningNwcNetwork
    : (activeRouteAccountState?.network ?? null);
  const formatLightningNwcBtc = btcFormatFor(lightningNwcNetwork).format;

  const requiredLightningSats =
    decodedLnInvoice?.amountMsat && decodedLnInvoice.amountMsat > 0
      ? Math.ceil(decodedLnInvoice.amountMsat / 1_000)
      : undefined;
  const lightningInsufficient =
    requiredLightningSats !== undefined &&
    lightningNwcSpendableSats !== undefined &&
    requiredLightningSats > lightningNwcSpendableSats;
  const effectiveValidationError = lightningNwcSelected
    ? lightningInsufficient
      ? `Error: Lightning balance is ${formatLightningNwcBtc(lightningNwcSpendableSats ?? 0)}; ${formatLightningNwcBtc(requiredLightningSats ?? 0)} are required.`
      : clearWithdrawBalanceValidationError(validationError)
    : routedValidationError;
  const missingSendRoute =
    !lightningNwcSelected &&
    withdrawRequiresActiveRoute(selectedAssetId, addressType) &&
    !hasActiveWithdrawRoute(resolvedRoutes.routes);
  const destinationInputAddressType = getWithdrawDisplayedAddressType(
    addressType,
    lightningNwcSelected ? null : destinationNetworkError,
  );
  const routeAccountLabel = lightningNwcSelected ? "Lightning" : routedAccountLabel;
  const emptyAccountNotice = getWithdrawEmptyAccountNotice({
    // A destination that could not be resolved is the problem to show first.
    accountEmpty:
      accountEmpty &&
      !isDecoding &&
      !lnurlUnreachable &&
      !isBlockingWithdrawValidationError(destinationError),
    validationError: effectiveValidationError,
    assetTicker: selectedAsset?.ticker ?? "BTC",
    accountLabel: routeAccountLabel,
  });

  // Default to the recommended route — once routing has resolved a winner,
  // sync `walletChoice` to it so the user lands on the picker with the
  // recommended card already selected. Skip after the user has manually
  // tapped a different route. Reset on destination clear so the next paste
  // re-applies the recommendation.
  useEffect(() => {
    if (!destination) {
      userPickedRouteRef.current = false;
      return;
    }
    if (userPickedRouteRef.current) return;
    if (!recommendedRouteAccount) return;
    if (recommendedRouteAccount === walletChoice) return;
    setWalletChoice(recommendedRouteAccount);
  }, [destination, recommendedRouteAccount, walletChoice]);

  // ---- Layer pill ------------------------------------------------------
  // The layer is chosen by the destination (and the route picker below it),
  // so the header only names one once this payment actually has a route.
  const resolvedSendLayer: SendLayer | null = !destination
    ? null
    : lightningNwcSelected
      ? "LIGHTNING"
      : activeRouteAccount === "ARKADE"
        ? "ARKADE"
        : activeRouteAccount === "SPARK"
          ? "SPARK"
          : null;

  // =========================================================================
  // Execution hook
  // =========================================================================

  // Arkade → Lightning goes over the Intents corridor when the configured
  // solver quotes it — ours on signet, Ark Labs' on mainnet. Quoted here, for
  // the review: funding is irreversible, so the spread and who quoted it must
  // be on screen before the user commits, and the plan then funds that very
  // quote rather than a fresh one at a price nobody agreed to.
  const arkadeLightningRoute =
    !lightningNwcSelected &&
    selectedRouteSummary?.protocol === "ARKADE" &&
    (addressType === "lightning" ||
      addressType === "lightning-address" ||
      addressType === "lnurl-pay");
  const arkadeViaLnurl = arkadeLightningRoute && addressType !== "lightning";
  // A Lightning address yields its invoice only for a given amount, so for
  // Arkade it is fetched as the amount settles, and that invoice is quoted.
  const arkadeLnurlInvoice = useArkadeLnurlInvoice({
    enabled: arkadeViaLnurl,
    lnurlPayData,
    amountSats: enteredAmount,
  });
  const {
    quote: arkadeIntentsQuote,
    loading: arkadeIntentsQuoting,
    issue: arkadeIntentsIssue,
  } = useArkadeIntentsRoute({
    enabled: arkadeLightningRoute,
    invoice: arkadeViaLnurl ? arkadeLnurlInvoice.invoice : resolvedDestination || destination,
  });
  const arkadeIntentsSolver = useArkadeIntentsSolver(arkadeLightningRoute);
  const arkadeAmountOutOfRangeReason = useMemo(() => {
    if (arkadeIntentsSendTerms?.status === "live") {
      const targetSats = invoiceAmountSats ?? enteredAmount;
      const rangeMsg =
        targetSats > 0
          ? corridorRangeMessage(
              indicativeCorridorQuote("ark_to_ln", targetSats, {
                feeBps: arkadeIntentsSendTerms.feeBps,
                send: {
                  minSats: arkadeIntentsSendTerms.minSats,
                  maxSats: arkadeIntentsSendTerms.maxSats,
                },
              }),
              t as (k: string, o?: Record<string, unknown>) => string,
            )
          : null;
      const bounds = `(${formatSats(arkadeIntentsSendTerms.minSats)}–${formatSats(arkadeIntentsSendTerms.maxSats)} sats)`;
      return rangeMsg
        ? `${rangeMsg} ${bounds}.`
        : `${t("walletUx.arkadeLightningAmountOutOfRange")} ${bounds}`;
    }
    return t("walletUx.arkadeLightningAmountOutOfRange");
  }, [arkadeIntentsSendTerms, invoiceAmountSats, enteredAmount, t]);

  const arkadeIntentsBlockedReason = !arkadeLightningRoute
    ? null
    : arkadeViaLnurl && arkadeLnurlInvoice.outOfRange
      ? t("walletUx.arkadeLightningAddressOutOfRange")
      : arkadeViaLnurl && arkadeLnurlInvoice.failed
        ? t("walletUx.arkadeLightningAddressNoInvoice")
        : arkadeViaLnurl && enteredAmount <= 0
          ? null
          : arkadeLnurlInvoice.loading || arkadeIntentsQuoting
            ? t("walletUx.arkadeLightningQuoting")
            : arkadeIntentsQuote
              ? null
              : arkadeIntentsIssue === "amount_out_of_range"
                ? arkadeAmountOutOfRangeReason
                : arkadeIntentsIssue === "no_amount"
                  ? t("walletUx.arkadeLightningNeedsAmount")
                  : arkadeIntentsIssue === "invoice_expired"
                    ? t("walletUx.arkadeLightningInvoiceExpired")
                    : arkadeIntentsIssue === "solver_paused"
                      ? t("arkadeLive.solverPaused")
                      : arkadeIntentsIssue
                        ? t("walletUx.arkadeLightningUnavailable")
                        : null;

  // Bitcoin (RGB-L1) pays a BOLT11 invoice through a maker-rs v2 submarine
  // swap. Priced from the maker's terms here; the swap itself is created on
  // confirm and may not lock more than the review showed.
  const makerSubmarineOffered =
    addressType === "lightning" &&
    resolvedRoutes.routes.some((route) => route.method === "maker_submarine");
  const makerSubmarineRoute =
    !lightningNwcSelected && selectedRouteSummary?.method === "maker_submarine";
  const makerSubmarine = useMakerSubmarineSend({
    enabled: makerSubmarineOffered,
    invoiceAmountSat: decodedLnInvoice?.amountMsat
      ? Math.floor(decodedLnInvoice.amountMsat / 1000)
      : null,
    invoiceExpiresAt: decodedLnInvoice?.expiresAt || null,
  });
  const makerSubmarineReason = makerSubmarine.issue
    ? MAKER_SUBMARINE_ISSUE_COPY[makerSubmarine.issue]
    : null;
  const makerSubmarineBlockedReason = makerSubmarineRoute ? makerSubmarineReason : null;

  const {
    showConfirmation,
    setShowConfirmation,
    isConfirming,
    paymentStatus,
    setPaymentHash,
    isPollingStatus,
    txResult,
    fundedSwapId,
    handleConfirmSend,
    handleReset,
    showCreateUtxosModal,
    closeCreateUtxosModal,
    outcomeUnresolved,
  } = useWithdrawExecution({
    addressType,
    destination,
    resolvedDestination,
    setResolvedDestination,
    decodedLnInvoice,
    setDecodedLnInvoice,
    decodedRgbInvoice,
    lnurlPayData,
    setValidationError,
    clearDestination,
    selectedAssetId,
    setSelectedAssetId,
    amount,
    setAmount,
    feeRate,
    feeRates,
    customFeeRate: feeRateMode === "custom" ? customFeeRateSatPerVb : 0,
    witnessAmountSat,
    donation,
    setDonation,
    // NWC owns the whole payment when selected, so no route summary is passed.
    selectedRouteSummary: lightningNwcSelected ? undefined : (selectedRouteSummary ?? undefined),
    lightningNwcSelected,
    arkadeIntentsQuote,
    arkadeLnurlInvoice: arkadeViaLnurl ? arkadeLnurlInvoice.invoice : null,
    makerSubmarine:
      makerSubmarineRoute && makerSubmarine.estimate
        ? { maxLockupSat: makerSubmarine.estimate.lockupSat }
        : null,
    allAssets,
    firstConnectedProtocol,
    scheduleBalanceRefresh: (delayMs) => {
      scheduleBalanceRefresh(delayMs);
      if (lightningNwcSelected) {
        window.setTimeout(() => void refreshLightningNwc(), delayMs);
      }
    },
    toast,
    liquidSendMax,
  });

  // Wire lastDecodedPaymentHash from destination hook to execution hook. A
  // cleared hash is forwarded too: the previous invoice's hash must not be
  // tracked against whatever the next destination turns out to be.
  useEffect(() => {
    setPaymentHash(lastDecodedPaymentHash);
  }, [lastDecodedPaymentHash, setPaymentHash]);

  const displayAmount = enteredAmount;
  // Effective on-chain fee rate (sat/vB): custom override when set, else preset.
  const effectiveFeeRateSatPerVb =
    feeRateMode === "custom" && customFeeRateSatPerVb > 0
      ? customFeeRateSatPerVb
      : feeRates[feeRate];
  const acceptsOnchainFeeRate =
    (addressType === "bitcoin" && activeRouteAccount !== "ARKADE") || addressType === "rgb";
  // The review names the fee level beside the amount. A Bitcoin preset is only
  // true where one applies, and a typed rate is not the preset it replaced.
  const reviewFeeRateLabel = !acceptsOnchainFeeRate
    ? ""
    : feeRateMode === "custom" && customFeeRateSatPerVb > 0
      ? "custom"
      : feeRate;
  // Liquid is reviewed with the fee model it executes with (lwk's default
  // rate on a confidential transaction), not with the Bitcoin presets.
  const estimatedFee =
    addressType === "liquid"
      ? estimateLiquidSendFeeSat(selectedAssetId !== BTC_ASSET_ID)
      : acceptsOnchainFeeRate
        ? Math.ceil(150 * effectiveFeeRateSatPerVb)
        : 0;
  const rgbSendPreviewRequest = useMemo(() => {
    if (!showConfirmation || addressType !== "rgb" || selectedRouteSummary?.protocol !== "RGB_L1") {
      return null;
    }
    try {
      const plan = buildWithdrawExecutionPlan({
        addressType,
        destination: resolvedDestination || destination,
        selectedAssetId,
        enteredBtcAmountSats: parseDisplayAmount(amount, 0),
        enteredAssetAmountRaw: parseDisplayAmount(
          amount,
          getAssetPrecisionForId(allAssets, selectedAssetId),
        ),
        feeRate: effectiveFeeRateSatPerVb,
        route: selectedRouteSummary,
        decodedRgbInvoice,
        witnessAmountSat,
        donation,
      });
      return plan.kind === "rgb" ? plan.request : null;
    } catch {
      return null;
    }
  }, [
    showConfirmation,
    addressType,
    selectedRouteSummary,
    resolvedDestination,
    destination,
    selectedAssetId,
    amount,
    allAssets,
    effectiveFeeRateSatPerVb,
    decodedRgbInvoice,
    witnessAmountSat,
    donation,
  ]);
  const {
    feeSat: rgbExactFee,
    refusal: rgbInvoiceRefusal,
    shortfall: rgbSendShortfall,
  } = useRgbSendFeePreview(rgbSendPreviewRequest, rgbPreviewNonce);
  const formattedBalance = useMemo(() => {
    const precision = getAssetPrecisionForId(allAssets, selectedAssetId);
    return formatRawAmount(assetBalance, precision);
  }, [allAssets, selectedAssetId, assetBalance]);

  // ---- Amount entry unit (sats or fiat) ----
  // BTC only: an RGB asset has no price to convert against. `amount` stays the
  // sat string the rest of the flow reads; fiat lives only in the input.
  const hasMainnetBtcAccount = useMemo(
    () =>
      Object.values(accounts).some(
        (account) => account.connected && isFiatValuedNetwork(account.network),
      ),
    [accounts],
  );
  const amountEntry = useAmountEntryUnit({
    amount,
    setAmount,
    enabled:
      selectedAssetId === BTC_ASSET_ID &&
      isWithdrawAmountEnterable({ addressType, decodedLnInvoice, decodedRgbInvoice }),
    fiat: sendNetwork !== null ? isFiatValuedNetwork(sendNetwork) : hasMainnetBtcAccount,
  });
  // In fiat mode the field, its unit label and the "Available" row all switch
  // together — the component compares the two to flag an over-spend, so they
  // have to stay in the same unit.
  const amountFieldValue = amountEntry.converted ? amountEntry.draft : amount;
  const lnurlPayDisplay = useMemo(
    () => (lnurlPayData ? lnurlPayDisplayData(lnurlPayData) : null),
    [lnurlPayData],
  );
  const amountFieldBalance = amountEntry.converted
    ? amountEntry.formatBalanceForEntryUnit(assetBalance)
    : formattedBalance;
  const selectableAssets = useMemo(
    () =>
      allAssets.filter((asset) =>
        addressType === "arkade"
          ? asset.asset_id === BTC_ASSET_ID || asset.accountId === "ARKADE"
          : addressType === "spark"
            ? asset.asset_id === BTC_ASSET_ID || asset.protocol === "SPARK"
            : addressType === "liquid"
              ? // BTC (routes to L-BTC via the Liquid rail) + Liquid assets. The
                // L-BTC policy-asset row is excluded — it's already represented
                // by the unified BTC entry, like on the dashboard.
                asset.asset_id === BTC_ASSET_ID ||
                (asset.protocol === "LIQUID" && asset.layer !== "BTC_LIQUID")
              : isRgbWithdrawAsset(asset),
      ),
    [addressType, allAssets],
  );
  const withdrawAssetOptions = useMemo<AssetSelectorOption[]>(
    () =>
      selectableAssets.map((asset) => ({
        id: asset.asset_id,
        ticker: asset.ticker,
        name: asset.name,
        icon: asset.icon,
        network: getWithdrawAssetNetwork(asset),
      })),
    [selectableAssets],
  );
  const networkLabel = ownArkadeBoarding
    ? t("walletUx.ownArkadeBoarding")
    : getWithdrawNetworkLabel({ addressType, selectedAssetId });

  // An L-BTC send to a confidential Liquid address can drain the account: every
  // input goes to the recipient and the fee comes out of what they receive, so
  // Max is the whole balance. An explicit recipient has no blinded output for
  // lwk to blind, so it keeps the fee reserve. Every other route keeps back the
  // network/routing fee it pays from the same balance, or it would fail by
  // ~the fee.
  const liquidDrainable =
    addressType === "liquid" &&
    selectedAssetId === BTC_ASSET_ID &&
    isLiquidConfidentialAddress(resolvedDestination || destination);
  const maxSendableRaw = withdrawMaxSendableRaw({
    assetId: selectedAssetId,
    addressType,
    routeAccount: lightningNwcSelected ? undefined : activeRouteAccount,
    balanceRaw: assetBalance,
    feeRateSatPerVb: effectiveFeeRateSatPerVb,
    liquidDrainable,
  });
  const amountOverMax = getWithdrawAmountOverMax({
    enteredRaw: parseDisplayAmount(amount, getAssetPrecisionForId(allAssets, selectedAssetId)),
    amountEnterable: isWithdrawAmountEnterable({
      addressType,
      decodedLnInvoice,
      decodedRgbInvoice,
    }),
    balanceRaw: assetBalance,
    maxSendableRaw,
  });

  const arkadeKind = lightningNwcSelected
    ? null
    : arkadeSendKind({ addressType, routeAccount: activeRouteAccount, assetId: selectedAssetId });
  const arkadeOffboardFeeSat = arkadeKind === "offboard" ? arkadeTerms.offboardFeeSat : undefined;
  const [sparkLightningFeeSat, setSparkLightningFeeSat] = useState<number | null>(null);
  const sparkLightningInvoice = useMemo(() => {
    if (addressType !== "lightning" || lightningNwcSelected || activeRouteAccount !== "SPARK") {
      return null;
    }
    const raw = (resolvedDestination || destination).trim().replace(/^lightning:/i, "");
    return /^ln[a-z0-9]+$/i.test(raw) ? raw : null;
  }, [addressType, lightningNwcSelected, activeRouteAccount, resolvedDestination, destination]);
  const sparkLightningAmountlessSats =
    decodedLnInvoice &&
    !(decodedLnInvoice.amountMsat && decodedLnInvoice.amountMsat > 0) &&
    enteredAmount > 0
      ? enteredAmount
      : undefined;

  useEffect(() => {
    if (!sparkLightningInvoice) {
      setSparkLightningFeeSat(null);
      return;
    }
    let cancelled = false;
    setSparkLightningFeeSat(null);
    backgroundApi
      .estimateSparkLightningFee(sparkLightningInvoice, sparkLightningAmountlessSats)
      .then((res) => {
        if (!cancelled) setSparkLightningFeeSat(res?.feeSat ?? null);
      })
      .catch(() => {
        if (!cancelled) setSparkLightningFeeSat(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sparkLightningInvoice, sparkLightningAmountlessSats]);
  const arkadeAmountIssue = getArkadeAmountIssue({
    kind: arkadeKind,
    amountSat: enteredAmount,
    dustSat: arkadeDustSat(arkadeTerms.dustSat),
    offboardFeeSat: arkadeOffboardFeeSat,
  });

  // The max sendable, in the unit the amount field is showing.
  const maxSendableLabel = amountEntry.converted
    ? `${amountEntry.formatBalanceForEntryUnit(maxSendableRaw)} ${amountEntry.selectedUnit}`
    : `${formatRawAmount(maxSendableRaw, getAssetPrecisionForId(allAssets, selectedAssetId))} ${
        withdrawBalanceUnitLabel(selectedAssetId, selectedAsset?.ticker) ?? ""
      }`.trim();

  const canSubmit = useMemo(() => {
    if (!destination) return false;
    if (addressType === "unknown" || addressType === "invalid") return false;
    if (isDecoding || isResolvingLnurl) return false;
    if (lockedAssetError) return false;
    if (isWithdrawBlockedByBalance(effectiveValidationError, emptyAccountNotice)) return false;
    if (isBlockingWithdrawValidationError(destinationError)) return false;
    if (missingSendRoute) return false;
    // A transfer whose outcome is unresolved may already be on the network.
    if (outcomeUnresolved) return false;
    if (isConfirming) return false;
    if (arkadeIntentsBlockedReason) return false;
    if (makerSubmarineBlockedReason) return false;
    if (amountOverMax?.blocking) return false;
    if (arkadeAmountIssue) return false;

    if (
      addressType === "bitcoin" ||
      addressType === "spark" ||
      addressType === "arkade" ||
      addressType === "liquid"
    ) {
      return enteredAmount > 0;
    }

    if (addressType === "rgb" && !decodedRgbInvoice?.assignment?.value) {
      return enteredAmount > 0;
    }

    if (
      addressType === "lightning" &&
      !decodedLnInvoice?.amount &&
      !decodedLnInvoice?.asset_amount
    ) {
      return enteredAmount > 0;
    }

    if (addressType === "lightning-address" || addressType === "lnurl-pay") {
      return enteredAmount > 0 && Boolean(lnurlPayData);
    }

    return true;
  }, [
    lockedAssetError,
    destination,
    addressType,
    isDecoding,
    isResolvingLnurl,
    effectiveValidationError,
    destinationError,
    missingSendRoute,
    emptyAccountNotice,
    outcomeUnresolved,
    isConfirming,
    arkadeIntentsBlockedReason,
    makerSubmarineBlockedReason,
    amountOverMax,
    arkadeAmountIssue,
    enteredAmount,
    decodedRgbInvoice,
    decodedLnInvoice,
    lnurlPayData,
  ]);

  const reviewBlockedReason = canSubmit
    ? null
    : outcomeUnresolved
      ? t("walletUx.pendingPayment")
      : isConfirming
        ? t("walletUx.sendingPayment")
        : !destination.trim()
          ? null
          : isDecoding || isResolvingLnurl
            ? t("walletUx.checkingDestination")
            : lnurlUnreachable || lockedAssetError
              ? null
              : effectiveValidationError?.startsWith("Error:") ||
                  isBlockingWithdrawValidationError(destinationError)
                ? effectiveValidationError
                : emptyAccountNotice
                  ? null
                  : addressType === "unknown" || addressType === "invalid"
                    ? t("walletUx.checkDestination")
                    : amountOverMax?.blocking
                      ? null
                      : arkadeAmountIssue
                        ? arkadeAmountIssueMessage(arkadeAmountIssue, t)
                        : arkadeIntentsBlockedReason
                          ? arkadeIntentsBlockedReason
                          : makerSubmarineBlockedReason
                            ? makerSubmarineBlockedReason
                            : missingSendRoute
                              ? t("walletUx.noSendRoute")
                              : enteredAmount <= 0
                                ? t("walletUx.enterAmount")
                                : (addressType === "lightning-address" ||
                                      addressType === "lnurl-pay") &&
                                    !lnurlPayData
                                  ? null
                                  : t("walletUx.checkingDestination");

  const handleReviewPayment = useCallback(async () => {
    if (!canSubmit) return;
    if (!isExecutableWithdrawAddressType(addressType)) return;

    const precision = getAssetPrecisionForId(allAssets, selectedAssetId);
    const enteredAssetAmountRaw = parseDisplayAmount(amount, precision);
    const reviewIssue = validateWithdrawReview({
      validationError: effectiveValidationError,
      addressType,
      enteredAssetAmountRaw,
      enteredBtcAmountSats: selectedAssetId === BTC_ASSET_ID ? enteredAssetAmountRaw : undefined,
      selectedAssetId,
      assetBalance,
      route: lightningNwcSelected ? null : selectedRouteSummary,
      decodedLnInvoice,
      maxRgbLightningCapacityMsat: maxLightningCapacity,
      maxAssetCapacities,
      // The L-BTC that pays a Liquid send's fee, whatever asset is sent.
      liquidFee:
        addressType === "liquid"
          ? {
              spendableLbtcSat: spendableBalancesSats.LIQUID,
              feeSat: estimatedFee,
            }
          : null,
      liquidSendMax,
      rgbInvoiceExpiresAt: decodedRgbInvoice?.expiration_timestamp,
      arkade: { dustSat: arkadeTerms.dustSat, offboardFeeSat: arkadeOffboardFeeSat },
      formatAvailableBalance: (rawAmount) => formatRawAmount(rawAmount, precision),
      t,
    });

    if (reviewIssue) {
      toast({
        title: reviewIssue.title,
        description: reviewIssue.description,
        variant: "destructive",
      });
      return;
    }

    if (
      !lightningNwcSelected &&
      activeRouteAccountState &&
      wasNetworkRecentlyChanged(activeRouteAccountState.networkChangedAt)
    ) {
      const confirmed = await confirmAction(
        `The ${ACCOUNT_META[activeRouteAccountState.id].title} account was recently switched to ${getAccountNetworkLabel(activeRouteAccountState.network)}. Double-check the destination before sending.`,
      );
      if (!confirmed) return;
    }

    setShowConfirmation(true);
  }, [
    canSubmit,
    addressType,
    allAssets,
    selectedAssetId,
    effectiveValidationError,
    amount,
    assetBalance,
    selectedRouteSummary,
    decodedLnInvoice,
    decodedRgbInvoice,
    maxLightningCapacity,
    maxAssetCapacities,
    spendableBalancesSats.LIQUID,
    estimatedFee,
    liquidSendMax,
    arkadeTerms.dustSat,
    arkadeOffboardFeeSat,
    toast,
    t,
    activeRouteAccountState,
    lightningNwcSelected,
    setShowConfirmation,
  ]);

  // =========================================================================
  // Amount handling
  // =========================================================================

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = applyAmountFieldEdit(e.target, e.target.value, {
      previous: amount,
      precision: getAssetPrecisionForId(allAssets, selectedAssetId),
      allowGrouping: selectedAssetId === BTC_ASSET_ID,
      inputType: (e.nativeEvent as InputEvent).inputType,
    });
    setAmount(next);
    setLiquidSendMax(false);
  };

  const handleSetMax = () => {
    if (assetBalance <= 0) return;
    const precision = getAssetPrecisionForId(allAssets, selectedAssetId);
    setLiquidSendMax(liquidDrainable);
    setAmount(formatRawAmount(maxSendableRaw, precision));
  };

  // The live BTC balance a route spends for this send type: an on-chain Bitcoin
  // send from the RGB account spends the on-chain BTC balance, NOT the Lightning
  // outbound that `spendableBalancesSats.RGB` holds. RGB_L1 is on-chain-only.
  // Everything else (Lightning routes, Spark, Arkade) uses the picker's
  // per-route spendable.
  const routeBalanceSatFor = useCallback(
    (account: AccountId): number | undefined =>
      addressType === "bitcoin" && (account === "RGB" || account === "RGB_L1")
        ? getOnchainBalance(btcBalanceRgb.data).confirmedSat
        : spendableBalancesSats[account],
    [addressType, btcBalanceRgb.data, spendableBalancesSats],
  );

  // An empty account is only a dead end when no other account can pay this
  // destination; otherwise the notice offers the funded one.
  const fundedAlternativeRoute =
    emptyAccountNotice && selectedAssetId === BTC_ASSET_ID && !lightningNwcSelected
      ? findFundedAlternativeRoute({
          routes: resolvedRoutes.routes.filter(
            (route) => route.method !== "maker_submarine" || makerSubmarine.available,
          ),
          activeAccount: activeRouteAccount,
          balanceSatFor: routeBalanceSatFor,
          networkFor: (account) => accounts[account]?.network,
        })
      : null;

  // =========================================================================
  // BTC available-balance — track the live route balance
  // =========================================================================

  // Drive the BTC balance straight from the same live, polled per-route
  // spendable value the route picker shows (`spendableBalancesSats`). The old
  // one-shot `fetchBalance` raced the rgb-lib sync: it read 0 before the L1
  // wallet synced and never re-ran, so the form showed "0 BTC / zero balance"
  // while the route already reported funds (e.g. 53,000 sats). Deriving from the
  // polled source keeps the two consistent and clears the stale error once the
  // balance lands. RGB-asset (non-BTC) balances still use `fetchBalance`.
  // The empty-account notice is re-derived once each decode settles.
  useEffect(() => {
    if (selectedAssetId !== BTC_ASSET_ID) return;
    const applyLive = (live: number) => {
      setAssetBalance(live);
      if (live > 0) {
        setAccountEmpty(false);
        setValidationError(clearWithdrawBalanceValidationError);
      } else if (
        !isDecoding &&
        addressType !== "unknown" &&
        addressType !== "invalid" &&
        addressType !== "crosschain"
      ) {
        setAccountEmpty(true);
      }
    };
    if (lightningNwcSelected) {
      if (lightningNwcSpendableSats !== undefined) applyLive(lightningNwcSpendableSats);
      return;
    }
    if (!activeRouteAccount) return;
    const live = routeBalanceSatFor(activeRouteAccount);
    if (live === undefined) return;
    applyLive(live);
  }, [
    selectedAssetId,
    addressType,
    isDecoding,
    activeRouteAccount,
    lightningNwcSelected,
    lightningNwcSpendableSats,
    routeBalanceSatFor,
    setValidationError,
  ]);

  // =========================================================================
  // SUCCESS SCREEN
  // =========================================================================

  if (paymentStatus === "failed" && validationError) {
    const mapped = mapPaymentError(validationError);
    if (mapped.kind === "no_route") {
      const failedAmt = Number(amount) || displayAmount || 0;
      return (
        <PaymentNoRouteError
          copy={mapped}
          layer={
            (routeAccountLabel?.toUpperCase().includes("ARK")
              ? "ARKADE"
              : routeAccountLabel?.toUpperCase().includes("LIGHT") ||
                  routeAccountLabel?.toUpperCase().includes("LN")
                ? "LIGHTNING"
                : "SPARK") as SendLayer
          }
          networkLabel={networkLabel || undefined}
          failedAmountSats={failedAmt || undefined}
          suggestedAmountSats={failedAmt ? Math.max(1, Math.floor(failedAmt / 2)) : undefined}
          onClose={() => {
            handleReset();
            setCurrentView("dashboard");
          }}
          onRetry={() => {
            handleReset();
          }}
        />
      );
    }
  }

  if (paymentStatus === "swap-funded" && fundedSwapId) {
    // Funding only locks the sats: the swap screen follows the solver until
    // the invoice is paid or the lockup is refundable.
    return (
      <ArkadeIntentsSwapDetail
        swapId={fundedSwapId}
        onBack={() => {
          handleReset();
          setCurrentView("dashboard");
        }}
      />
    );
  }

  if (paymentStatus === "confirmed" && showConfirmation) {
    if (addressType === "rgb") {
      return (
        <RgbSendStatus
          displayAmount={displayAmount}
          selectedAssetId={selectedAssetId}
          selectedAsset={selectedAsset}
          destination={resolvedDestination || destination}
          networkLabel={networkLabel}
          expiresAt={decodedRgbInvoice?.expiration_timestamp ?? null}
          txResult={
            txResult as {
              paymentHash?: string;
              payment_hash?: string;
              txid?: string;
              batch_transfer_idx?: number | string;
            } | null
          }
          onClose={() => {
            handleReset();
            setCurrentView("dashboard");
          }}
          onGoToActivity={() => {
            handleReset();
            setCurrentView("activity-list");
          }}
        />
      );
    }
    return (
      <WithdrawSuccess
        displayAmount={displayAmount}
        selectedAssetId={selectedAssetId}
        selectedAsset={selectedAsset}
        txResult={txResult as { paymentHash?: string; payment_hash?: string; txid?: string } | null}
        handleReset={handleReset}
        onDone={() => setCurrentView("dashboard")}
      />
    );
  }

  // =========================================================================
  // CONFIRMATION SCREEN
  // =========================================================================

  if (showConfirmation) {
    const arkadeIntentsReview =
      arkadeLightningRoute && arkadeIntentsQuote
        ? arkadeIntentsReviewAmounts(
            arkadeIntentsQuote,
            arkadeIntentsSolverLabel(t, arkadeIntentsQuote, arkadeIntentsSolver),
          )
        : null;
    const makerSubmarineReview =
      makerSubmarineRoute && makerSubmarine.estimate
        ? {
            displayAmount: makerSubmarine.estimate.invoiceSat,
            amount: String(makerSubmarine.estimate.invoiceSat),
            estimatedFee: makerSubmarine.estimate.feeSat,
            // The maker's terms, not its quote: the lockup may come in lower,
            // and the on-chain fee is on top.
            feeIsExact: false,
            feeRate: "KaleidoSwap maker",
          }
        : null;
    const swapReview = arkadeIntentsReview ?? makerSubmarineReview;
    const reviewFee: SendReviewFee = swapReview
      ? swapReview.estimatedFee > 0
        ? {
            kind: "amount",
            feeSat: swapReview.estimatedFee,
            exact: swapReview.feeIsExact,
            deducted: false,
            ...(makerSubmarineReview && swapReview === makerSubmarineReview
              ? { partnerFeeSat: makerSubmarine.estimate?.partnerFeeSat }
              : {}),
          }
        : { kind: "hidden" }
      : resolveSendReviewFee({
          addressType,
          routeAccount: lightningNwcSelected ? undefined : activeRouteAccount,
          assetId: selectedAssetId,
          estimatedFeeSat: estimatedFee,
          arkadeOffboardFeeSat,
          sparkLightningFeeSat,
          liquidDrain: liquidSendMax,
        });
    const reviewLabels = {
      recipientReceives: t("walletUx.recipientReceives"),
      estimatedNetworkFee: arkadeIntentsReview
        ? t("walletUx.arkadeLightningSolverFee")
        : makerSubmarineReview
          ? "Swap fee"
          : arkadeKind === "offboard"
            ? t("walletUx.arkadeExitFee")
            : t("walletUx.estimatedNetworkFee"),
      totalDeducted: t("walletUx.totalDeducted"),
    };
    return (
      <>
        {addressType === "rgb" ? (
          <RgbSendReview
            isConfirming={isConfirming}
            isPollingStatus={isPollingStatus}
            onBack={() => setShowConfirmation(false)}
            displayAmount={swapReview?.displayAmount ?? displayAmount}
            selectedAssetId={selectedAssetId}
            selectedAsset={selectedAsset}
            destination={resolvedDestination || destination}
            networkLabel={networkLabel}
            estimatedFee={rgbExactFee ?? swapReview?.estimatedFee ?? estimatedFee}
            feeIsExact={rgbExactFee !== null || (swapReview?.feeIsExact ?? false)}
            feeRate={String(swapReview?.feeRate ?? reviewFeeRateLabel)}
            decodedRgbInvoice={decodedRgbInvoice}
            witnessAmountSat={witnessAmountSat}
            reviewLabels={reviewLabels}
            invoiceRefusal={rgbInvoiceRefusal}
            shortfall={rgbSendShortfall}
            onSelectFeeRate={(nextRate) => {
              setFeeRateMode("custom");
              setCustomFeeRate(String(nextRate));
            }}
            onCreateUtxo={(recommendedSizeSat) => {
              setReviewCreateUtxoSize(recommendedSizeSat);
              setReviewCreateUtxosOpen(true);
            }}
            onDepositBtc={() => {
              setDepositPreSelectedAssetId(BTC_ASSET_ID);
              setCurrentView("deposit");
            }}
            onConfirm={handleConfirmSend}
          />
        ) : (
          <SendReview
            isConfirming={isConfirming}
            isPollingStatus={isPollingStatus}
            onBack={() => setShowConfirmation(false)}
            displayAmount={swapReview?.displayAmount ?? displayAmount}
            amount={swapReview?.amount ?? amount}
            selectedAssetId={selectedAssetId}
            selectedAsset={selectedAsset}
            destination={resolvedDestination || destination}
            networkLabel={networkLabel}
            networkIcon={withdrawNetworkIcon(addressType)}
            routeAccount={routeAccountLabel}
            fee={reviewFee}
            feeRate={swapReview?.feeRate ?? reviewFeeRateLabel}
            tokenId={
              selectedAssetId !== BTC_ASSET_ID &&
              (addressType === "spark" || addressType === "arkade")
                ? selectedAssetId
                : undefined
            }
            reviewLabels={reviewLabels}
            onConfirm={handleConfirmSend}
          />
        )}
        <CreateRgbUtxosModal
          open={showCreateUtxosModal || reviewCreateUtxosOpen}
          onClose={() => {
            closeCreateUtxosModal();
            setReviewCreateUtxosOpen(false);
            setReviewCreateUtxoSize(undefined);
          }}
          onCreated={() => {
            closeCreateUtxosModal();
            setReviewCreateUtxosOpen(false);
            setReviewCreateUtxoSize(undefined);
            setRgbPreviewNonce((n) => n + 1);
            toast({
              title: "UTXOs created",
              description: "Review the transfer and confirm to send.",
            });
          }}
          initialNumUtxos={reviewCreateUtxoSize ? 1 : undefined}
          initialUtxoSize={reviewCreateUtxoSize}
          errorMessage={
            reviewCreateUtxoSize
              ? `Create a ${reviewCreateUtxoSize.toLocaleString()} sat colorable UTXO to cover the network fee for this RGB send.`
              : "This RGB transfer needs a spare colorable UTXO to hold the change. Create one to continue."
          }
          purpose="send"
        />
      </>
    );
  }

  // =========================================================================
  // MAIN FORM
  // =========================================================================

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader
        title={
          lockedAsset ? t("walletUx.sendAsset", { ticker: lockedAsset.ticker }) : t("walletUx.send")
        }
        onBack={() => goBack(lockedAsset ? "asset-detail" : "dashboard")}
        right={
          addressType === "rgb" || resolvedSendLayer ? (
            addressType === "rgb" ? (
              <span className="flex items-center gap-1 text-xs">
                <RgbNetworkIcon className="size-4" alt="" />
                RGB on-chain
              </span>
            ) : (
              <ActiveLayerPill
                layer={resolvedSendLayer!}
                networkLabel={networkLabel || undefined}
              />
            )
          ) : undefined
        }
      />

      <ScrollArea className="flex-1" viewportClassName="px-5 pt-5 pb-6">
        <main className="space-y-6">
          {/* ---- Destination Input ----
               Wrapper catches a pasted IMAGE (Ctrl+V of a QR screenshot) and
               decodes it to the destination. Non-image pastes fall through to
               the input's normal text handling. */}
          <div
            onPaste={async (e) => {
              const imageItem = Array.from(e.clipboardData?.items ?? []).find((it) =>
                it.type.startsWith("image/"),
              );
              if (!imageItem) return;
              e.preventDefault();
              const file = imageItem.getAsFile();
              if (!file) return;
              const decoded = await decodeQrFromImage(file);
              if (decoded) {
                setDestination(decoded);
                toast({ title: "QR code scanned", description: "Address filled from the image." });
              } else {
                toast({
                  title: "No QR code found",
                  description: "Couldn't read a QR code from that image.",
                  variant: "destructive",
                });
              }
            }}
          >
            <WithdrawDestinationInput
              destination={destination}
              setDestination={setDestination}
              addressType={destinationInputAddressType as WithdrawAddressType}
              detectedNetworkLabel={getWithdrawNetworkLabel({ addressType, selectedAssetId })}
              isDecoding={isDecoding}
              isResolvingLnurl={isResolvingLnurl}
              handlePaste={handlePaste}
              handleReset={handleReset}
            />
          </div>

          {lockedAssetError ? (
            <div data-testid="withdraw-locked-asset-error" role="alert">
              <InfoPanel tone="danger" icon="error">
                <p>{lockedAssetError}</p>
                <p className="mt-1">{lockedAssetFormats(lockedAsset?.accountId)}</p>
              </InfoPanel>
            </div>
          ) : addressType === "crosschain" && crossChain ? (
            <CrossChainWithdrawPanel
              address={crossChain.address}
              family={crossChain.family}
              onDone={() => setCurrentView("dashboard")}
            />
          ) : (
            <>
              {/* Supported-destinations hint — shown before a destination is
                  recognised: advertises every format the wallet accepts,
                  including auto-detected cross-chain stablecoin routes. */}
              {(addressType === "unknown" || addressType === "invalid") &&
                (lockedAsset ? (
                  <div
                    data-testid="withdraw-locked-asset"
                    className="space-y-1 rounded-2xl bg-card/70 p-4"
                  >
                    <p className="text-xs text-white/50">
                      {t("walletUx.sendAssetHint", { ticker: lockedAsset.ticker })}
                    </p>
                    <p className="text-sm font-medium text-foreground">
                      {lockedAssetFormats(lockedAsset.accountId)}
                    </p>
                  </div>
                ) : (
                  <WithdrawDestinationsHint />
                ))}

              {/* ---- Unreachable Lightning address / LNURL ----
                   The address is well-formed; its service did not answer. */}
              {lnurlUnreachable && !isResolvingLnurl && (
                <div id="withdraw-lnurl-unreachable" role="status">
                  <InfoPanel
                    tone="warning"
                    icon="warning"
                    title={t("walletUx.lnurlUnreachable", { host: lnurlUnreachable.host })}
                  >
                    <p>
                      {lnurlUnreachable.status !== undefined
                        ? t("walletUx.lnurlUnreachableStatus", {
                            host: lnurlUnreachable.host,
                            status: lnurlUnreachable.status,
                          })
                        : t("walletUx.lnurlUnreachableNetwork")}
                    </p>
                    <Button
                      variant="link"
                      size="sm"
                      className="mt-1 h-auto px-0"
                      data-testid="withdraw-lnurl-retry"
                      onClick={retryLnurlResolution}
                    >
                      <Icon name="refresh" />
                      {t("paymentsUx.retry")}
                    </Button>
                  </InfoPanel>
                </div>
              )}

              {/* ---- Validation Error ---- */}
              {effectiveValidationError && reviewBlockedReason !== effectiveValidationError && (
                <div
                  className={`p-3 rounded-xl text-xs ${
                    effectiveValidationError.startsWith("Error:")
                      ? "bg-danger/10 text-danger"
                      : effectiveValidationError.startsWith("Warning:")
                        ? "bg-warning/10 text-warning"
                        : "bg-danger/10 text-danger"
                  }`}
                >
                  {effectiveValidationError}
                </div>
              )}

              {/* ---- BIP21 payment method picker ---- */}
              {bip21Options && bip21Options.length > 1 && (
                <Bip21PaymentPicker options={bip21Options} onSelect={selectBip21Option} />
              )}

              {/* ---- Invoice / Balance Info ---- */}
              {/* Lightning is suppressed here — decoded invoice details surface via inline feedback elsewhere. */}
              {addressType !== "lightning" && (
                <WithdrawInvoiceInfo
                  addressType={uiAddressType}
                  decodedLnInvoice={decodedLnInvoice}
                  decodedRgbInvoice={decodedRgbInvoice}
                  allAssets={allAssets}
                  selectedAssetId={selectedAssetId}
                  selectedAssetTicker={withdrawBalanceUnitLabel(
                    selectedAssetId,
                    selectedAsset?.ticker,
                  )}
                  assetBalance={assetBalance}
                  maxLightningCapacity={maxLightningCapacity}
                />
              )}

              {addressType === "rgb" && (
                <RgbSpendability
                  assetId={selectedAssetId}
                  precision={selectedAsset?.precision}
                  ticker={selectedAsset?.ticker}
                />
              )}
              {/* RGB-over-Lightning invoice: the shared invoice-info card is
                  suppressed for the lightning address type, so surface the BTC leg
                  alongside the asset amount here (otherwise only the asset amount
                  is visible before paying). */}
              {addressType === "lightning" && decodedLnInvoice?.asset_id && (
                <RgbLnPaymentInfo decodedLnInvoice={decodedLnInvoice} allAssets={allAssets} />
              )}

              {/* ---- Asset Selector ---- */}
              {!lockedAsset &&
                ((addressType === "rgb" &&
                  !decodedRgbInvoice?.asset_id &&
                  selectableAssets.length > 0) ||
                  (addressType === "arkade" &&
                    allAssets.filter((a) => a.asset_id === BTC_ASSET_ID || a.accountId === "ARKADE")
                      .length > 1) ||
                  (addressType === "spark" &&
                    allAssets.filter((a) => a.asset_id === BTC_ASSET_ID || a.protocol === "SPARK")
                      .length > 1) ||
                  (addressType === "liquid" && selectableAssets.length > 1)) && (
                  <AssetSelector
                    label={
                      addressType === "arkade"
                        ? "Select Arkade Balance"
                        : addressType === "spark"
                          ? "Select Spark Asset"
                          : addressType === "liquid"
                            ? "Select Liquid Asset"
                            : "Select Asset to Send"
                    }
                    selectedTicker={selectedAsset?.ticker ?? ""}
                    selectedId={selectedAssetId}
                    options={withdrawAssetOptions}
                    onOpenPanelHeightChange={setSelectorBottomSpacer}
                    onChange={(assetId) => {
                      setSelectedAssetId(assetId);
                      fetchBalance(
                        assetId,
                        "spendable",
                        addressType === "spark"
                          ? "SPARK"
                          : addressType === "arkade"
                            ? "ARKADE"
                            : addressType === "liquid"
                              ? "LIQUID"
                              : undefined,
                      );
                    }}
                  />
                )}

              {/* ---- Amount / Fee / Witness / Donation ---- */}
              <WithdrawAmountInput
                addressType={uiAddressType}
                amount={amountFieldValue}
                handleAmountChange={
                  amountEntry.converted ? amountEntry.handleDraftChange : handleAmountChange
                }
                handleSetMax={handleSetMax}
                // The component derives the field's unit label from these two,
                // so fiat entry rides the ticker slot rather than needing a new
                // prop: the id only has to miss the "BTC" branch.
                selectedAssetId={amountEntry.converted ? "__fiat__" : selectedAssetId}
                selectedAssetTicker={
                  amountEntry.converted ? amountEntry.selectedUnit : selectedAsset?.ticker
                }
                unitSlot={
                  amountEntry.available || amountOverMax ? (
                    <div className="flex w-full min-w-0 flex-col gap-1">
                      {amountEntry.available ? (
                        <div className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-0.5">
                          <AmountUnitSelector
                            options={amountEntry.unitOptions}
                            selectedUnit={amountEntry.selectedUnit}
                            onSelect={amountEntry.selectUnit}
                          />
                          <AmountConversionHint
                            hint={amountEntry.conversionHint}
                            onToggle={amountEntry.toggleCounterpart}
                          />
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          {withdrawBalanceUnitLabel(selectedAssetId, selectedAsset?.ticker) ??
                            "units"}
                        </p>
                      )}
                      {amountOverMax && (
                        <p
                          id="withdraw-amount-over-max"
                          role="alert"
                          data-testid="withdraw-amount-over-max"
                          className={`flex flex-wrap items-center gap-x-2 text-xs ${
                            amountOverMax.blocking ? "text-danger" : "text-warning"
                          }`}
                        >
                          {amountOverMax.blocking
                            ? t("walletUx.amountOverMax", { max: maxSendableLabel })
                            : t("walletUx.amountNearMax", { max: maxSendableLabel })}
                          <button
                            type="button"
                            className="font-bold uppercase tracking-wider text-primary hover:underline"
                            onClick={handleSetMax}
                          >
                            {t("walletUx.useMax")}
                          </button>
                        </p>
                      )}
                    </div>
                  ) : undefined
                }
                assetBalance={assetBalance}
                formattedBalance={amountFieldBalance}
                decodedLnInvoice={decodedLnInvoice}
                decodedRgbInvoice={decodedRgbInvoice}
                lnurlPayData={lnurlPayDisplay}
                witnessAmountSat={witnessAmountSat}
                setWitnessAmountSat={setWitnessAmountSat}
                feeRate={feeRate}
                setFeeRate={setFeeRate}
                feeRates={feeRates}
                feeRateMode={feeRateMode}
                setFeeRateMode={setFeeRateMode}
                customFeeRate={customFeeRate}
                setCustomFeeRate={setCustomFeeRate}
                effectiveFeeRateSatPerVb={effectiveFeeRateSatPerVb}
                estimatedFee={estimatedFee}
                donation={donation}
                setDonation={setDonation}
              />

              {/* ---- Route Selection ---- */}
              {selectedAssetId === BTC_ASSET_ID &&
                (availableRouteAccounts.length > 0 || lightningNwcRouteAvailable) && (
                  <div className="space-y-2">
                    {availableRouteAccounts.length > 0 && (
                      <WithdrawRouteSelector
                        routes={resolvedRoutes.routes
                          .filter(
                            (route) =>
                              route.method !== "maker_submarine" || makerSubmarine.available,
                          )
                          .map((route) => ({
                            account: route.account,
                            method: route.method,
                            summary: route.summary,
                            accountTitle: ACCOUNT_META[route.account].title,
                            methodLabel: METHOD_META[route.method].label,
                            feeHint: route.feeHint ?? METHOD_META[route.method].feeHint,
                            disabled:
                              route.disabled ||
                              (route.method === "maker_submarine" && Boolean(makerSubmarineReason)),
                            disabledReason:
                              route.disabledReason ??
                              (route.method === "maker_submarine"
                                ? (makerSubmarineReason ?? undefined)
                                : undefined),
                            // Per-account logo so the user can tell at a glance which
                            // wallet they're spending from.
                            accountIcon: getRouteAccountIcon(route.account),
                            // Pre-formatted spendable balance shown below the protocol name.
                            balanceLabel: formatRouteBalanceLabel(
                              routeBalancesSats[route.account],
                              btcFormatFor(accounts[route.account].network).format,
                            ),
                            // Protocol-tinted selected state.
                            accentClassName:
                              route.account === "SPARK"
                                ? "bg-network-spark/15"
                                : route.account === "ARKADE"
                                  ? "bg-network-arkade/15"
                                  : route.account === "LIQUID"
                                    ? "bg-network-liquid/15"
                                    : "bg-network-rgb/15",
                          }))}
                        activeRouteAccount={lightningNwcSelected ? undefined : activeRouteAccount}
                        recommendedRouteAccount={recommendedRouteAccount}
                        selectedAccountTitle={
                          activeRouteAccount ? ACCOUNT_META[activeRouteAccount].title : undefined
                        }
                        selectedRouteSummary={null}
                        onRouteChange={(account) => {
                          userPickedRouteRef.current = true;
                          setLightningNwcSelected(false);
                          setWalletChoice(account);
                        }}
                      />
                    )}
                    {lightningNwcRouteAvailable && (
                      <button
                        type="button"
                        data-testid="withdraw-route-lightning"
                        disabled={lightningInsufficient}
                        onClick={() => {
                          userPickedRouteRef.current = true;
                          setLightningNwcSelected(true);
                        }}
                        className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition-all ${
                          lightningNwcSelected
                            ? "border-primary/30 bg-primary/10"
                            : "border-white/8 bg-card hover:border-white/20"
                        } ${lightningInsufficient ? "cursor-not-allowed opacity-45" : ""}`}
                      >
                        <span className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                          <Icon name="bolt" className="text-icon-lg" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-bold text-white">Lightning</span>
                          <span className="block text-xs text-muted-foreground">
                            External channel balance
                          </span>
                          {lightningNwcSpendableSats !== undefined && (
                            <span className="mt-0.5 block font-mono text-xxs text-white/45">
                              {formatLightningNwcBtc(lightningNwcSpendableSats)} avail.
                            </span>
                          )}
                          {lightningInsufficient && (
                            <span className="mt-1 block text-xxs text-danger">
                              Insufficient balance for this invoice
                            </span>
                          )}
                        </span>
                        {lightningNwcSelected && (
                          <Icon name="check_circle" className="text-icon-lg text-primary" />
                        )}
                      </button>
                    )}
                  </div>
                )}

              {/* ---- Empty account ----
                   Information next to the route, not an error: the destination
                   is fine, the paying account just has nothing to send yet. */}
              {emptyAccountNotice && (
                <div id="withdraw-empty-account-notice" role="status">
                  <InfoPanel tone="info" icon="info">
                    <p>
                      {emptyAccountNotice.accountLabel
                        ? t("walletUx.emptyAccountNotice", {
                            account: emptyAccountNotice.accountLabel,
                            asset: emptyAccountNotice.assetTicker,
                          })
                        : t("walletUx.emptyAccountNoticeNoRoute", {
                            asset: emptyAccountNotice.assetTicker,
                          })}
                    </p>
                    {fundedAlternativeRoute ? (
                      <Button
                        variant="link"
                        size="sm"
                        className="mt-1 h-auto px-0"
                        data-testid="withdraw-empty-account-switch-route"
                        onClick={() => {
                          userPickedRouteRef.current = true;
                          setLightningNwcSelected(false);
                          setWalletChoice(fundedAlternativeRoute.account);
                        }}
                      >
                        {t("walletUx.emptyAccountUseFunded", {
                          account: ACCOUNT_META[fundedAlternativeRoute.account].title,
                          balance: btcFormatFor(
                            accounts[fundedAlternativeRoute.account].network,
                          ).format(routeBalanceSatFor(fundedAlternativeRoute.account) ?? 0),
                        })}
                        <Icon name="arrow_forward" />
                      </Button>
                    ) : (
                      <Button
                        variant="link"
                        size="sm"
                        className="mt-1 h-auto px-0"
                        onClick={() => {
                          setDepositPreSelectedAssetId(selectedAssetId);
                          setCurrentView("deposit");
                        }}
                      >
                        {t("walletUx.emptyAccountReceive", {
                          asset: emptyAccountNotice.assetTicker,
                        })}
                        <Icon name="arrow_forward" />
                      </Button>
                    )}
                  </InfoPanel>
                </div>
              )}

              {/* ---- Arkade → Lightning quote ----
                   Shown once the destination resolved to the Intents corridor:
                   this is where Arkade gets picked, so the spread and the
                   solver are on screen before the review. */}
              {arkadeLightningRoute && arkadeIntentsQuote && (
                <div className="space-y-2" data-testid="withdraw-arkade-intents-quote">
                  <IntentsQuoteCard
                    quote={{
                      direction: "ark_to_ln",
                      amountSats: arkadeIntentsQuote.fundAmountSats,
                      balanceSats: spendableBalancesSats.ARKADE,
                      feeSats: arkadeIntentsQuote.feeSats,
                      netSats: arkadeIntentsQuote.invoiceAmountSats,
                      solverName: arkadeIntentsSolverLabel(
                        t,
                        arkadeIntentsQuote,
                        arkadeIntentsSolver,
                      ),
                      refundLocktime: arkadeIntentsQuote.refundLocktime,
                      canPay: false,
                    }}
                  />
                  <p className="px-1 text-xs font-semibold" data-testid="withdraw-intents-legs">
                    {t("arkadeLive.payFromArkReceiveOnLn", {
                      pay: formatSats(arkadeIntentsQuote.fundAmountSats),
                      receive: formatSats(arkadeIntentsQuote.invoiceAmountSats),
                    })}
                  </p>
                </div>
              )}

              {reviewBlockedReason && (
                <p
                  id="review-payment-help"
                  role={reviewBlockedReason === effectiveValidationError ? "alert" : "status"}
                  className={`mt-4 text-sm ${reviewBlockedReason === effectiveValidationError ? "text-danger" : "text-muted-foreground"}`}
                >
                  {reviewBlockedReason}
                </p>
              )}
              {/* ---- Submit Button ---- */}
              <Button
                variant="cta"
                size="cta"
                className="mt-4"
                onClick={handleReviewPayment}
                disabled={!canSubmit}
                aria-describedby={
                  reviewBlockedReason
                    ? "review-payment-help"
                    : amountOverMax
                      ? "withdraw-amount-over-max"
                      : lnurlUnreachable
                        ? "withdraw-lnurl-unreachable"
                        : emptyAccountNotice
                          ? "withdraw-empty-account-notice"
                          : undefined
                }
              >
                Review Payment
                <Icon name="arrow_forward" className="font-bold" />
              </Button>
              {selectorBottomSpacer > 0 && (
                <div aria-hidden style={{ height: selectorBottomSpacer }} />
              )}
            </>
          )}
        </main>
      </ScrollArea>
    </div>
  );
}

export function Withdraw() {
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  return (
    <ErrorBoundary onReset={() => setCurrentView("dashboard")}>
      <WithdrawInner />
    </ErrorBoundary>
  );
}

/** The destination network's mark, for the payment review. */
function withdrawNetworkIcon(addressType: string) {
  const className = "size-4";
  switch (addressType) {
    case "lightning":
    case "lightning-address":
    case "lnurl-pay":
      return <LightningNetworkIcon className={className} />;
    case "arkade":
      return <ArkadeNetworkIcon className={`${className} rounded-sm`} />;
    case "spark":
      return <SparkNetworkIcon className={className} />;
    case "rgb":
      return <RgbNetworkIcon className={className} />;
    case "bitcoin":
      return <OnchainNetworkIcon className={className} />;
    case "liquid":
      return <LiquidNetworkIcon className={className} />;
    default:
      return undefined;
  }
}
