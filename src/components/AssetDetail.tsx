import {
  getKnownAsset,
  isAdapterBtcAsset,
  isSameSparkToken,
  trustedAssetLogo,
  usdtRgbContractId,
} from "@/lib/assets/known-assets";
import { isLiquidPolicyAsset } from "@/lib/wallet/liquid-assets";
import { USDT_MAINNET_CAP, usdtMainnetCap } from "@/lib/wallet/rgb-mainnet";
import { getRgbL1BalanceBreakdown } from "@/lib/assets/rgb-balance";
import { Spinner } from "@/components/shared/spinner";
import { Skeleton } from "@/components/shared/skeleton";
import { rgbTransferPhase } from "@/lib/transfers/rgb-transfer-phase";
import { RgbAssetUtxos } from "./rgb/RgbAssetUtxos";
import { getAccountNetworkLabel } from "@/lib/wallet/networks";
import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { toEngineProtocol } from "@/lib/wallet/routing";
import { useWalletStore } from "@/store/wallet-store";
import { useNodeData, getOnchainBalance, getLightningBalance } from "@/hooks/use-node-data";
import { useNetworkBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { useCopy } from "@/hooks/use-copy";
import { useGracePeriod } from "@/hooks/use-grace-period";
import {
  AssetCard,
  AssetIcon,
  cn,
  Icon,
  LightningNetworkIcon,
  PageHeader,
  RgbNetworkIcon,
  ScrollArea,
  useToast,
} from "kaleido-ui";
import { colors } from "kaleido-ui/tokens";
import { OnchainIcon } from "./shared/OnchainIcon";
import { ArkadeOnboardBanner } from "./shared/ArkadeOnboardBanner";
import { ArkadeOrphanBanner } from "./shared/ArkadeOrphanBanner";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { buildSparkActivityFilter } from "@/protocols/spark/activity";
import {
  getAccountIdForProtocol,
  isCanonicalRgbAssetId,
  mapAssetViewToWalletAsset,
} from "@/lib/assets/utils";
import {
  normalizePaymentSummaryStatus,
  normalizeTransferSummaryStatus,
  normalizeUnifiedTransactionSummaryStatus,
} from "@/lib/transfers/status";
import { mapNodeTransactionMovement } from "@/lib/transfers/onchain-btc-movement";
import type { NodePayment, NodeTransaction } from "@/lib/runtime/background-api-protocol";
import { getTransferAmount } from "@/protocols/rgb/assignment";
import type { UnifiedTransaction } from "@/protocols/types/base";
import type { UnifiedAssetView } from "@/types/wallet";
import { hasSwapVenueForAssetProtocol } from "@/protocols/swap-venues";
import { formatAssetAmount } from "./activity/formatters";
import { useLightningNwcPortfolio } from "@/hooks/use-lightning-nwc-portfolio";
import { addExternalLightningSats } from "@/lib/portfolio/external-lightning";
import {
  btcHeadlineMode,
  lightningNodeNetwork,
  summarizeBtcHeadline,
} from "@/lib/portfolio/fiat-valuation";

// ─── Types ────────────────────────────────────────────────────────────────────

// Types + pure helpers live in ./asset-detail/ so this file can stay
// focused on data fetching + JSX. `renderActivityFilterIcon` below stays
// inline because it returns JSX coupled to SVG imports here.
import type {
  AssetActivityFilter,
  BtcActivityFilter,
  BtcActivityItem,
  RgbActivityItem,
} from "./asset-detail/types";
import {
  getRgbBalanceBreakdown,
  matchesAssetActivityFilter,
  matchesBtcActivityFilter,
} from "./asset-detail/helpers";
import { AssetActions } from "./asset-detail/AssetActions";
import {
  AssetBalanceBreakdown,
  type BalanceBreakdownRow,
} from "./asset-detail/AssetBalanceBreakdown";
import {
  findUsdtCounterparts,
  rescaleAmount,
  usdtBackingBalance,
} from "@/lib/assets/usdt-backings";
import { AssetDetailsCard } from "./asset-detail/AssetDetailsCard";
import { CollectibleCard } from "./asset-detail/CollectibleCard";
import { isRenderableRgbImage, useRgbMediaUrl } from "@/hooks/use-rgb-media";
import { AssetActivitySection } from "./asset-detail/AssetActivitySection";

function formatExactSwapAssetAmount(
  amount: string | number,
  precision: number,
  balanceVisible: boolean,
): string {
  if (!balanceVisible) return "••••••";
  if (typeof amount === "number" && !Number.isSafeInteger(amount)) {
    return "Amount unavailable";
  }
  if (typeof amount === "string" && !/^\d+$/.test(amount.trim())) {
    return "Amount unavailable";
  }
  return formatAssetAmount(amount, precision);
}

// ─── Component ────────────────────────────────────────────────────────────────

export function AssetDetail() {
  const { t } = useTranslation();
  const selectedAsset = useWalletStore((state) => state.selectedAsset);
  const assetInventory = useWalletStore((state) => state.assetInventory);
  const assetInventoryLoading = useWalletStore((state) => state.assetInventoryLoading);
  const balanceVisible = useWalletStore((state) => state.balanceVisible);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const goBack = useWalletStore((state) => state.goBack);
  const setSelectedAsset = useWalletStore((state) => state.setSelectedAsset);
  const setDepositPreSelectedAssetId = useWalletStore(
    (state) => state.setDepositPreSelectedAssetId,
  );
  const setWithdrawPreSelectedAssetId = useWalletStore(
    (state) => state.setWithdrawPreSelectedAssetId,
  );
  const accounts = useWalletStore((state) => state.accounts);
  const hiddenAssetIds = useWalletStore((state) => state.hiddenAssetIds);
  const setAssetHidden = useWalletStore((state) => state.setAssetHidden);
  // `isRgbConnected` = node-backed RGB_LN (Lightning payments/swaps/channels).
  // `isRgbAnyConnected` = either RGB backing (RGB_LN or node-less RGB_L1) — use
  // it for on-chain transfers/transactions and for deciding whether to show the
  // page at all, so L1-only RGB assets remain viewable.
  const isRgbConnected = accounts.RGB.connected;
  const isRgbL1Connected = accounts.RGB_L1.connected;
  const isRgbAnyConnected = isRgbConnected || isRgbL1Connected;
  const isSparkConnected = accounts.SPARK.connected;
  const isArkadeConnected = accounts.ARKADE.connected;
  const isLiquidConnected = accounts.LIQUID.connected;
  const anyConnected =
    isRgbAnyConnected || isSparkConnected || isArkadeConnected || isLiquidConnected;

  // Use unified data hook for multi-network BTC balances
  const { rgbNodeInfo, btcBalanceRgb, btcBalanceSpark, btcBalanceArkade, btcBalanceLiquid } =
    useNodeData({
      enabled: anyConnected,
      refreshInterval: 30_000,
    });
  const lightningNwc = useLightningNwcPortfolio({ refreshInterval: 30_000 });
  const refetchArkadeBalance = btcBalanceArkade.refetch;

  // Refresh Arkade balance immediately when the background reports new funds.
  useEffect(() => {
    if (!isArkadeConnected) return;
    const listener = (msg: { action?: string }) => {
      if (msg?.action === "ARKADE_BALANCE_CHANGED") void refetchArkadeBalance();
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      try {
        chrome.runtime.onMessage.removeListener(listener);
      } catch {
        /* ignore */
      }
    };
  }, [isArkadeConnected, refetchArkadeBalance]);

  const selectedAssetId = selectedAsset?.asset_id ?? null;
  const selectedAccountId = selectedAsset?.protocol
    ? getAccountIdForProtocol(selectedAsset.protocol)
    : null;
  const selectedAssetView = useMemo(
    () =>
      selectedAssetId
        ? (assetInventory.find(
            (asset) =>
              asset.asset_id === selectedAssetId &&
              (selectedAccountId ? asset.accountId === selectedAccountId : true),
          ) ?? null)
        : null,
    [assetInventory, selectedAssetId, selectedAccountId],
  );
  const isBitcoin = !selectedAssetId;
  const collectibleMedia = selectedAssetView?.collectible?.media;
  const collectibleMediaUrl = useRgbMediaUrl(collectibleMedia);
  // The asset card logo is an <img>, so a video collectible keeps the default logo there.
  const collectibleLogo = isRenderableRgbImage(collectibleMedia) ? collectibleMediaUrl : null;
  const btcFormatFor = useNetworkBitcoinFormat();
  const selectedAssetProtocol = selectedAssetView?.protocol ?? selectedAsset?.protocol ?? null;
  const selectedAssetAccount = selectedAssetView?.accountId ?? selectedAccountId;
  const selectedAssetNetwork = selectedAssetAccount
    ? accounts[selectedAssetAccount].network
    : undefined;
  const isRgbAsset =
    !isBitcoin && (selectedAssetAccount === "RGB" || selectedAssetAccount === "RGB_L1");
  const isRgbL1Asset = isRgbAsset && selectedAssetAccount === "RGB_L1";
  const rgbL1Network = useWalletStore((state) => state.accounts.RGB_L1.network);
  // The mainnet USDT amount is a recommendation the wallet can't enforce, so
  // holding more only earns a warning.
  const overMainnetUsdtCap = useMemo(() => {
    if (!isRgbL1Asset || rgbL1Network !== "mainnet") return false;
    if (!selectedAssetId || selectedAssetId !== usdtRgbContractId("mainnet")) return false;
    const view = selectedAssetView;
    if (!view) return false;
    return (
      usdtMainnetCap(Number(view.balance.total ?? 0), view.precision ?? 6).held > USDT_MAINNET_CAP
    );
  }, [isRgbL1Asset, rgbL1Network, selectedAssetId, selectedAssetView]);
  const isSparkAsset = !isBitcoin && selectedAssetAccount === "SPARK";
  const isArkadeAsset = !isBitcoin && selectedAssetAccount === "ARKADE";
  const isLiquidAsset = !isBitcoin && selectedAssetAccount === "LIQUID";
  // Swap is a provider-routed feature, not a native protocol-adapter
  // capability. Show the entry point when at least one venue can route the
  // selected asset/account family.
  const canSwap = isSparkAsset
    ? selectedAssetNetwork === "mainnet" &&
      getKnownAsset("SPARK", selectedAssetNetwork, selectedAssetId)?.ticker === "USDB"
    : hasSwapVenueForAssetProtocol(
        isBitcoin ? "BTC" : (selectedAssetProtocol ?? toEngineProtocol(selectedAssetAccount)),
      );
  const assetName = isBitcoin
    ? "Bitcoin"
    : selectedAssetView?.name || selectedAsset?.name || "Unknown Asset";
  const assetTicker = isBitcoin
    ? "BTC"
    : selectedAssetView?.ticker || selectedAsset?.ticker || "???";
  const precision =
    selectedAssetView?.precision ??
    selectedAsset?.precision ??
    (assetTicker.toUpperCase() === "BTC" ? 8 : 0);

  // ── BTC balances ──────────────────────────────────────────────────────────
  const onchainData = getOnchainBalance(btcBalanceRgb.data);
  const lightningData = getLightningBalance(rgbNodeInfo.data);
  const sparkData = getOnchainBalance(btcBalanceSpark.data);
  const arkadeData = getOnchainBalance(btcBalanceArkade.data);
  const liquidData = getOnchainBalance(btcBalanceLiquid.data);

  // rgb-lib's getBtcBalance() returns vanilla (freely spendable) sats only;
  // colored sats live on UTXOs carrying RGB allocations. Show confirmed amounts
  // as the primary value in every section, with any pending sats in small text.
  const btcOnchainVanilla = onchainData.confirmedSat;
  const [rgbBtcSplit, setRgbBtcSplit] = useState<{
    vanilla: number;
    vanillaPending: number;
    colored: number;
    coloredPending: number;
  } | null>(null);
  useEffect(() => {
    if (!isBitcoin || !isRgbAnyConnected) {
      setRgbBtcSplit(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const detailed = await backgroundApi.getRgbDetailedBalance();
        if (cancelled) return;
        const vanillaSettled = detailed.vanilla?.settled ?? 0;
        const vanillaFuture = detailed.vanilla?.future ?? vanillaSettled;
        const coloredSettled = detailed.colored?.settled ?? 0;
        const coloredFuture = detailed.colored?.future ?? coloredSettled;
        setRgbBtcSplit({
          vanilla: vanillaSettled,
          vanillaPending: Math.max(0, vanillaFuture - vanillaSettled),
          colored: coloredSettled,
          coloredPending: Math.max(0, coloredFuture - coloredSettled),
        });
      } catch {
        // Optional detail — the summed on-chain row still renders without it.
        if (!cancelled) setRgbBtcSplit(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    isBitcoin,
    isRgbAnyConnected,
    btcOnchainVanilla,
    onchainData.unconfirmedSat,
    onchainData.coloredSat,
    onchainData.coloredUnconfirmedSat,
  ]);
  const btcOnchainVanillaPending = onchainData.unconfirmedSat || (rgbBtcSplit?.vanillaPending ?? 0);
  const rgbColoredSat = onchainData.coloredSat || (rgbBtcSplit?.colored ?? 0);
  const rgbColoredPendingSat =
    onchainData.coloredUnconfirmedSat || (rgbBtcSplit?.coloredPending ?? 0);
  const showRgbColoredRow = rgbColoredSat > 0 || rgbColoredPendingSat > 0;
  const btcOnchain = btcOnchainVanilla + rgbColoredSat;
  const rlnLightningSats = lightningData.localSat;
  const btcSpark = sparkData.confirmedSat;
  const btcSparkPending = sparkData.unconfirmedSat;
  const btcArkade = arkadeData.confirmedSat;
  const btcArkadePending = arkadeData.unconfirmedSat;
  const btcArkadeLocked = arkadeData.lockedSat;
  const btcLiquid = liquidData.confirmedSat;
  const btcLiquidPending = liquidData.unconfirmedSat;
  // Colored sats are reserved for RGB, not Bitcoin on its way: leave them out of the headline.
  const btcPendingTotal =
    btcOnchainVanillaPending + btcSparkPending + btcArkadePending + btcLiquidPending;
  const selectedExternalLightningNode = lightningNwc.status?.selectedNode ?? null;
  const hasFreshRlnLightningBalance =
    selectedExternalLightningNode === "rln" &&
    isRgbConnected &&
    rgbNodeInfo.data !== null &&
    !rgbNodeInfo.error;
  const hasFreshExternalLightningBalance =
    hasFreshRlnLightningBalance ||
    ((selectedExternalLightningNode === "nwc" || selectedExternalLightningNode === "lnd") &&
      lightningNwc.hasBalance);
  const selectedExternalLightningSats =
    selectedExternalLightningNode === "rln"
      ? rlnLightningSats
      : (selectedExternalLightningNode === "nwc" || selectedExternalLightningNode === "lnd") &&
          lightningNwc.hasBalance
        ? lightningNwc.balanceSats
        : 0;
  const btcBaseTotal = btcOnchain + btcSpark + btcArkade + btcLiquid;
  const externalLightningAggregation = addExternalLightningSats(
    btcBaseTotal,
    selectedExternalLightningSats,
  );
  const btcLightning = hasFreshExternalLightningBalance
    ? externalLightningAggregation.externalContributionSats
    : 0;
  const btcLayerNetworks = {
    onchain: isRgbConnected ? accounts.RGB.network : accounts.RGB_L1.network,
    lightning:
      selectedExternalLightningNode === "rln"
        ? accounts.RGB.network
        : lightningNodeNetwork(lightningNwc.status?.network),
    spark: accounts.SPARK.network,
    arkade: accounts.ARKADE.network,
    liquid: accounts.LIQUID.network,
  };
  const btcHeadline = summarizeBtcHeadline([
    { sats: btcOnchain, network: btcLayerNetworks.onchain, active: isRgbAnyConnected },
    {
      sats: btcLightning,
      network: btcLayerNetworks.lightning,
      active: hasFreshExternalLightningBalance,
    },
    { sats: btcSpark, network: btcLayerNetworks.spark, active: isSparkConnected },
    { sats: btcArkade, network: btcLayerNetworks.arkade, active: isArkadeConnected },
    { sats: btcLiquid, network: btcLayerNetworks.liquid, active: isLiquidConnected },
  ]);
  const btcHeadlineFormat = btcFormatFor(
    btcHeadlineMode(btcHeadline, btcHeadline.fiatSats) === "test" ? null : "mainnet",
  );
  const { format: formatBtc, formatParts: formatBtcParts, cycle: cycleBtcUnit } = btcHeadlineFormat;
  // Test sats count toward the total, but a fiat figure is the mainnet value alone.
  const btcTotal = btcHeadlineFormat.unit === "fiat" ? btcHeadline.fiatSats : btcHeadline.totalSats;
  const externalLightningBalanceAvailable =
    hasFreshExternalLightningBalance && externalLightningAggregation.safe;
  // A total missing a connected account is not the balance. The placeholder
  // covers the moment the rest take to answer, then gives way to what is known.
  const isBtcTotalPending =
    isBitcoin &&
    ((isRgbAnyConnected && btcBalanceRgb.data === null) ||
      (isSparkConnected && btcBalanceSpark.data === null) ||
      (isArkadeConnected && btcBalanceArkade.data === null) ||
      (isLiquidConnected && btcBalanceLiquid.data === null));
  const isAwaitingBtcTotal = useGracePeriod(isBtcTotalPending, 4_000);

  // ── RGB live balance ──────────────────────────────────────────────────────
  const [rgbLiveBalance, setRgbLiveBalance] = useState<{
    future: number;
    offchain_outbound: number;
    offchain_inbound: number;
    settled: number;
    spendable: number;
  } | null>(null);
  const [rgbPendingOnchainIncoming, setRgbPendingOnchainIncoming] = useState(0);
  const [isBalanceLoading, setIsBalanceLoading] = useState(!isBitcoin && isRgbAsset);

  // Block viewing an RGB asset's detail page only when NEITHER RGB backing is
  // connected: the page would query an offline node and offer send/receive
  // paths that can't run. A node-less RGB_L1 connection is enough to view +
  // transact on-chain, so don't bounce L1-only wallets.
  useEffect(() => {
    if (isRgbAsset && !isRgbAnyConnected) {
      setCurrentView("dashboard");
    }
  }, [isRgbAsset, isRgbAnyConnected, setCurrentView]);

  // The asset the live balance on screen belongs to. The inventory rebuilds
  // its balance objects on every reload, which re-runs the effect below: for
  // the same asset that is a quiet refresh, not a return to the loading state.
  const liveBalanceAssetRef = useRef<string | null>(null);

  useEffect(() => {
    if (isBitcoin || !selectedAssetId || !isRgbAsset || !isCanonicalRgbAssetId(selectedAssetId)) {
      liveBalanceAssetRef.current = null;
      setRgbLiveBalance(null);
      setIsBalanceLoading(false);
      return;
    }
    const isNewAsset = liveBalanceAssetRef.current !== selectedAssetId;
    if (isNewAsset) {
      liveBalanceAssetRef.current = selectedAssetId;
      setRgbLiveBalance(null);
    }
    let cancelled = false;

    const setFallbackBalance = () => {
      if (cancelled) return;
      // Fall back to whatever the store has
      const b = selectedAssetView?.balance ?? selectedAsset?.balance;
      if (!b) {
        setRgbLiveBalance({
          future: 0,
          offchain_outbound: 0,
          offchain_inbound: 0,
          settled: 0,
          spendable: 0,
        });
        return;
      }
      const balance = b as typeof b & {
        pending?: number;
        locked?: number;
        total?: number;
        available?: number;
      };
      setRgbLiveBalance({
        future: b.future ?? balance.pending ?? 0,
        offchain_outbound: b.offchain_outbound ?? balance.locked ?? 0,
        offchain_inbound: b.offchain_inbound ?? 0,
        settled: b.settled ?? balance.total ?? 0,
        spendable: b.spendable ?? balance.available ?? 0,
      });
    };

    const loadRgbBalance = async (showLoading: boolean) => {
      if (showLoading) setIsBalanceLoading(true);
      try {
        await backgroundApi.refreshBalances().catch(() => undefined);
        const bal = await backgroundApi.getAssetBalance(
          selectedAssetId,
          isRgbL1Asset ? "RGB_L1" : "RGB_LN",
        );
        if (cancelled) return;
        // The RgbAdapter returns AssetBalance-shaped data where:
        //   pending  → future (on-chain unconfirmed)
        //   locked   → offchain_outbound (LN channel balance)
        //   total    → settled
        //   available→ spendable
        // We accept both shapes via nullish-coalescing to handle all adapter versions.
        const b = bal as typeof bal & {
          pending?: number;
          locked?: number;
          total?: number;
          available?: number;
        };
        setRgbLiveBalance({
          future: bal.future ?? b.pending ?? 0,
          offchain_outbound: bal.offchain_outbound ?? b.locked ?? 0,
          offchain_inbound: bal.offchain_inbound ?? 0,
          settled: bal.settled ?? b.total ?? 0,
          spendable: bal.spendable ?? b.available ?? 0,
        });
      } catch {
        setFallbackBalance();
      } finally {
        if (!cancelled) setIsBalanceLoading(false);
      }
    };

    void loadRgbBalance(isNewAsset);
    const intervalId = window.setInterval(() => void loadRgbBalance(false), 30_000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [
    isBitcoin,
    isRgbAsset,
    isRgbL1Asset,
    selectedAsset?.balance,
    selectedAssetId,
    selectedAssetView?.balance,
  ]);

  // Use live balance if available, else fall back to store
  const rgbBal = rgbLiveBalance ??
    selectedAssetView?.balance ??
    selectedAsset?.balance ?? {
      future: 0,
      offchain_outbound: 0,
      offchain_inbound: 0,
      settled: 0,
      spendable: 0,
    };
  const {
    onchain: rgbOnchain,
    incoming: rgbIncoming,
    offchain: rgbOffchain,
    total: rgbTotal,
  } = isRgbL1Asset
    ? getRgbL1BalanceBreakdown(rgbBal, rgbPendingOnchainIncoming)
    : getRgbBalanceBreakdown(rgbBal, rgbPendingOnchainIncoming);
  const rgbReserved = isRgbL1Asset
    ? getRgbL1BalanceBreakdown(rgbBal, rgbPendingOnchainIncoming).reserved
    : 0;
  // Reopened on this screen, the popup has the asset it was showing but not yet
  // the inventory behind it: that is a balance still to come, not a zero.
  const accountAssetBalance = Number(
    selectedAssetView?.balance?.spendable ??
      selectedAssetView?.balance?.available ??
      selectedAssetView?.balance?.total ??
      selectedAsset?.balance?.spendable ??
      0,
  );
  const isAssetBalancePending =
    isBalanceLoading || (!isBitcoin && !isRgbAsset && !selectedAssetView && assetInventoryLoading);

  // ── Formatting ────────────────────────────────────────────────────────────

  const formatAssetAmt = useCallback(
    (amount: number) => {
      if (!balanceVisible) return "••••••";
      return formatAssetAmount(amount, precision);
    },
    [balanceVisible, precision],
  );

  const displayTotal = isBitcoin ? btcTotal : isRgbAsset ? rgbTotal : accountAssetBalance;

  // USDT is one dashboard card across RGB and Liquid, so its detail lists the
  // other backings too: their balances join the headline and each gets a row
  // that opens its own detail (activity, send and receive stay per backing).
  const usdtCounterparts = useMemo(
    () =>
      selectedAssetId
        ? findUsdtCounterparts(
            assetInventory,
            {
              assetId: selectedAssetId,
              accountId: selectedAssetAccount,
              network: selectedAssetNetwork,
            },
            {
              rgbAccountId: isRgbConnected ? "RGB" : "RGB_L1",
              liquidConnected: isLiquidConnected,
              hiddenAssetIds: new Set(hiddenAssetIds),
            },
          )
        : [],
    [
      assetInventory,
      hiddenAssetIds,
      isLiquidConnected,
      isRgbConnected,
      selectedAssetAccount,
      selectedAssetId,
      selectedAssetNetwork,
    ],
  );
  const counterpartTotal = usdtCounterparts.reduce(
    (sum, view) => sum + rescaleAmount(usdtBackingBalance(view), view.precision || 0, precision),
    0,
  );
  const formatCounterpart = (view: UnifiedAssetView) => {
    const amount = usdtBackingBalance(view);
    const viewPrecision = view.precision || 0;
    const value =
      viewPrecision === 0
        ? amount.toLocaleString()
        : (amount / Math.pow(10, viewPrecision)).toFixed(viewPrecision).replace(/\.?0+$/u, "");
    return `${value} ${view.ticker}`;
  };
  const openCounterpart = (view: UnifiedAssetView) =>
    setSelectedAsset(mapAssetViewToWalletAsset(view));
  const counterpartRows: BalanceBreakdownRow[] = usdtCounterparts.map((view) =>
    view.accountId === "LIQUID"
      ? {
          key: `liquid-${view.asset_id}`,
          label: "Liquid",
          sublabel: view.ticker,
          color: colors.network.liquid,
          icon: (
            <img src="/icons/liquid/logo-liquid.svg" alt="" className="size-3.5 object-contain" />
          ),
          value: formatCounterpart(view),
          dimmed: usdtBackingBalance(view) === 0,
          onClick: () => openCounterpart(view),
        }
      : {
          key: `rgb-${view.asset_id}`,
          label: "RGB",
          sublabel: "on-chain + Lightning",
          color: colors.network.rgb,
          icon: <RgbNetworkIcon className="size-3.5" />,
          value: formatCounterpart(view),
          dimmed: usdtBackingBalance(view) === 0,
          onClick: () => openCounterpart(view),
        },
  );

  // ── Copy-to-clipboard (Asset ID) ────────────────────────────────────────────
  const { toast } = useToast();
  const { copied: copiedAssetId, copy } = useCopy();
  const copyAssetId = useCallback(async () => {
    if (!selectedAssetId) return;
    if (!(await copy(selectedAssetId))) {
      toast({ title: "Copy failed", description: "Could not copy the asset ID." });
    }
  }, [selectedAssetId, copy, toast]);

  // ── BTC activity ──────────────────────────────────────────────────────────
  const [btcActivity, setBtcActivity] = useState<BtcActivityItem[]>([]);
  // Each load takes a number; only the latest may publish. Without it a slow
  // load for the asset just left could land on top of the one now on screen.
  const activityRun = useRef(0);

  const [isBtcActivityLoading, setIsBtcActivityLoading] = useState(isBitcoin);
  const [btcActivityError, setBtcActivityError] = useState<string | null>(null);
  const [btcActivityFilter, setBtcActivityFilter] = useState<BtcActivityFilter>("all");

  const loadBtcActivity = useCallback(async () => {
    if (!isBitcoin) return;

    const run = ++activityRun.current;
    setIsBtcActivityLoading(true);
    setBtcActivityError(null);

    const items: BtcActivityItem[] = [];
    const sources = await Promise.allSettled([
      isRgbAnyConnected
        ? backgroundApi.listNodeTransactions(undefined, isRgbConnected ? "RGB_LN" : "RGB_L1")
        : Promise.resolve({ transactions: [] as NodeTransaction[] }),
      isRgbConnected
        ? backgroundApi.listNodePayments("RGB_LN")
        : Promise.resolve({ payments: [] as NodePayment[] }),
      isArkadeConnected
        ? backgroundApi.listTransactions(undefined, "ARKADE")
        : Promise.resolve([] as UnifiedTransaction[]),
      isSparkConnected
        ? backgroundApi.listTransactions(buildSparkActivityFilter({ asset: "BTC" }), "SPARK")
        : Promise.resolve([] as UnifiedTransaction[]),
      isLiquidConnected
        ? backgroundApi.listTransactions(undefined, "LIQUID")
        : Promise.resolve([] as UnifiedTransaction[]),
    ]);

    const [rgbOnchainResult, rgbLightningResult, arkadeResult, sparkResult, liquidResult] = sources;

    if (rgbOnchainResult.status === "fulfilled") {
      (rgbOnchainResult.value?.transactions ?? []).forEach((tx, index) => {
        const movement = mapNodeTransactionMovement(tx, index);
        if (!movement) return;
        const isReceive = movement.direction === "inbound";
        items.push({
          id: `rgb-${movement.id}`,
          type: isReceive ? "receive" : "send",
          layer: "L1",
          amountSat: movement.amountSat,
          status: movement.status,
          timestamp: movement.timestamp,
          txid: movement.txid,
          title: movement.label ?? (isReceive ? "Received on-chain BTC" : "Sent on-chain BTC"),
        });
      });
    }

    if (rgbLightningResult.status === "fulfilled") {
      const payments = (
        (rgbLightningResult.value as { payments?: NodePayment[] } | undefined)?.payments ?? []
      ).filter((payment) => !payment.asset_id);

      for (const payment of payments) {
        const amountSat = Math.floor((payment.amt_msat ?? 0) / 1000);
        if (amountSat <= 0) continue;

        items.push({
          id: `rgb-ln-${payment.payment_hash || `${payment.created_at ?? 0}-${payment.amt_msat ?? 0}`}`,
          type: payment.inbound ? "receive" : "send",
          layer: "LN",
          amountSat,
          status: normalizePaymentSummaryStatus(payment.status),
          timestamp: payment.created_at ? payment.created_at * 1000 : undefined,
          txid: payment.payment_hash || "",
          title: payment.inbound ? "Received via Lightning" : "Sent via Lightning",
        });
      }
    }

    if (arkadeResult.status === "fulfilled") {
      for (const tx of arkadeResult.value.filter(
        (tx): tx is UnifiedTransaction & { type: "send" | "receive" } =>
          isAdapterBtcAsset(tx.asset) && (tx.type === "send" || tx.type === "receive"),
      )) {
        items.push({
          id: `arkade-${tx.id}`,
          type: tx.type,
          layer: "Arkade",
          amountSat: tx.amount,
          status: normalizeUnifiedTransactionSummaryStatus(tx.status),
          timestamp: tx.timestamp,
          txid: tx.id,
          title: tx.type === "receive" ? "Received Bitcoin" : "Sent Bitcoin",
        });
      }
    }

    if (sparkResult.status === "fulfilled") {
      for (const tx of sparkResult.value.filter(
        (tx): tx is UnifiedTransaction & { type: "send" | "receive" } =>
          isAdapterBtcAsset(tx.asset) && (tx.type === "send" || tx.type === "receive"),
      )) {
        items.push({
          id: `spark-${tx.id}`,
          type: tx.type,
          layer: "Spark",
          amountSat: tx.amount,
          status: normalizeUnifiedTransactionSummaryStatus(tx.status),
          timestamp: tx.timestamp,
          txid: tx.id,
          title: tx.type === "receive" ? "Received Bitcoin" : "Sent Bitcoin",
        });
      }
    }

    if (liquidResult.status === "fulfilled") {
      // Only L-BTC (policy asset) belongs in the BTC view; Liquid assets (USDt…)
      // are their own asset detail, whatever ticker their issuer chose.
      for (const tx of (liquidResult.value as UnifiedTransaction[]).filter(
        (tx): tx is UnifiedTransaction & { type: "send" | "receive" } =>
          isLiquidPolicyAsset(tx.asset?.id ?? "") && (tx.type === "send" || tx.type === "receive"),
      )) {
        items.push({
          id: `liquid-${tx.id}`,
          type: tx.type,
          layer: "Liquid",
          amountSat: tx.amount,
          status: normalizeUnifiedTransactionSummaryStatus(tx.status),
          timestamp: tx.timestamp,
          txid: tx.id,
          title: tx.type === "receive" ? "Received on Liquid" : "Sent on Liquid",
        });
      }
    }

    items.sort((a, b) => {
      if (a.timestamp && b.timestamp) return b.timestamp - a.timestamp;
      if (a.timestamp) return -1;
      if (b.timestamp) return 1;
      return 0;
    });

    if (
      items.length === 0 &&
      [rgbOnchainResult, rgbLightningResult, arkadeResult, sparkResult, liquidResult].every(
        (result) => result.status === "rejected",
      )
    ) {
      setBtcActivityError("Failed to load Bitcoin activity");
    }

    if (run !== activityRun.current) return;
    setBtcActivity(items);
    setIsBtcActivityLoading(false);
  }, [
    isBitcoin,
    isRgbConnected,
    isRgbAnyConnected,
    isArkadeConnected,
    isSparkConnected,
    isLiquidConnected,
  ]);

  // ── RGB Activity ──────────────────────────────────────────────────────────
  const [rgbActivity, setRgbActivity] = useState<RgbActivityItem[]>([]);
  const [isActivityLoading, setIsActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [assetActivityFilter, setAssetActivityFilter] = useState<AssetActivityFilter>("all");

  useEffect(() => {
    setBtcActivityFilter("all");
    setAssetActivityFilter("all");
    setRgbPendingOnchainIncoming(0);
    setRgbActivity([]);
  }, [selectedAssetId]);

  const loadRgbActivity = useCallback(async () => {
    if (isBitcoin || !selectedAssetId || !selectedAssetProtocol) return;
    const run = ++activityRun.current;
    setIsActivityLoading(true);
    setActivityError(null);

    const items: RgbActivityItem[] = [];
    let pendingOnchainIncoming = 0;

    if (!isRgbAsset) {
      setRgbPendingOnchainIncoming(0);
      try {
        const transactions = await backgroundApi.listTransactions(
          isSparkAsset ? buildSparkActivityFilter() : undefined,
          selectedAssetProtocol,
        );
        for (const tx of transactions.filter(
          (tx) =>
            (tx.type === "send" || tx.type === "receive") &&
            (isSparkAsset
              ? isSameSparkToken(selectedAssetNetwork, tx.asset?.id, selectedAssetId)
              : tx.asset?.id === selectedAssetId),
        )) {
          const isIssuance = tx.protocolData?.isIssuance === true;
          const itemType = isIssuance
            ? "issuance"
            : tx.type === "swap"
              ? "swap"
              : tx.type === "receive"
                ? "receive"
                : "send";
          items.push({
            id: tx.id,
            type: itemType,
            layer: isSparkAsset ? "Spark" : isLiquidAsset ? "Liquid" : "Arkade",
            amount: formatAssetAmt(tx.amount),
            status: normalizeUnifiedTransactionSummaryStatus(tx.status),
            timestamp: tx.timestamp,
            txid: tx.id,
          });
        }
      } catch {
        setActivityError("Failed to load asset activity");
      }

      items.sort((a, b) => {
        if (a.timestamp && b.timestamp) return b.timestamp - a.timestamp;
        if (a.timestamp) return -1;
        if (b.timestamp) return 1;
        return 0;
      });

      if (run !== activityRun.current) return;
      setRgbActivity(items);
      setIsActivityLoading(false);
      return;
    }

    // 1. On-chain RGB transfers (RGB node /listtransfer with asset_id)
    try {
      const res = await backgroundApi.listNodeTransfers(
        { asset_id: selectedAssetId },
        isRgbL1Asset ? "RGB_L1" : "RGB_LN",
      );
      for (const t of res.transfers ?? []) {
        const kind = t.kind || "Send";
        let type: RgbActivityItem["type"] = "send";
        if (kind === "ReceiveBlind" || kind === "ReceiveWitness") type = "receive";
        // a mint this wallet made pays its recipient: it stays outgoing
        else if (kind === "Issuance" || kind === "Inflation") type = "issuance";

        const rawAmount = getTransferAmount(t);

        const status = normalizeTransferSummaryStatus(t.status);
        const phase = rgbTransferPhase(t.status, kind, t.mint_lock_pending);
        if ((type === "receive" || type === "issuance") && status === "pending") {
          pendingOnchainIncoming += rawAmount;
        }

        items.push({
          id: `transfer-${t.txid || selectedAssetId}-${t.idx ?? t.created_at ?? 0}`,
          type,
          layer: "RGB-L1",
          amount: formatAssetAmt(rawAmount),
          status,
          timestamp: t.created_at ? t.created_at * 1000 : undefined,
          txid: t.txid ?? "",
          kind: t.kind,
          recipientId: t.recipient_id,
          phase,
        });
      }
    } catch {
      // Partial failure — still attempt LN below
    }

    // 2. Lightning payments filtered by this asset's ID
    if (!isRgbL1Asset) {
      try {
        const res = (await backgroundApi.listNodePayments("RGB_LN")) as {
          payments?: NodePayment[];
        };
        for (const p of (res.payments ?? []).filter((p) => p.asset_id === selectedAssetId)) {
          const assetAmt = p.asset_amount ?? 0;
          items.push({
            id: `payment-${p.payment_hash || `${p.created_at ?? 0}-${p.amt_msat ?? 0}`}`,
            type: p.inbound ? "receive" : "send",
            layer: "RGB-LN",
            amount: formatAssetAmt(assetAmt),
            status: normalizePaymentSummaryStatus(p.status),
            timestamp: p.created_at ? p.created_at * 1000 : undefined,
            txid: p.payment_hash ?? "",
          });
        }
      } catch {
        // Partial failure — show what we have
      }
    }

    // 3. RGB atomic swaps where this asset is on either leg.
    if (!isRgbL1Asset) {
      try {
        const swapRes = await backgroundApi.listNodeSwaps("RGB_LN");
        const matchAsset = (s: { from_asset?: string | null; to_asset?: string | null }) =>
          s.from_asset === selectedAssetId || s.to_asset === selectedAssetId;
        const renderSwapStatus = (status?: string): "confirmed" | "pending" | "failed" => {
          switch (status) {
            case "Succeeded":
              return "confirmed";
            case "Failed":
            case "Expired":
              return "failed";
            default:
              return "pending";
          }
        };
        const allSwaps = [
          ...(swapRes.maker ?? [])
            .filter(matchAsset)
            .map((s) => ({ swap: s, side: "maker" as const })),
          ...(swapRes.taker ?? [])
            .filter(matchAsset)
            .map((s) => ({ swap: s, side: "taker" as const })),
        ];
        for (const { swap, side } of allSwaps) {
          const completedAt = swap.completed_at ?? null;
          const initiatedAt = swap.initiated_at ?? null;
          const tsSec = completedAt ?? initiatedAt ?? swap.requested_at ?? 0;
          // Use the leg of the swap that involves this asset for the displayed amount.
          const amountForAsset = swap.from_asset === selectedAssetId ? swap.qty_from : swap.qty_to;
          items.push({
            id: `swap-${side}-${swap.payment_hash}`,
            type: "swap",
            layer: "RGB-LN",
            amount: formatExactSwapAssetAmount(amountForAsset, precision, balanceVisible),
            status: renderSwapStatus(swap.status),
            timestamp: tsSec ? tsSec * 1000 : undefined,
            txid: swap.payment_hash ?? "",
          });
        }
      } catch {
        // Partial failure — show what we have
      }
    }

    if (items.length === 0) {
      setActivityError(null); // not an error — just no history yet
    }

    // Sort newest first
    items.sort((a, b) => {
      if (a.timestamp && b.timestamp) return b.timestamp - a.timestamp;
      if (a.timestamp) return -1;
      if (b.timestamp) return 1;
      return 0;
    });

    if (run !== activityRun.current) return;
    setRgbActivity(items);
    setRgbPendingOnchainIncoming(pendingOnchainIncoming);
    setIsActivityLoading(false);
  }, [
    isBitcoin,
    isRgbAsset,
    isRgbL1Asset,
    isLiquidAsset,
    isSparkAsset,
    formatAssetAmt,
    balanceVisible,
    precision,
    selectedAssetId,
    selectedAssetNetwork,
    selectedAssetProtocol,
  ]);

  useEffect(() => {
    if (isBitcoin) {
      loadBtcActivity();
      return;
    }

    loadRgbActivity();
  }, [isBitcoin, loadBtcActivity, loadRgbActivity]);

  const availableBtcActivityFilters = useMemo(() => {
    const filters: BtcActivityFilter[] = ["all"];
    if (btcActivity.some((item) => item.layer === "L1")) filters.push("onchain");
    if (btcActivity.some((item) => item.layer === "LN")) filters.push("lightning");
    if (btcActivity.some((item) => item.layer === "Spark")) filters.push("spark");
    if (btcActivity.some((item) => item.layer === "Arkade")) filters.push("arkade");
    if (btcActivity.some((item) => item.layer === "Liquid")) filters.push("liquid");
    return filters;
  }, [btcActivity]);

  const filteredBtcActivity = useMemo(
    () => btcActivity.filter((item) => matchesBtcActivityFilter(item.layer, btcActivityFilter)),
    [btcActivity, btcActivityFilter],
  );

  const availableAssetActivityFilters = useMemo(() => {
    const filters: AssetActivityFilter[] = ["all"];
    if (rgbActivity.some((item) => item.layer === "RGB-L1")) filters.push("onchain");
    if (rgbActivity.some((item) => item.layer === "RGB-LN")) filters.push("lightning");
    return filters;
  }, [rgbActivity]);

  const filteredRgbActivity = useMemo(
    () => rgbActivity.filter((item) => matchesAssetActivityFilter(item.layer, assetActivityFilter)),
    [rgbActivity, assetActivityFilter],
  );

  // ── Navigation ────────────────────────────────────────────────────────────
  const handleBack = () => goBack("dashboard");
  const handleSend = () => {
    setWithdrawPreSelectedAssetId(selectedAssetId);
    setCurrentView("withdraw");
  };
  const handleReceive = () => {
    // Pass the current asset so Deposit can skip step 1
    setDepositPreSelectedAssetId(selectedAssetId);
    setCurrentView("deposit");
  };
  const handleSwap = () => setCurrentView("swap");

  // ── Hide / unhide (non-BTC only — BTC is the primary asset) ───────────────
  const isAssetHidden = selectedAssetId !== null && hiddenAssetIds.includes(selectedAssetId);
  const handleToggleHidden = useCallback(async () => {
    if (!selectedAssetId) return;
    const hide = !isAssetHidden;
    await setAssetHidden(selectedAssetId, hide);
    if (hide) {
      toast({
        title: "Asset hidden",
        description: t("toasts.assetHidden", { ticker: assetTicker }),
      });
      setCurrentView("dashboard");
    }
  }, [selectedAssetId, isAssetHidden, setAssetHidden, assetTicker, toast, setCurrentView, t]);
  const assetAccountBadge = isSparkAsset
    ? { icon: "/icons/spark/Asterisk/Spark Asterisk White.svg", alt: "Spark" }
    : isArkadeAsset
      ? { icon: "/icons/arkade/arkade-icon.svg", alt: "Arkade" }
      : isLiquidAsset
        ? { icon: "/icons/liquid/logo-liquid.svg", alt: "Liquid" }
        : { icon: "", alt: "RGB" }; // RGB renders the bundled RgbNetworkIcon below
  const accountAssetLabel = isSparkAsset
    ? "Spark"
    : isArkadeAsset
      ? "Arkade"
      : isLiquidAsset
        ? "Liquid"
        : isRgbL1Asset
          ? "RGB on-chain"
          : "RGB";
  // Name and ticker already head the page; details keep only what is not on
  // screen elsewhere.
  const selectedAccount = selectedAssetAccount ? accounts[selectedAssetAccount] : null;
  const assetNetworkLabel = selectedAccount
    ? `${accountAssetLabel} · ${getAccountNetworkLabel(selectedAccount.network, selectedAccount.id)}`
    : accountAssetLabel;

  // ── AssetCard props ───────────────────────────────────────────────────────
  const assetCardTotal = displayTotal + counterpartTotal;
  const assetDisplayBalance = isBitcoin
    ? formatBtc(displayTotal)
    : precision === 0
      ? `${assetCardTotal.toLocaleString()} ${assetTicker}`
      : `${(assetCardTotal / Math.pow(10, precision)).toFixed(precision).replace(/\.?0+$/u, "")} ${assetTicker}`;

  const assetAccentColor = isBitcoin
    ? colors.network.bitcoin
    : isRgbAsset
      ? colors.network.rgb
      : isSparkAsset
        ? colors.tx.swap
        : isArkadeAsset
          ? colors.network.arkade
          : colors.network.liquid;
  // Amount and unit come from the formatter as separate values rather than
  // being pulled apart with a regex here: the fiat unit renders a symbol
  // ("$57.43") while its label is a code ("USD"), so a strip left both on
  // screen. `formatParts` also reports the effective unit, which differs from
  // the selected one when fiat falls back to sats with no price loaded.
  const bitcoinParts = formatBtcParts(displayTotal);
  const hasPendingBtcActivity = isBitcoin && btcActivity.some((item) => item.status === "pending");
  const formatPendingBtc = (sats: number, network: Parameters<typeof btcFormatFor>[0]) =>
    sats > 0 ? `+${btcFormatFor(network).format(sats)} pending` : undefined;
  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title={assetTicker} onBack={handleBack} />

      <ScrollArea className="flex-1" viewportClassName="px-5 pb-6">
        <main className="space-y-6">
          {isBitcoin ? (
            <div
              data-testid="bitcoin-detail-hero"
              className="flex flex-col items-center justify-center pt-4"
            >
              <div role="img" aria-label="Bitcoin" className="mb-4 shadow-lg">
                <AssetIcon ticker="BTC" size={64} />
              </div>
              <h1 className="mb-1 text-xl font-bold text-foreground">Bitcoin</h1>
              <div className="flex max-w-full items-center gap-2">
                {balanceVisible && isAwaitingBtcTotal ? (
                  <Skeleton className="h-10 w-36 rounded-lg" />
                ) : (
                  <span className="min-w-0 truncate bg-gradient-headline bg-clip-text text-4xl font-bold tabular-nums text-transparent">
                    {balanceVisible ? bitcoinParts.amount : "••••••"}
                  </span>
                )}
                <button
                  type="button"
                  aria-label="Switch Bitcoin unit"
                  title={`Switch Bitcoin unit (current: ${bitcoinParts.label})`}
                  onClick={cycleBtcUnit}
                  className="shrink-0 rounded-md border border-white/[0.08] bg-white/[0.06] px-2 py-0.5 text-tiny font-bold uppercase tracking-widest text-muted-foreground transition-colors hover:bg-white/[0.12] hover:text-foreground active:scale-95"
                >
                  {bitcoinParts.label}
                </button>
              </div>
              {balanceVisible && (btcPendingTotal > 0 || hasPendingBtcActivity) && (
                <span className="mt-2 inline-flex items-center gap-1 rounded-full border border-warning/20 bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning tabular-nums">
                  <Icon name="schedule" className="text-icon-xs" />
                  {btcPendingTotal > 0
                    ? `+${formatBtc(btcPendingTotal)} pending`
                    : "Pending transactions"}
                </span>
              )}
            </div>
          ) : (
            <div className="relative">
              <AssetCard
                ticker={assetTicker}
                name={assetName}
                displayBalance={assetDisplayBalance}
                logoUri={
                  collectibleLogo ??
                  trustedAssetLogo(selectedAssetAccount, selectedAssetNetwork, selectedAssetId)
                }
                accentColor={assetAccentColor}
                balanceVisible={balanceVisible}
                className={cn(
                  "mt-4",
                  isAssetBalancePending && balanceVisible && "asset-balance-loading",
                )}
              />
              {isAssetBalancePending && balanceVisible && (
                <div
                  role="status"
                  aria-label="Loading asset balance"
                  className="absolute right-4 top-5 flex size-6 items-center justify-center rounded-full bg-black/20"
                >
                  <Spinner size="xs" />
                </div>
              )}
            </div>
          )}

          {overMainnetUsdtCap && (
            <p
              role="note"
              data-testid="asset-detail-usdt-over-cap"
              className="mt-3 rounded-xl bg-warning/10 p-3 text-xs leading-relaxed text-warning"
            >
              {`This wallet holds more than the ${USDT_MAINNET_CAP} USDT we recommend on mainnet during the beta. Consider moving the rest to another wallet.`}
            </p>
          )}

          {/* ── BTC per-network breakdown ──────────────────── */}
          {isBitcoin && balanceVisible && (
            <>
              {lightningNwc.statusUnavailable && (
                <div
                  role="status"
                  className="mb-3 rounded-xl border border-warning/20 bg-warning/10 px-3 py-2 text-xs text-warning"
                >
                  Lightning status is temporarily unavailable. Open it to retry or reconnect.
                </div>
              )}
              <AssetBalanceBreakdown
                rows={[
                  {
                    key: "onchain",
                    label: showRgbColoredRow ? "On-chain (Normal)" : "On-chain",
                    sublabel: showRgbColoredRow ? "spendable" : "confirmed",
                    color: colors.network.spark,
                    icon: <OnchainIcon className="size-3" />,
                    value: btcFormatFor(btcLayerNetworks.onchain).format(btcOnchainVanilla),
                    weight: btcOnchainVanilla,
                    valueSubtext: formatPendingBtc(
                      btcOnchainVanillaPending,
                      btcLayerNetworks.onchain,
                    ),
                    valueSubtextTone: "warning",
                    dimmed: btcOnchainVanilla === 0 && btcOnchainVanillaPending === 0,
                  },
                  ...(showRgbColoredRow
                    ? [
                        {
                          key: "rgb-colored",
                          label: "On-chain (Colored)",
                          sublabel: "held by RGB assets · tap to manage",
                          color: colors.network.rgb,
                          icon: <OnchainIcon className="size-3" />,
                          value: btcFormatFor(btcLayerNetworks.onchain).format(rgbColoredSat),
                          weight: rgbColoredSat,
                          valueSubtext:
                            rgbColoredPendingSat > 0
                              ? t("walletUx.btcReservedForRgb", {
                                  amount: btcFormatFor(btcLayerNetworks.onchain).format(
                                    rgbColoredPendingSat,
                                  ),
                                })
                              : undefined,
                          valueSubtextTone: "muted" as const,
                          dimmed: rgbColoredSat === 0 && rgbColoredPendingSat === 0,
                          // These sats aren't freely spendable — they're pinned to
                          // the UTXOs hosting RGB allocations, so the row leads to
                          // the screen where those UTXOs can be inspected.
                          onClick: () => setCurrentView("settings-rgb-utxos"),
                        },
                      ]
                    : []),
                  ...(externalLightningBalanceAvailable
                    ? [
                        {
                          key: "external-lightning",
                          label: "BTC on Lightning",
                          sublabel: "external channel balance",
                          color: colors.network.lightning,
                          icon: <LightningNetworkIcon className="size-3.5" alt="" />,
                          value: btcFormatFor(btcLayerNetworks.lightning).format(btcLightning),
                          weight: btcLightning,
                          dimmed: false,
                        },
                      ]
                    : []),
                  {
                    key: "spark",
                    label: "Spark",
                    sublabel: "off-chain",
                    color: colors.info,
                    icon: (
                      <img
                        src="/icons/spark/Asterisk/Spark Asterisk White.svg"
                        alt=""
                        className="size-3.5 object-contain"
                      />
                    ),
                    value: btcFormatFor(btcLayerNetworks.spark).format(btcSpark),
                    weight: btcSpark,
                    valueSubtext: formatPendingBtc(btcSparkPending, btcLayerNetworks.spark),
                    valueSubtextTone: "warning",
                    dimmed: btcSpark === 0 && btcSparkPending === 0,
                  },
                  {
                    key: "arkade",
                    label: "Arkade",
                    sublabel: "off-chain",
                    color: colors.network.arkade,
                    icon: (
                      <img
                        src="/icons/arkade/arkade-icon.svg"
                        alt=""
                        className="size-3.5 object-contain rounded-sm"
                      />
                    ),
                    value: btcFormatFor(btcLayerNetworks.arkade).format(btcArkade),
                    weight: btcArkade,
                    valueSubtext: formatPendingBtc(btcArkadePending, btcLayerNetworks.arkade),
                    valueSubtextTone: "warning",
                    dimmed: btcArkade === 0 && btcArkadePending === 0,
                  },
                  ...(btcArkadeLocked > 0
                    ? [
                        {
                          key: "arkade-locked",
                          label: t("networkDashboard.arkade.lockedInSwaps"),
                          sublabel: t("networkDashboard.arkade.lockedInSwapsHint"),
                          color: colors.network.arkade,
                          icon: <Icon name="lock" size="sm" />,
                          value: btcFormatFor(btcLayerNetworks.arkade).format(btcArkadeLocked),
                          weight: btcArkadeLocked,
                          dimmed: false,
                        },
                      ]
                    : []),
                  {
                    key: "liquid",
                    label: "Liquid",
                    sublabel: "L-BTC",
                    color: colors.network.liquid,
                    icon: (
                      <img
                        src="/icons/liquid/logo-liquid.svg"
                        alt=""
                        className="size-3.5 object-contain"
                      />
                    ),
                    value: btcFormatFor(btcLayerNetworks.liquid).format(btcLiquid),
                    weight: btcLiquid,
                    valueSubtext: formatPendingBtc(btcLiquidPending, btcLayerNetworks.liquid),
                    valueSubtextTone: "warning",
                    dimmed: btcLiquid === 0 && btcLiquidPending === 0,
                  },
                ]}
              />
            </>
          )}

          {/* ── RGB onchain / LN breakdown ─────────────────── */}
          {!isBitcoin &&
            isRgbAsset &&
            !isBalanceLoading &&
            balanceVisible &&
            (rgbReserved > 0 ||
              rgbOnchain > 0 ||
              rgbIncoming > 0 ||
              rgbOffchain > 0 ||
              counterpartRows.length > 0) && (
              <AssetBalanceBreakdown
                rows={[
                  {
                    key: "onchain",
                    label: "Available on-chain",
                    sublabel: "ready to send",
                    color: colors.network.rgb,
                    icon: <RgbNetworkIcon className="size-4" alt="" />,
                    value: `${formatAssetAmt(rgbOnchain)} ${assetTicker}`,
                    weight: rgbOnchain,
                    valueSubtext:
                      rgbIncoming > 0 ? `+${formatAssetAmt(rgbIncoming)} incoming` : undefined,
                    dimmed: rgbOnchain === 0 && rgbIncoming === 0,
                  },
                  ...(isRgbL1Asset
                    ? rgbReserved > 0
                      ? [
                          {
                            key: "reserved",
                            label: "Reserved",
                            sublabel: "inspect UTXO allocations",
                            color: colors.network.rgb,
                            icon: <RgbNetworkIcon className="size-4" alt="" />,
                            value: `${formatAssetAmt(rgbReserved)} ${assetTicker}`,
                            weight: rgbReserved,
                            onClick: () => setCurrentView("settings-rgb-utxos"),
                          },
                        ]
                      : []
                    : [
                        {
                          key: "lightning",
                          label: "Lightning",
                          sublabel: "channel balance",
                          color: colors.network.lightning,
                          icon: <LightningNetworkIcon className="size-3.5" alt="" />,
                          value: `${formatAssetAmt(rgbOffchain)} ${assetTicker}`,
                          weight: rgbOffchain,
                          dimmed: rgbOffchain === 0,
                        },
                      ]),
                  ...counterpartRows,
                ]}
              />
            )}

          {!isBitcoin && !isRgbAsset && !isAssetBalancePending && balanceVisible && (
            <AssetBalanceBreakdown
              rows={[
                {
                  key: "account",
                  label: accountAssetLabel,
                  sublabel: "account balance",
                  color: isSparkAsset
                    ? colors.info
                    : isArkadeAsset
                      ? colors.network.arkade
                      : colors.network.liquid,
                  icon:
                    isSparkAsset || isArkadeAsset || isLiquidAsset ? (
                      <img
                        src={assetAccountBadge.icon}
                        alt=""
                        className="size-3.5 object-contain"
                      />
                    ) : (
                      <RgbNetworkIcon className="size-3.5" />
                    ),
                  value: `${formatAssetAmt(accountAssetBalance)} ${assetTicker}`,
                },
                ...counterpartRows,
              ]}
            />
          )}

          {/* Arkade Onboarding CTA banner (BTC only) */}
          {isBitcoin && anyConnected && <ArkadeOnboardBanner className="mt-4 mb-2" />}
          {/* Arkade Orphan VTXO recovery banner (BTC only) */}
          {isBitcoin && anyConnected && <ArkadeOrphanBanner className="mt-2 mb-2" />}

          {/* ── Actions ─────────────────────────────────────── */}
          <AssetActions
            canSwap={canSwap}
            onDeposit={handleReceive}
            onSwap={handleSwap}
            onWithdraw={handleSend}
          />

          {isRgbAsset && selectedAssetView?.collectible && (
            <CollectibleCard
              collectible={selectedAssetView.collectible}
              name={selectedAssetView.name || assetTicker}
            />
          )}

          {isRgbAsset && selectedAssetId && (
            <RgbAssetUtxos
              assetId={selectedAssetId}
              ticker={assetTicker}
              formatAmount={(amount) => formatAssetAmount(amount, precision)}
              formatSats={btcFormatFor(btcLayerNetworks.onchain).format}
              onManage={() => setCurrentView("settings-rgb-utxos")}
            />
          )}

          {!isBitcoin && selectedAssetId && (
            <AssetDetailsCard
              assetId={selectedAssetId}
              isRgb={isRgbAsset}
              copied={copiedAssetId}
              onCopy={() => void copyAssetId()}
              rows={[
                { label: "Network", value: assetNetworkLabel },
                ...(selectedAssetView?.collectible
                  ? [
                      {
                        label: "Schema",
                        value: selectedAssetView.collectible.schema === "Uda" ? "UDA" : "CFA",
                      },
                    ]
                  : []),
                { label: "Decimals", value: String(precision) },
              ]}
            />
          )}

          {!isBitcoin && selectedAssetId && (
            <button
              type="button"
              onClick={handleToggleHidden}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
            >
              <Icon
                name={isAssetHidden ? "visibility" : "visibility_off"}
                className="text-icon-xs"
              />
              {isAssetHidden ? "Unhide asset" : "Hide from asset list"}
            </button>
          )}

          {/* ── Recent Activity ──────────────────────────────── */}
          <AssetActivitySection
            isBitcoin={isBitcoin}
            isRgbAsset={isRgbAsset}
            assetTicker={assetTicker}
            formatBtc={formatBtc}
            isBtcActivityLoading={isBtcActivityLoading && btcActivity.length === 0}
            btcActivityError={btcActivityError}
            filteredBtcActivity={filteredBtcActivity}
            availableBtcActivityFilters={availableBtcActivityFilters}
            btcActivityFilter={btcActivityFilter}
            onBtcFilterChange={setBtcActivityFilter}
            onRefreshBtc={loadBtcActivity}
            isActivityLoading={isActivityLoading && rgbActivity.length === 0}
            activityError={activityError}
            filteredRgbActivity={filteredRgbActivity}
            availableAssetActivityFilters={availableAssetActivityFilters}
            assetActivityFilter={assetActivityFilter}
            onAssetFilterChange={setAssetActivityFilter}
            onRefreshRgb={loadRgbActivity}
          />
        </main>
      </ScrollArea>
    </div>
  );
}
