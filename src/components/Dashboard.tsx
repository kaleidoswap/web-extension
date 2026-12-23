import { btcRateFor } from "@/lib/assets/fiat-currencies";
import { useTranslation } from "react-i18next";
import { ArkadeIntentsAttentionBanner } from "@/components/intents/ArkadeIntentsSwapDetail";
import { useArkadeIntentsSwaps } from "@/hooks/use-arkade-intents-swaps";
import { requestIntentsSwapDetail } from "@/lib/intents/intents-detail-request";
import { requestMakerSwapDetail } from "@/lib/swap/maker-swap-request";
import { MakerRefundAttentionBanner } from "@/components/activity/MakerSwapsSection";
import { useMakerSwaps } from "@/hooks/use-maker-swaps";
import {
  buildDashboardAssetItems,
  calculateTokenValueSats,
  getPendingAssetLayers,
} from "./dashboard/asset-list-model";
import { summarizeUsdt } from "./dashboard/usdt-summary";
import { UsdtHomeCard } from "./dashboard/UsdtHomeCard";
import { USDT_RGB_RECEIVE_ID } from "./deposit/picker-assets";
import { lazy, Suspense, useState, useMemo, useEffect, useCallback } from "react";
import { useWalletStore } from "@/store/wallet-store";
import {
  useNodeData,
  getOnchainBalance,
  getDashboardOnchainBtcBalance,
  getDashboardOnchainBtcPendingBalance,
  getLightningBalance,
} from "@/hooks/use-node-data";
import { useAnimatedNumber } from "@/hooks/use-animated-number";
import { useGracePeriod } from "@/hooks/use-grace-period";
import { useNetworkBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { formatBitcoin } from "@/lib/assets/bitcoin-units";
import { formatDisplayAssetAmount } from "@/lib/assets/amounts";
import { bottomNavItems } from "./shared/bottom-nav-items";
import { getAccountIdForProtocol, mapAssetViewToWalletAsset } from "@/lib/assets/utils";
import { getRgbAssetListStatus } from "@/lib/assets/rgb-channel-status";
import type { WalletAsset } from "@/types/wallet";
import { ACCOUNT_META } from "@/lib/wallet/routing";
import type { UnifiedAsset } from "@/protocols/types/base";
import { getAccountNetworkLabel, toUiAccountNetwork } from "@/lib/wallet/networks";
import { useLightningNwcPortfolio } from "@/hooks/use-lightning-nwc-portfolio";
import {
  btcHeadlineMode,
  isFiatValuedNetwork,
  lightningNodeNetwork,
  mixedHeadlineFormatters,
  summarizeBtcHeadline,
} from "@/lib/portfolio/fiat-valuation";
import {
  addExternalLightningSats,
  isExternalLightningSourceExpected,
} from "@/lib/portfolio/external-lightning";
import {
  type NetworkType,
  PageHeader,
  BalanceBreakdown,
  cn,
  ScrollArea,
  WalletAssetList,
  type WalletAssetListEmptyState,
  Icon,
  type IconName,
  BottomNav,
  getAccountNetworkUi,
  useToast,
  HaloBackdrop,
  KaleidoswapLogo,
} from "kaleido-ui";
import { OnchainIcon } from "./shared/OnchainIcon";
import { NetworkBadgeWrapper } from "./shared/NetworkBadgeWrapper";
import { FitFilterDropdown } from "./dashboard/FitFilterDropdown";
import { NetworkStatusHeader } from "./dashboard/NetworkStatusHeader";
import { RgbL1OutdatedBanner } from "./shared/RgbL1OutdatedBanner";
import { RetiredUsdtBanner } from "./shared/RetiredUsdtBanner";
import { RgbL1PreviousDataBanner } from "./shared/RgbL1PreviousDataBanner";
import { LiquidConnectionBanner } from "./shared/LiquidConnectionBanner";
import { TestFundsCard } from "./dashboard/TestFundsCard";
import { ManageAssetsSheet } from "./shared/ManageAssetsSheet";
import { BetaNoticeDialog } from "./BetaNoticeDialog";
import { WhatsNewNotice } from "./WhatsNew";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { getErrorMessage } from "@/lib/error";
import { type WalletNetworkFilter, type WalletProtocolFilter } from "@/lib/assets/wallet-filtering";
import {
  getDegradedAccountIds,
  getDegradedKey,
  getDegradedLabel,
  shouldShowDegradedBanner,
  shouldShowLiquidStatusTab,
} from "@/lib/dashboard-account-status";
import {
  deriveDashboardConnectionStatus,
  getActiveDashboardRgbAccountId,
  getVisibleDashboardRgbAssets,
  type DashboardConnectionStatus,
} from "@/lib/dashboard-network-summary";
import { getHeaderStatusTone } from "@/lib/dashboard-header-status";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import { isRenderableRgbImage, useRgbMediaUrls } from "@/hooks/use-rgb-media";
import { CollectibleGrid } from "./dashboard/CollectibleGrid";
import { isHeldCollectible } from "./dashboard/collectible-held";
import type { RgbMediaRef } from "@/protocols/rgb-l1/collectibles";

// Only shown in a network's status dialog, so it stays out of the popup's entry bundle.
const NetworkMiniDashboard = lazy(() =>
  import("./dashboard/NetworkMiniDashboard").then((m) => ({ default: m.NetworkMiniDashboard })),
);

type NetworkFilter = WalletNetworkFilter;
type ProtocolFilter = WalletProtocolFilter;

export interface DashboardProps {
  /** Initial selection used when restoring or directly opening a filtered wallet view. */
  initialNetworkFilter?: NetworkFilter;
}

/**
 * Filter-option glyphs match kaleido-ui's NetworkBadge at `size="sm"`: a 24px
 * chip with a 14px mark. They had drifted — this one to a 13px glyph, the BTC
 * chip to a bare span holding a full-bleed 24px image — so a row of options
 * showed three different sizes and only some of them had a chip.
 */
function AllFilterIcon({ glyph }: { glyph: IconName }) {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-white/10">
      <Icon name={glyph} className="text-icon-sm text-white/70" />
    </span>
  );
}

function BtcAssetChip() {
  return (
    <span
      className="flex size-6 shrink-0 items-center justify-center rounded-full"
      style={{ backgroundColor: "var(--color-network-bitcoin-chip)" }}
    >
      <img
        src="/icons/bitcoin/bitcoin-logo.svg"
        alt=""
        aria-hidden
        className="size-3.5 object-contain"
      />
    </span>
  );
}

const NETWORK_STATUS_LABEL: Record<DashboardConnectionStatus, string> = {
  connected: "Connected",
  connecting: "Connecting",
  unavailable: "Unavailable",
  "not-configured": "Not configured",
  error: "Error",
};

const PARTIAL_BALANCE_GRACE_MS = 4_000;

const ACCOUNT_SETTINGS_VIEW = {
  RGB: "settings-account-rgb",
  RGB_L1: "settings-account-rgb",
  SPARK: "settings-account-spark",
  ARKADE: "settings-account-arkade",
  LIQUID: "settings-account-liquid",
  BARK: "settings-account-bark",
} as const;

function getSafeEndpointLabel(value: string | null | undefined, fallback: string) {
  if (!value) return fallback;
  try {
    const endpoint = new URL(value);
    return `${endpoint.protocol}//${endpoint.host}`;
  } catch {
    return fallback;
  }
}

export function Dashboard({ initialNetworkFilter = "all" }: DashboardProps = {}) {
  const { t } = useTranslation();
  const { swaps: intentsSwaps } = useArkadeIntentsSwaps();
  // Maker swaps with a refund to take (chain swaps the maker refunded on its
  // side included). Asking the maker for status is Activity's job.
  const { swaps: makerSwaps } = useMakerSwaps({
    refreshIntervalMs: 60_000,
    refreshStatuses: false,
  });
  const { toast } = useToast();
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const setDepositPreSelectedAssetId = useWalletStore(
    (state) => state.setDepositPreSelectedAssetId,
  );
  const openNetworkSettings = useWalletStore((state) => state.openNetworkSettings);
  const setSelectedAsset = useWalletStore((state) => state.setSelectedAsset);
  const assetInventory = useWalletStore((state) => state.assetInventory);
  const assetInventoryLoading = useWalletStore((state) => state.assetInventoryLoading);
  const assetInventoryLoadedProtocols = useWalletStore(
    (state) => state.assetInventoryLoadedProtocols,
  );
  const loadAssets = useWalletStore((state) => state.loadAssets);
  const btcPriceUSD = useWalletStore((state) => btcRateFor(state.btcPrices, "USD"));
  const accounts = useWalletStore((state) => state.accounts);
  const nodeInfo = useWalletStore((state) => state.nodeInfo);
  const nodeUrl = useWalletStore((state) => state.nodeUrl);
  const masterMnemonic = useWalletStore((state) => state.masterMnemonic);
  const walletStatus = useWalletStore((state) => state.walletStatus);
  const isConnecting = useWalletStore((state) => state.isConnecting);
  const isRgbConnected = accounts.RGB.connected;
  const isRgbL1Connected = accounts.RGB_L1.connected;
  const activeRgbAccountId = getActiveDashboardRgbAccountId(accounts);
  const isSparkConnected = accounts.SPARK.connected;
  const isArkadeConnected = accounts.ARKADE.connected;
  const isLiquidConnected = accounts.LIQUID.connected;
  const anyConnected =
    isRgbConnected ||
    isRgbL1Connected ||
    isSparkConnected ||
    isArkadeConnected ||
    isLiquidConnected;
  const isLocalUnlockTransition = walletStatus === "locked" && masterMnemonic !== null;
  const isWalletUnlocking = walletStatus === "unlocking" || isConnecting || isLocalUnlockTransition;
  // Hook-based data fetching — replaces loadAssets/loadBalanceBreakdown
  const {
    rgbNodeInfo,
    btcBalanceRgb,
    btcBalanceRgbLn,
    btcBalanceRgbL1,
    sparkNodeInfo,
    btcBalanceSpark,
    arkadeNodeInfo,
    btcBalanceArkade,
    btcBalanceLiquid,
    channels: rgbChannels,
    refetchAll,
  } = useNodeData({
    enabled: anyConnected,
    refreshInterval: 15_000,
  });
  const lightningNwc = useLightningNwcPortfolio({ refreshInterval: 15_000 });
  const refetchLightningNwc = lightningNwc.refetch;

  const rlnConnectionStatus = deriveDashboardConnectionStatus({
    configured: accounts.RGB.configured,
    adapterConnected: accounts.RGB.connected,
    adapterStatus: accounts.RGB.status,
    requiresNodeReadiness: true,
    nodeInfo: rgbNodeInfo.data,
    nodeInfoLoading: rgbNodeInfo.isLoading || rgbNodeInfo.isRefreshing,
    nodeInfoError: rgbNodeInfo.error,
    walletUnlocking: isWalletUnlocking,
  });
  const isRlnReady = rlnConnectionStatus === "connected";
  const isSelectedExternalLightningConnected =
    lightningNwc.status?.selectedNode === "rln"
      ? isRlnReady
      : lightningNwc.status?.selectedNode === "nwc" || lightningNwc.status?.selectedNode === "lnd"
        ? lightningNwc.isConnected
        : false;
  const isActiveRgbReady = activeRgbAccountId === "RGB" ? isRlnReady : accounts.RGB_L1.connected;

  const isAssetsLoading = anyConnected && assetInventoryLoading && assetInventory.length === 0;

  // Every account's connect flag is a dep: protocols connect progressively
  // during unlock, and each new connect must fetch its asset slice.
  useEffect(() => {
    if (!anyConnected) return;
    void loadAssets();
  }, [
    anyConnected,
    isRgbConnected,
    isRgbL1Connected,
    isSparkConnected,
    isArkadeConnected,
    isLiquidConnected,
    loadAssets,
  ]);

  // Live balance refresh on Arkade incoming funds
  useEffect(() => {
    if (!anyConnected) return;
    const listener = (msg: { action?: string }) => {
      if (msg?.action === "ARKADE_BALANCE_CHANGED") {
        void Promise.all([refetchAll(), loadAssets({ force: true })]);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      try {
        chrome.runtime.onMessage.removeListener(listener);
      } catch {
        /* ignore */
      }
    };
  }, [anyConnected, loadAssets, refetchAll]);

  // Force-refresh on popup focus / visibility change. Catches incoming
  // payments that landed while the popup was inactive (background polling
  // updated the node; cached numbers in the popup were stale).
  useEffect(() => {
    if (!anyConnected && !lightningNwc.isConfigured) return;
    const refresh = () => {
      void Promise.all([refetchAll(), refetchLightningNwc(), loadAssets()]);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [anyConnected, loadAssets, refetchAll, refetchLightningNwc, lightningNwc.isConfigured]);

  const [networkFilter, setNetworkFilter] = useState<NetworkFilter>(initialNetworkFilter);
  const [protocolFilter, setProtocolFilter] = useState<ProtocolFilter>("all");
  const [selectorPanelHeights, setSelectorPanelHeights] = useState({ network: 0, asset: 0 });
  const selectorBottomSpacer = Math.max(selectorPanelHeights.network, selectorPanelHeights.asset);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    const unavailable =
      (networkFilter === "onchain" && !isRgbConnected && !isRgbL1Connected) ||
      (networkFilter === "lightning" && !isSelectedExternalLightningConnected) ||
      (networkFilter === "spark" && !isSparkConnected) ||
      (networkFilter === "arkade" && !isArkadeConnected) ||
      (networkFilter === "liquid" && !isLiquidConnected);
    if (unavailable) setNetworkFilter("all");
  }, [
    isRgbConnected,
    isRgbL1Connected,
    isArkadeConnected,
    isLiquidConnected,
    isSelectedExternalLightningConnected,
    isSparkConnected,
    networkFilter,
  ]);

  useEffect(() => {
    const unavailable =
      (protocolFilter === "rgb" && !isRgbConnected && !isRgbL1Connected) ||
      (protocolFilter === "spark" && !isSparkConnected) ||
      (protocolFilter === "arkade" && !isArkadeConnected) ||
      (protocolFilter === "liquid" && !isLiquidConnected);
    if (unavailable) setProtocolFilter("all");
  }, [
    isRgbConnected,
    isRgbL1Connected,
    isArkadeConnected,
    isLiquidConnected,
    isSparkConnected,
    protocolFilter,
  ]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      // Keep the spinner up until the work actually settles. For RGB-L1 this
      // includes the wasm refresh+sync (serialized, can take a few seconds), so
      // the indicator honestly reflects "still updating" vs "this is final".
      //
      // This is the one place the user explicitly asks for a sync, so it is also
      // where a failing sync has to be reported. Swallowing it is what let a node
      // rejecting every /refreshtransfers look like a working refresh button: the
      // balances simply never changed and nothing said why.
      try {
        const { failures } = await backgroundApi.refreshBalances();
        if (failures.length > 0) {
          toast({
            title: t("toasts.balancesOutOfDate"),
            description: t("toasts.balanceRefreshFailed", {
              protocols: failures
                .map(
                  (failure) =>
                    ACCOUNT_META[
                      getAccountIdForProtocol(failure.protocol as UnifiedAsset["protocol"])
                    ]?.title ?? failure.protocol,
                )
                .join(", "),
              message: failures[0].message,
            }),
          });
        }
      } catch (error) {
        toast({
          title: t("toasts.balancesOutOfDate"),
          description: getErrorMessage(error),
        });
      }
      await Promise.all([refetchAll(), refetchLightningNwc(), loadAssets({ force: true })]);
    } finally {
      setIsRefreshing(false);
    }
  }, [loadAssets, refetchAll, refetchLightningNwc, t, toast]);

  // Accounts that are connected but whose balance/node-info queries are erroring
  // (e.g. Spark's getBalance timing out). Without this the chip stays green and
  // the failure is only visible in the console — the user just sees missing
  // balances with no explanation. We surface a banner with a Retry instead.
  const degradedAccountIds = useMemo(
    () =>
      getDegradedAccountIds({
        SPARK: {
          connected: isSparkConnected,
          failing: Boolean(sparkNodeInfo.error || btcBalanceSpark.error),
        },
        ARKADE: {
          connected: isArkadeConnected,
          failing: Boolean(arkadeNodeInfo.error || btcBalanceArkade.error),
        },
        RGB: {
          connected: isRgbConnected,
          failing: Boolean(rgbNodeInfo.error || btcBalanceRgbLn.error),
        },
        RGB_L1: {
          connected: isRgbL1Connected,
          failing: Boolean(btcBalanceRgbL1.error),
        },
        LIQUID: { connected: isLiquidConnected, failing: Boolean(btcBalanceLiquid.error) },
      }),
    [
      isSparkConnected,
      sparkNodeInfo.error,
      btcBalanceSpark.error,
      isArkadeConnected,
      arkadeNodeInfo.error,
      btcBalanceArkade.error,
      isRgbConnected,
      isRgbL1Connected,
      rgbNodeInfo.error,
      btcBalanceRgbLn.error,
      btcBalanceRgbL1.error,
      isLiquidConnected,
      btcBalanceLiquid.error,
    ],
  );
  const degradedLabels = useMemo(
    () => Array.from(degradedAccountIds, (id) => ACCOUNT_META[id]?.title ?? id),
    [degradedAccountIds],
  );
  const degradedKey = getDegradedKey(degradedLabels);
  // Track the exact failure-set the user dismissed. Deriving visibility from a
  // key (rather than a boolean reset in an effect) means the banner re-appears
  // on its own when a *different* account starts failing, with no effect churn.
  const [dismissedDegradedKey, setDismissedDegradedKey] = useState<string | null>(null);
  const showDegradedBanner = shouldShowDegradedBanner({
    degradedCount: degradedAccountIds.size,
    degradedKey,
    dismissedKey: dismissedDegradedKey,
    isWalletUnlocking,
  });
  const degradedLabel = getDegradedLabel(degradedLabels);

  const btcFormatFor = useNetworkBitcoinFormat();

  // Keep only the active RGB backing. The store replaces protocol slices
  // asynchronously, so rendering from the unfiltered inventory can briefly
  // resurrect stale RGB_LN assets after switching to RGB_L1.
  const rgbAssets = useMemo(() => {
    if (!isActiveRgbReady) return [];
    return getVisibleDashboardRgbAssets(assetInventory, activeRgbAccountId).map(
      mapAssetViewToWalletAsset,
    );
  }, [activeRgbAccountId, assetInventory, isActiveRgbReady]);

  const hiddenAssetIds = useWalletStore((state) => state.hiddenAssetIds);
  const knownCollectibles = useMemo(
    () =>
      isActiveRgbReady
        ? getVisibleDashboardRgbAssets(assetInventory, activeRgbAccountId).filter(
            (a) => a.collectible && !hiddenAssetIds.includes(a.asset_id),
          )
        : [],
    [activeRgbAccountId, assetInventory, isActiveRgbReady, hiddenAssetIds],
  );
  // Every collectible leaves the asset list; the grid shows only the ones still held or incoming.
  const collectibleIds = useMemo(
    () => new Set(knownCollectibles.map((a) => a.asset_id)),
    [knownCollectibles],
  );
  const collectibleAssets = useMemo(
    () => knownCollectibles.filter(isHeldCollectible),
    [knownCollectibles],
  );
  const collectibleMediaRefs = useMemo(
    () =>
      collectibleAssets
        .filter((a) => a.collectible?.media)
        .map((a) => [a.asset_id, a.collectible!.media] as [string, RgbMediaRef]),
    [collectibleAssets],
  );
  const collectibleMediaUrls = useRgbMediaUrls(collectibleMediaRefs);
  // Asset-list logos are <img> icons: only raster images qualify; the grid also plays videos.
  const collectibleLogos = useMemo(() => {
    const imageIds = new Set(
      collectibleMediaRefs.filter(([, ref]) => isRenderableRgbImage(ref)).map(([id]) => id),
    );
    return new Map([...collectibleMediaUrls].filter(([id]) => imageIds.has(id)));
  }, [collectibleMediaRefs, collectibleMediaUrls]);
  const [assetView, setAssetView] = useState<"assets" | "collectibles">("assets");
  const showCollectibles = assetView === "collectibles" && collectibleAssets.length > 0;

  const rlnAssetStatusById = useMemo(() => {
    const statusById = new Map<string, "pending">();
    const channels = rgbChannels.data ?? [];
    for (const asset of getVisibleDashboardRgbAssets(assetInventory, activeRgbAccountId)) {
      const status = getRgbAssetListStatus(asset, channels);
      if (status) statusById.set(asset.asset_id, status);
    }
    return statusById;
  }, [activeRgbAccountId, assetInventory, rgbChannels.data]);

  const sparkAssets = useMemo(() => {
    return assetInventory.filter(
      (asset) => asset.accountId === "SPARK" && asset.assetFamily === "SPARK" && !asset.isNativeBtc,
    );
  }, [assetInventory]);

  const arkadeAssets = useMemo(() => {
    return assetInventory.filter(
      (asset) =>
        asset.accountId === "ARKADE" && asset.assetFamily === "ARKADE" && !asset.isNativeBtc,
    );
  }, [assetInventory]);

  const accountNativeAssets = useMemo(
    () => [...sparkAssets, ...arkadeAssets],
    [sparkAssets, arkadeAssets],
  );

  // Liquid assets (USDt, etc.). L-BTC (layer BTC_LIQUID) is EXCLUDED — it's
  // folded into the unified BTC balance as "BTC on Liquid". Hidden when Liquid
  // is disconnected so the dashboard doesn't advertise unspendable holdings.
  const liquidAssets = useMemo(() => {
    if (!isLiquidConnected) return [];
    return assetInventory.filter(
      (asset) => asset.accountId === "LIQUID" && asset.layer !== "BTC_LIQUID",
    );
  }, [assetInventory, isLiquidConnected]);

  // BTC balances from hooks (RGB) — confirmed amounts only; pending is surfaced separately.
  const lightningData = getLightningBalance(rgbNodeInfo.data);

  const btcOnchain = isActiveRgbReady ? getDashboardOnchainBtcBalance(btcBalanceRgb.data) : 0;
  const btcOnchainPendingSat = isActiveRgbReady
    ? getDashboardOnchainBtcPendingBalance(btcBalanceRgb.data)
    : 0;
  const rlnLightningSats = isRlnReady && activeRgbAccountId === "RGB" ? lightningData.localSat : 0;

  // BTC balances from Spark
  const sparkOnchainData = getOnchainBalance(btcBalanceSpark.data);
  const btcSpark = sparkOnchainData.confirmedSat;
  const btcSparkPendingSat = isSparkConnected ? sparkOnchainData.unconfirmedSat : 0;

  // BTC balances from Arkade (confirmed only; preconfirmed/unconfirmed shown as pending)
  const arkadeOnchainData = getOnchainBalance(btcBalanceArkade.data);
  const btcArkade = arkadeOnchainData.confirmedSat;
  const btcArkadePendingSat = isArkadeConnected ? arkadeOnchainData.unconfirmedSat : 0;

  // L-BTC = BTC on the Liquid Network — folded into the unified BTC balance like
  // Spark/Arkade BTC (the L-BTC asset row is dropped from the Liquid asset list).
  const liquidOnchainData = getOnchainBalance(btcBalanceLiquid.data);
  const btcLiquid = liquidOnchainData.confirmedSat;
  const btcLiquidPendingSat = isLiquidConnected ? liquidOnchainData.unconfirmedSat : 0;

  const btcPendingSat =
    networkFilter === "onchain"
      ? btcOnchainPendingSat
      : networkFilter === "spark"
        ? btcSparkPendingSat
        : networkFilter === "arkade"
          ? btcArkadePendingSat
          : networkFilter === "liquid"
            ? btcLiquidPendingSat
            : networkFilter === "lightning"
              ? 0
              : btcOnchainPendingSat +
                btcSparkPendingSat +
                btcArkadePendingSat +
                btcLiquidPendingSat;
  const hasPendingBtc = btcPendingSat > 0;

  const selectedExternalLightningNode = lightningNwc.status?.selectedNode ?? null;
  const hasFreshRlnLightningBalance =
    selectedExternalLightningNode === "rln" &&
    isRlnReady &&
    activeRgbAccountId === "RGB" &&
    rgbNodeInfo.data !== null &&
    !rgbNodeInfo.error;
  const selectedExternalLightningSats =
    selectedExternalLightningNode === "rln"
      ? rlnLightningSats
      : (selectedExternalLightningNode === "nwc" || selectedExternalLightningNode === "lnd") &&
          lightningNwc.hasBalance
        ? lightningNwc.balanceSats
        : 0;
  const hasFreshExternalLightningBalance =
    hasFreshRlnLightningBalance ||
    ((selectedExternalLightningNode === "nwc" || selectedExternalLightningNode === "lnd") &&
      lightningNwc.hasBalance);
  const btcBaseTotal = btcOnchain + btcSpark + btcArkade + btcLiquid;
  const externalLightningAggregation = addExternalLightningSats(
    btcBaseTotal,
    selectedExternalLightningSats,
  );
  const btcLightning = hasFreshExternalLightningBalance
    ? externalLightningAggregation.externalContributionSats
    : 0;
  const hasExternalLightningBreakdownBalance =
    hasFreshExternalLightningBalance && externalLightningAggregation.safe;

  const btcLayerNetworks = {
    onchain: accounts[activeRgbAccountId].network,
    lightning:
      selectedExternalLightningNode === "rln"
        ? accounts.RGB.network
        : lightningNodeNetwork(lightningNwc.status?.network),
    spark: accounts.SPARK.network,
    arkade: accounts.ARKADE.network,
    liquid: accounts.LIQUID.network,
  };

  // Aggregate token balances with known USD prices into sats equivalent.
  // Only recognized mainnet dollar-pegged assets contribute.
  // BTC native assets are already included in the BTC headline and are skipped here.
  const tokenValueSats = useMemo(
    () =>
      calculateTokenValueSats(
        assetInventory,
        activeRgbAccountId,
        btcPriceUSD,
        (accountId) => accounts[accountId].network,
      ),
    [accounts, activeRgbAccountId, assetInventory, btcPriceUSD],
  );
  // An account that is still connecting is expected to report a balance, so
  // the total stays marked partial until it does.
  const isAccountExpected = (accountId: "SPARK" | "ARKADE" | "LIQUID" | "RGB_L1") =>
    accounts[accountId].connected ||
    accounts[accountId].status === "connecting" ||
    (isWalletUnlocking && accounts[accountId].configured);
  const isOnchainExpected =
    activeRgbAccountId === "RGB"
      ? isRlnReady ||
        rlnConnectionStatus === "connecting" ||
        (isWalletUnlocking && accounts.RGB.configured)
      : isAccountExpected("RGB_L1");
  const btcSourceStates = [
    {
      name: "On-chain",
      network: btcLayerNetworks.onchain,
      connected: isActiveRgbReady,
      expected: isOnchainExpected,
      hasData: btcBalanceRgb.data !== null,
      amount: btcOnchain,
    },
    {
      name: "Lightning",
      network: btcLayerNetworks.lightning,
      connected:
        selectedExternalLightningNode === "rln"
          ? isRlnReady
          : selectedExternalLightningNode === "nwc" || selectedExternalLightningNode === "lnd"
            ? lightningNwc.isConnected
            : false,
      expected: isExternalLightningSourceExpected({
        selectedNode: selectedExternalLightningNode,
        statusUnavailable: lightningNwc.statusUnavailable,
        rlnReady: isRlnReady,
        rlnConnecting: rlnConnectionStatus === "connecting",
        walletUnlocking: isWalletUnlocking,
        rlnConfigured: accounts.RGB.configured,
        nwcLoading: lightningNwc.isLoading,
        nwcConfigured: lightningNwc.isConfigured,
        nwcConnected: lightningNwc.isConnected,
      }),
      hasData: hasFreshExternalLightningBalance,
      amount: btcLightning,
    },
    {
      name: "Spark",
      network: btcLayerNetworks.spark,
      connected: isSparkConnected,
      expected: isAccountExpected("SPARK"),
      hasData: btcBalanceSpark.data !== null,
      amount: btcSpark,
    },
    {
      name: "Arkade",
      network: btcLayerNetworks.arkade,
      connected: isArkadeConnected,
      expected: isAccountExpected("ARKADE"),
      hasData: btcBalanceArkade.data !== null,
      amount: btcArkade,
    },
    {
      name: "Liquid",
      network: btcLayerNetworks.liquid,
      connected: isLiquidConnected,
      expected: isAccountExpected("LIQUID"),
      hasData: btcBalanceLiquid.data !== null,
      amount: btcLiquid,
    },
  ] as const;

  const btcHeadline = summarizeBtcHeadline(
    btcSourceStates.map((source) => ({
      sats: source.amount,
      network: source.network,
      active: source.connected || source.expected,
    })),
  );
  const headlineTokenValueSats = btcHeadline.fiatValued ? tokenValueSats : 0;
  const mainnetValueSats = btcHeadline.fiatSats + headlineTokenValueSats;
  const headlineMode = btcHeadlineMode(btcHeadline, mainnetValueSats);
  const headlineFormat = btcFormatFor(headlineMode === "test" ? null : "mainnet");
  const { unit, cycle, label } = headlineFormat;
  // In fiat the mixed headline shows the mainnet value alone; in BTC units it
  // adds the test sats and keeps the mainnet value as its fiat hint.
  const headlineFiatOnly = headlineMode === "mixed" && unit === "fiat";
  const btcTotal = headlineFiatOnly ? btcHeadline.fiatSats : btcHeadline.totalSats;
  const headlineTotalSats = headlineFiatOnly
    ? mainnetValueSats
    : btcHeadline.totalSats + headlineTokenValueSats;
  const { format, formatFiatValue } =
    headlineMode === "mixed"
      ? mixedHeadlineFormatters({
          headlineSats: headlineTotalSats,
          headlineFiatSats: mainnetValueSats,
          testAmounts: btcSourceStates
            .filter((source) => !isFiatValuedNetwork(source.network) && source.amount > 0)
            .map((source) => source.amount),
          format: headlineFormat.format,
          formatTest: btcFormatFor(null).format,
          formatFiatValue: headlineFormat.formatFiatValue,
        })
      : headlineFormat;
  const formatBtcAmountOnly =
    networkFilter === "all" ? format : btcFormatFor(btcLayerNetworks[networkFilter]).format;
  // The headline formatter trims decimals to fit the total, which rounds a small
  // pending amount up (759 sats read as 0.00001 BTC): format it on its own.
  const formatPendingAmount = btcFormatFor(
    btcLayerNetworks[networkFilter === "all" ? "onchain" : networkFilter],
  ).format;
  const totalBalanceUnit = unit === "fiat" ? "fiat-with-label" : unit;
  const formatTotalBalanceSecondaryFiat =
    unit === "fiat" ? (sats: number) => formatBitcoin(sats, "BTC") : formatFiatValue;

  const pendingBtcSources = btcSourceStates
    .filter((source) => source.expected && !source.hasData)
    .map((source) => source.name);
  const hasAnyResolvedBtcSource = btcSourceStates.some(
    (source) => source.expected && source.hasData,
  );
  const isBtcLoading =
    (anyConnected || isWalletUnlocking || lightningNwc.isLoading || lightningNwc.isConfigured) &&
    !hasAnyResolvedBtcSource &&
    pendingBtcSources.length > 0;
  const isBtcPartial = hasAnyResolvedBtcSource && pendingBtcSources.length > 0;
  // A sum missing some accounts is not the balance. Keep the placeholder up
  // while the rest are likely moments away; past that, show the partial sum
  // with its marker so a stuck account cannot hide the others. A partial zero
  // says nothing either way and stays a placeholder.
  const isAwaitingBtcSources = useGracePeriod(isBtcPartial, PARTIAL_BALANCE_GRACE_MS);
  const isBtcTotalUnknown =
    isBtcLoading || isAwaitingBtcSources || (isBtcPartial && btcHeadline.totalSats === 0);

  const isRgbOnchainPending = isOnchainExpected && btcBalanceRgb.data === null;
  const isSparkBtcPending = isAccountExpected("SPARK") && btcBalanceSpark.data === null;
  const isArkadeBtcPending = isAccountExpected("ARKADE") && btcBalanceArkade.data === null;
  const isLiquidBtcPending = isAccountExpected("LIQUID") && btcBalanceLiquid.data === null;
  const isExternalLightningPending =
    selectedExternalLightningNode === "rln"
      ? rlnConnectionStatus === "connecting" && rgbNodeInfo.data === null
      : selectedExternalLightningNode === "nwc" || selectedExternalLightningNode === "lnd"
        ? lightningNwc.isLoading
        : lightningNwc.isLoading;

  const displayNodeInfo =
    (isRlnReady ? rgbNodeInfo.data : null) || sparkNodeInfo.data || (isRlnReady ? nodeInfo : null);
  const balanceVisible = useWalletStore((state) => state.balanceVisible);
  const usdtHomeCardHidden = useWalletStore((state) => state.usdtHomeCardHidden);
  const setUsdtHomeCardHidden = useWalletStore((state) => state.setUsdtHomeCardHidden);
  const hiddenAssetIdSet = useMemo(() => new Set(hiddenAssetIds), [hiddenAssetIds]);
  const rgbNetwork = accounts[activeRgbAccountId].network;
  const usdtSummary = useMemo(
    () => summarizeUsdt(rgbAssets, activeRgbAccountId, rgbNetwork),
    [rgbAssets, activeRgbAccountId, rgbNetwork],
  );
  // USDT is received over RGB on-chain: the held contract, or a new RGB asset.
  const handleReceiveUsdt = useCallback(() => {
    setDepositPreSelectedAssetId(usdtSummary.rgbAssetId ?? USDT_RGB_RECEIVE_ID);
    setCurrentView("deposit");
  }, [usdtSummary.rgbAssetId, setDepositPreSelectedAssetId, setCurrentView]);
  // MetaMask-style manage sheet (⋮ next to "Your Assets"): per-asset switches
  // that hide/unhide dashboard cards.
  const [manageAssetsOpen, setManageAssetsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // How many filters are narrowing the list. Shown on the collapsed trigger so
  // a filtered list is never silently filtered — the reason the row is short
  // stays visible once the controls themselves are hidden.
  const filtersActive = (networkFilter === "all" ? 0 : 1) + (protocolFilter === "all" ? 0 : 1);

  const summaryAccountIds = [
    activeRgbAccountId,
    ...(accounts.SPARK.configured ? (["SPARK"] as const) : []),
    ...(accounts.ARKADE.configured ? (["ARKADE"] as const) : []),
    ...(shouldShowLiquidStatusTab(accounts.LIQUID) ? (["LIQUID"] as const) : []),
  ] satisfies WalletAccountId[];

  const accountStatusItems = summaryAccountIds.map((accountId) => {
    const account = accounts[accountId];
    let status =
      accountId === "RGB"
        ? rlnConnectionStatus
        : deriveDashboardConnectionStatus({
            configured: account.configured,
            adapterConnected: account.connected,
            adapterStatus: account.status,
            walletUnlocking: isWalletUnlocking,
          });
    if (status === "connected" && degradedAccountIds.has(accountId)) {
      status = "unavailable";
    }

    // Status is carried by exception, not by a ring on every chip: a healthy
    // network is neutral and only a fault or a test network takes colour. The
    // glyph inside still identifies the network, so overriding the per-network
    // chip colour here loses nothing the row was actually communicating.
    const tone = getHeaderStatusTone(status, account.network);
    const dot = tone.pending ? (
      <span
        aria-hidden
        data-testid={`dashboard-status-pending-${accountId}`}
        className="pointer-events-none absolute -inset-[3px] rounded-full border-2 border-white/8 border-t-primary/80 motion-safe:animate-spin motion-safe:[animation-duration:1.1s] motion-reduce:animate-pulse"
      />
    ) : (
      tone.dotClassName && (
        <span
          aria-hidden
          className={cn(
            "absolute -right-px -top-px size-1.5 rounded-full outline outline-2 outline-surface-base",
            tone.dotClassName,
          )}
        />
      )
    );
    const toned = (network: NetworkType) => (
      <span className="relative inline-flex shrink-0">
        <NetworkBadgeWrapper
          network={network}
          size="sm"
          className={cn(
            "!shadow-none transition-opacity duration-300 motion-reduce:transition-none",
            tone.chipClassName,
          )}
        />
        {dot}
      </span>
    );
    const icon =
      accountId === "RGB" ? (
        <span className="relative inline-flex shrink-0" data-testid="dashboard-rgb-lightning-badge">
          <NetworkBadgeWrapper
            network="RGB-LN"
            size="sm"
            className={cn(
              "!shadow-none transition-opacity duration-300 motion-reduce:transition-none",
              tone.chipClassName,
            )}
          />
          <span className="absolute -bottom-1 -right-1 rounded-full bg-surface-base p-px leading-none">
            <Icon name="bolt" className="text-icon-xs" />
          </span>
          {dot}
        </span>
      ) : accountId === "RGB_L1" ? (
        toned("RGB-L1")
      ) : accountId === "SPARK" ? (
        toned("Spark")
      ) : accountId === "ARKADE" ? (
        toned("Arkade")
      ) : (
        toned("Liquid")
      );

    const detailIcon =
      accountId === "RGB" ? (
        <div className="flex items-center -space-x-2">
          <NetworkBadgeWrapper network="RGB-LN" size="md" />
          <NetworkBadgeWrapper network="LN" size="md" />
        </div>
      ) : accountId === "RGB_L1" ? (
        <NetworkBadgeWrapper network="RGB-L1" size="lg" />
      ) : accountId === "SPARK" ? (
        <NetworkBadgeWrapper network="Spark" size="lg" />
      ) : accountId === "ARKADE" ? (
        <NetworkBadgeWrapper network="Arkade" size="lg" />
      ) : (
        <NetworkBadgeWrapper network="Liquid" size="lg" />
      );

    const dotTone =
      status === "connected"
        ? "bg-primary shadow-sm"
        : status === "connecting"
          ? "bg-warning shadow-sm animate-pulse"
          : status === "error"
            ? "bg-destructive shadow-sm"
            : status === "unavailable" && account.connected
              ? "bg-warning shadow-sm"
              : "bg-white/35";
    const meta = ACCOUNT_META[accountId];
    const statusLabel = NETWORK_STATUS_LABEL[status];
    const networkLabel = getAccountNetworkLabel(account.network, account.id);
    const connectionDetails =
      accountId === "RGB"
        ? [
            { label: "Connection", value: "RGB Lightning Node" },
            {
              label: "Server",
              value: nodeInfo?.alias || getSafeEndpointLabel(nodeUrl, "Configured RLN node"),
            },
          ]
        : accountId === "RGB_L1"
          ? [
              { label: "Connection", value: "In-browser rgb-lib wallet" },
              { label: "Indexer", value: "Esplora REST" },
            ]
          : accountId === "SPARK"
            ? [
                { label: "Connection", value: "Spark SDK" },
                { label: "Server", value: "https://api.lightspark.com" },
              ]
            : accountId === "ARKADE"
              ? [
                  { label: "Connection", value: "Arkade SDK" },
                  { label: "Server", value: "Configured Arkade server" },
                ]
              : [
                  { label: "Connection", value: "Liquid wallet" },
                  { label: "Sync", value: "Waterfalls / Esplora" },
                ];

    return {
      id: accountId,
      label: meta.shortLabel,
      state: statusLabel,
      detail:
        status === "connected"
          ? `${meta.title} is connected and available on ${networkLabel}.`
          : status === "connecting"
            ? `${meta.title} is connecting on ${networkLabel}.`
            : status === "error"
              ? `${meta.title} could not connect on ${networkLabel}.`
              : `${meta.title} is ${statusLabel.toLowerCase()} on ${networkLabel}.`,
      icon,
      detailIcon,
      dotTone,
      title: meta.title,
      description: meta.description,
      capabilityBullets: meta.capabilityBullets,
      networkLabel,
      networkBannerClassName: getAccountNetworkUi(toUiAccountNetwork(account.network))
        .bannerClassName,
      details: connectionDetails,
      accentBg: accountId === "RGB_L1" ? "bg-[var(--color-network-rgb-chip)]" : meta.accentBg,
      accentBorder: meta.accentBorder,
      // Spells out the header chip's corner dot (see getHeaderStatusTone).
      attention:
        tone.attention === "test-network"
          ? {
              tone: "warning" as const,
              message: t("walletUx.attentionTestNetwork", { network: networkLabel }),
            }
          : tone.attention === "not-connected"
            ? { tone: "danger" as const, message: t("walletUx.attentionNotConnected") }
            : undefined,
    };
  });

  const lightningNwcStatus = lightningNwc.status;
  const lightningNwcStatusUnavailable = Boolean(lightningNwc.error);
  const lightningNwcState = lightningNwcStatusUnavailable
    ? "Unavailable"
    : lightningNwcStatus?.selectionIssue === "conflict"
      ? "Choose node"
      : lightningNwcStatus?.selectedConnected
        ? "Connected"
        : lightningNwcStatus?.selectedNode
          ? "Offline"
          : lightningNwcStatus
            ? "Not configured"
            : lightningNwc.isLoading
              ? "Checking…"
              : "Unavailable";
  const lightningNwcNetwork =
    lightningNwcStatus?.selectedNode === "rln" ? accounts.RGB.network : lightningNwcStatus?.network;
  const lightningNwcNetworkLabel = lightningNwcNetwork
    ? lightningNwcNetwork === "signet"
      ? "Mutinynet"
      : `${lightningNwcNetwork.charAt(0).toUpperCase()}${lightningNwcNetwork.slice(1)}`
    : "Bitcoin";
  const lightningNwcNetworkBannerClassName =
    lightningNwcNetwork === "mainnet"
      ? "border-success/35 bg-success/10 text-success"
      : lightningNwcNetwork === "regtest"
        ? "border-danger/35 bg-danger/10 text-danger"
        : lightningNwcNetwork === "signet" || lightningNwcNetwork === "testnet"
          ? "border-warning/35 bg-warning/10 text-warning"
          : "bg-muted/40 text-white/70";
  const lightningNwcStatusItem = {
    id: "EXTERNAL_LIGHTNING" as const,
    label: "Lightning",
    state: lightningNwcState,
    detail: lightningNwcStatusUnavailable
      ? "Lightning status is temporarily unavailable. Open it to retry or reconnect."
      : lightningNwcStatus?.selectionIssue === "conflict"
        ? "Two saved external nodes need a choice. Neither balance is active or counted."
        : lightningNwcStatus?.selectedConnected
          ? `Lightning is connected on ${lightningNwcNetworkLabel}.`
          : lightningNwcStatus?.selectedNode
            ? "The selected Lightning node is configured but currently offline."
            : "Choose an RGB Lightning node or a Lightning wallet connection.",
    icon: <NetworkBadgeWrapper network="LN" size="sm" />,
    detailIcon: <NetworkBadgeWrapper network="LN" size="lg" />,
    dotTone: lightningNwcStatusUnavailable
      ? "bg-destructive shadow-sm"
      : lightningNwcStatus?.selectedConnected
        ? "bg-primary shadow-sm"
        : lightningNwcStatus === null
          ? "bg-warning shadow-sm animate-pulse"
          : "bg-white/35",
    title: `Lightning, ${lightningNwcState}`,
    description: "The selected external Bitcoin Lightning channel balance.",
    capabilityBullets:
      lightningNwcStatus?.capabilities && lightningNwcStatus.capabilities.length > 0
        ? lightningNwcStatus.capabilities
        : ["Lightning receive", "Lightning payments", "External wallet"],
    networkLabel: lightningNwcNetworkLabel,
    networkBannerClassName: lightningNwcNetworkBannerClassName,
    details: [
      {
        label: "Connection",
        value:
          lightningNwcStatus?.selectedNode === "rln"
            ? "RGB Lightning Node"
            : lightningNwcStatus?.selectedNode === "nwc"
              ? "Nostr Wallet Connect"
              : lightningNwcStatus?.selectedNode === "lnd"
                ? "Direct LND"
                : "Choose in Settings",
      },
    ],
    accentBg: "bg-warning/10",
  };
  // The Lightning chip earned its place in the header only once there is a node
  // to report on. With nothing configured it was a permanent "Not configured"
  // badge on every wallet that has never touched Lightning — header space spent
  // on an absence, which is what the quiet-header pass set out to remove. A
  // selection issue or an unreachable status still shows: those are faults on
  // something the user did set up. Discovery moved to Settings › Accounts ›
  // Lightning Node, which is always present.
  const showLightningNwcStatusItem =
    Boolean(lightningNwcStatus?.selectedNode) ||
    Boolean(lightningNwcStatus?.selectionIssue) ||
    lightningNwcStatusUnavailable;
  const paymentProviderStatusItems = showLightningNwcStatusItem
    ? [lightningNwcStatusItem, ...accountStatusItems]
    : accountStatusItems;
  const walletAssetItems = buildDashboardAssetItems({
    networkFilter,
    protocolFilter,
    btcTotal,
    btcOnchain,
    btcLightning,
    btcSpark,
    btcArkade,
    btcLiquid,
    isRgbOnchainPending,
    isExternalLightningPending,
    isSparkBtcPending,
    isArkadeBtcPending,
    isLiquidBtcPending,
    hasPendingBtc,
    isBtcLoading: isBtcTotalUnknown,
    hasFreshExternalLightningBalance,
    isAssetsLoading,
    balanceVisible,
    rgbAssets,
    collectibleLogos,
    collectibleIds,
    rgbAccountId: activeRgbAccountId,
    rgbNetwork,
    accountNativeAssets,
    liquidAssets,
    hiddenAssetIdSet,
    rlnAssetStatusById,
    formatBtcAmountOnly,
    formatDisplayAssetAmount,
    setSelectedAsset,
    setCurrentView,
  });

  const pendingAssetLayers = isAssetsLoading
    ? []
    : getPendingAssetLayers({
        accounts,
        activeRgbAccountId,
        loadedLayers: assetInventoryLoadedProtocols,
        networkFilter,
        protocolFilter,
      });
  const isRgbAssetLayerPending = pendingAssetLayers.includes(
    activeRgbAccountId === "RGB" ? "RGB_LN" : "RGB_L1",
  );
  // The headline is whole once every balance source, the asset inventory and
  // the price that values the tokens are in. Until then it must not count up
  // or announce a gain.
  const isHeadlineSettled =
    !isBtcLoading &&
    !isBtcPartial &&
    !isAssetsLoading &&
    pendingAssetLayers.length === 0 &&
    btcPriceUSD > 0;
  const animatedHeadline = useAnimatedNumber(headlineTotalSats, isHeadlineSettled);
  // The headline also moves when the price revalues the tokens in it. Only
  // bitcoin actually arriving is announced as a gain.
  const btcArrival = useAnimatedNumber(btcHeadline.totalSats, isHeadlineSettled);

  const walletAssetEmptyStates: WalletAssetListEmptyState[] = [];

  if (
    !isBtcLoading &&
    !isAssetsLoading &&
    networkFilter === "onchain" &&
    btcOnchain === 0 &&
    rgbAssets.filter((a: WalletAsset) => (a.balance as Record<string, number>)?.future > 0)
      .length === 0
  ) {
    walletAssetEmptyStates.push({
      id: "onchain-empty",
      title: "No on-chain balance",
      description: "Deposit BTC to see on-chain funds here",
      icon: <OnchainIcon className="size-8" />,
    });
  }

  // Only flag "No RGB assets found" once the user has actually connected RLN —
  // before that, an empty list is the normal state and the empty card would
  // just be noise.
  if (
    isRlnReady &&
    !isAssetsLoading &&
    !isRgbAssetLayerPending &&
    (protocolFilter === "all" || protocolFilter === "rgb") &&
    networkFilter !== "spark" &&
    networkFilter !== "arkade" &&
    networkFilter !== "liquid" &&
    rgbAssets.length === 0
  ) {
    walletAssetEmptyStates.push({ id: "rgb-empty", description: "No RGB assets found" });
  }

  const networkFilterOptions = [
    { id: "all", label: "All", icon: <AllFilterIcon glyph="apps" /> },
    ...(isRgbConnected || isRgbL1Connected
      ? [
          {
            id: "onchain",
            label: "On-chain",
            icon: <NetworkBadgeWrapper network="L1" size="sm" />,
            clusterIcon: <NetworkBadgeWrapper network="L1" size="sm" />,
          },
        ]
      : []),
    ...(isRlnReady || isSelectedExternalLightningConnected
      ? [
          {
            id: "lightning",
            label: "Lightning",
            icon: <NetworkBadgeWrapper network="LN" size="sm" />,
            clusterIcon: <NetworkBadgeWrapper network="LN" size="sm" />,
          },
        ]
      : []),
    ...(isSparkConnected
      ? [
          {
            id: "spark",
            label: "Spark",
            icon: <NetworkBadgeWrapper network="Spark" size="sm" />,
            clusterIcon: <NetworkBadgeWrapper network="Spark" size="sm" />,
          },
        ]
      : []),
    ...(isArkadeConnected
      ? [
          {
            id: "arkade",
            label: "Arkade",
            icon: <NetworkBadgeWrapper network="Arkade" size="sm" />,
            clusterIcon: <NetworkBadgeWrapper network="Arkade" size="sm" />,
          },
        ]
      : []),
    ...(isLiquidConnected
      ? [
          {
            id: "liquid",
            label: "Liquid",
            icon: <NetworkBadgeWrapper network="Liquid" size="sm" />,
            clusterIcon: <NetworkBadgeWrapper network="Liquid" size="sm" />,
          },
        ]
      : []),
  ];

  return (
    <div className="relative isolate h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      {/* Halo background — slow, heavily-blurred brand-color glows drifting
          behind the dashboard content ("lava lamp"). kaleido-ui's HaloBackdrop
          is decorative, sits at -z-10 (the root's `isolate` keeps it above the
          root's own bg-background but below all content) and stops moving
          under prefers-reduced-motion. */}
      <HaloBackdrop />
      <PageHeader
        className="bg-transparent shadow-none backdrop-blur-none"
        left={
          <a
            href="https://kaleidoswap.com/"
            target="_blank"
            rel="noreferrer"
            aria-label="KaleidoSwap"
            className="inline-flex shrink-0 items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
          >
            <KaleidoswapLogo className="h-8 w-auto max-w-[clamp(112px,38vw,148px)] text-foreground" />
          </a>
        }
        right={
          <NetworkStatusHeader
            accounts={paymentProviderStatusItems}
            renderDashboard={(accountId) => (
              <Suspense fallback={null}>
                <NetworkMiniDashboard accountId={accountId} />
              </Suspense>
            )}
            onEdit={(accountId) => {
              // NWC has a status-aware account screen of its own, so its chip
              // goes straight there; every other account keeps the shared
              // settings route.
              if (accountId === "EXTERNAL_LIGHTNING") {
                openNetworkSettings("settings-lightning-nwc");
                return;
              }
              openNetworkSettings(ACCOUNT_SETTINGS_VIEW[accountId]);
            }}
          />
        }
      />
      {/* Under-header scrim — fixed to the top of the page (sibling of the
          ScrollArea, so it never scrolls). Sits above the scrolling content
          (z-20) but below the sticky header (z-header = 50): cards fade
          darker as they slide under the transparent header zone, keeping the
          status tabs legible without giving the header its own backdrop. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 z-20 h-24 bg-gradient-to-b from-background via-background/70 to-transparent"
      />
      {/* Main Content Scroll Area */}
      <ScrollArea className="flex-1" viewportAs="main" viewportClassName="pb-28">
        {intentsSwaps.length > 0 && (
          <div className="mx-3 mt-2 empty:hidden">
            <ArkadeIntentsAttentionBanner
              swaps={intentsSwaps}
              onOpen={(id) => {
                requestIntentsSwapDetail(id);
                setCurrentView("activity-list");
              }}
            />
          </div>
        )}
        {makerSwaps.length > 0 && (
          <div className="mx-3 mt-2 empty:hidden">
            <MakerRefundAttentionBanner
              swaps={makerSwaps}
              onOpen={(id) => {
                requestMakerSwapDetail(id, { review: true });
                setCurrentView("activity-list");
              }}
            />
          </div>
        )}
        {showDegradedBanner && (
          <div className="mx-3 mt-2 rounded-xl border border-warning/30 bg-warning/10 p-3">
            <div className="flex items-start gap-2.5">
              <Icon name="warning" className="mt-0.5 shrink-0 text-icon-md text-warning" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-foreground">
                  {degradedLabels.length === 1
                    ? t("arkadeLive.notResponding", { name: degradedLabel })
                    : t("arkadeLive.someAccountsNotResponding")}
                </p>
                <p className="mt-0.5 text-xs text-white/60">
                  Some balances and assets couldn’t be loaded.
                </p>
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  disabled={isRefreshing}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-warning/30 bg-warning/10 px-3 py-1.5 text-xs font-semibold text-warning transition-colors hover:bg-warning/20 disabled:opacity-60"
                >
                  <Icon
                    name="refresh"
                    className={`text-icon-sm${isRefreshing ? " ks-refresh-spin animate-spin" : ""}`}
                  />
                  {isRefreshing ? "Retrying…" : "Retry"}
                </button>
              </div>
              <button
                type="button"
                onClick={() => setDismissedDegradedKey(degradedKey)}
                aria-label="Dismiss"
                className="shrink-0 rounded-md p-1 text-white/40 transition-colors hover:bg-white/10 hover:text-white/70"
              >
                <Icon name="close" className="text-icon-sm" />
              </button>
            </div>
          </div>
        )}
        <RgbL1PreviousDataBanner connected={isRgbL1Connected} />
        <RgbL1OutdatedBanner connected={isRgbL1Connected} />
        <RetiredUsdtBanner />
        <LiquidConnectionBanner
          configured={accounts.LIQUID.configured}
          connected={isLiquidConnected}
          connecting={
            accounts.LIQUID.status === "connecting" ||
            (isWalletUnlocking && accounts.LIQUID.configured)
          }
        />
        <TestFundsCard />
        {/* Unified Hero Card — tightened vertical rhythm so the balance card
            takes less of the viewport. */}
        <div className="px-3 pt-1 pb-4 mt-1">
          <div className="dashboard-total-balance">
            <BalanceBreakdown
              actionLabels={{ receive: t("walletUx.receive"), send: t("walletUx.send") }}
              compact
              btcOnchain={btcOnchain}
              btcLightning={btcLightning}
              externalLightningAvailable={hasExternalLightningBreakdownBalance}
              btcSpark={btcSpark}
              btcArkade={btcArkade}
              btcLiquid={btcLiquid}
              totalBTC={animatedHeadline.value}
              tokenValueSats={headlineTokenValueSats}
              rgbAssets={rgbAssets}
              accounts={{
                ...accounts,
                RGB: {
                  ...accounts.RGB,
                  connected: isRlnReady,
                  configured: isRlnReady,
                },
              }}
              nodeInfo={displayNodeInfo}
              balanceVisible={balanceVisible}
              format={format}
              formatFiatValue={formatTotalBalanceSecondaryFiat}
              unit={totalBalanceUnit}
              label={label}
              cycle={cycle}
              isLoading={isBtcTotalUnknown}
              isPartial={isBtcPartial}
              btcOnchainPending={isRgbOnchainPending}
              btcLightningPending={
                hasExternalLightningBreakdownBalance && isExternalLightningPending
              }
              btcSparkPending={isSparkBtcPending}
              btcArkadePending={isArkadeBtcPending}
              btcLiquidPending={isLiquidBtcPending}
              onRefresh={handleRefresh}
              isRefreshing={isRefreshing}
              onNavigate={setCurrentView}
            />
            {balanceVisible && btcArrival.positiveDelta !== null && (
              <div className="mt-1.5 flex justify-center">
                <span
                  key={btcArrival.pulseKey}
                  className="fv-delta-rise inline-flex items-center gap-1 rounded-full bg-primary/15 px-2.5 py-0.5 text-xs font-bold text-primary tabular-nums"
                >
                  +{formatPendingAmount(btcArrival.positiveDelta)}
                </span>
              </div>
            )}
            {balanceVisible && btcPendingSat > 0 && (
              <div className="mt-2 flex justify-center">
                <span
                  data-testid="dashboard-btc-pending"
                  className="inline-flex items-center gap-1 rounded-full bg-warning/10 px-2.5 py-1 text-xs font-medium text-warning tabular-nums"
                >
                  <Icon name="schedule" className="text-icon-sm" />
                  {t("walletUx.btcIncoming", { amount: formatPendingAmount(btcPendingSat) })}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* RGB-L1 connects on first use, so a configured account is enough. Once
            the wallet holds USDT over RGB it is a regular asset in the list. */}
        {(accounts.RGB_L1.configured || isRgbL1Connected || isRlnReady) &&
          !isAssetsLoading &&
          !isRgbAssetLayerPending &&
          !usdtSummary.holdsRgbUsdt &&
          !usdtHomeCardHidden && (
            <div className="px-3 pb-4">
              <UsdtHomeCard
                onReceive={handleReceiveUsdt}
                onHide={() => setUsdtHomeCardHidden(true)}
                testNetworkLabel={
                  (accounts.RGB_L1.configured || isRgbL1Connected) &&
                  accounts.RGB_L1.network !== "mainnet"
                    ? getAccountNetworkLabel(accounts.RGB_L1.network, "RGB_L1")
                    : undefined
                }
              />
            </div>
          )}

        <div className="px-5 mb-3 flex items-center justify-between gap-2">
          {collectibleAssets.length > 0 ? (
            <div
              className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.04] p-0.5"
              role="tablist"
              data-testid="dashboard-asset-views"
            >
              {(
                [
                  ["assets", t("rgbUx.yourAssets")],
                  ["collectibles", "Collectibles"],
                ] as const
              ).map(([view, label]) => {
                const isSelected = (view === "collectibles") === showCollectibles;
                return (
                  <button
                    key={view}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setAssetView(view)}
                    data-testid={`dashboard-view-${view}`}
                    className={cn(
                      "rounded-full px-2.5 py-1 text-xxs font-bold uppercase tracking-widest transition-colors",
                      isSelected
                        ? "bg-white/[0.12] text-foreground"
                        : "text-muted-foreground hover:text-foreground/80",
                    )}
                  >
                    {label}
                    {view === "collectibles" && (
                      <span className="ml-1.5 text-muted-foreground">
                        {collectibleAssets.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <span
              data-testid="dashboard-assets-heading"
              className="text-xs font-bold uppercase tracking-widest text-foreground/80"
            >
              {t("rgbUx.yourAssets")}
            </span>
          )}
          {/* Filters are collapsed by default and open in place, under the
              heading they belong to. */}
          <div
            className={`flex shrink-0 items-center gap-1 ${showCollectibles ? "invisible" : ""}`}
          >
            <button
              type="button"
              onClick={() => setFiltersOpen((open) => !open)}
              aria-expanded={filtersOpen}
              aria-label={`${filtersActive ? String(filtersActive) : "All"}, ${filtersOpen ? "hide filters" : "show filters"}`}
              data-testid="dashboard-filters-toggle"
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xxs font-bold uppercase tracking-widest transition-colors",
                filtersActive > 0
                  ? "border-primary/35 bg-primary/15 text-primary hover:bg-primary/20"
                  : "border-transparent bg-white/[0.06] text-muted-foreground hover:bg-white/[0.1] hover:text-foreground",
              )}
            >
              <Icon name="tune" className="text-icon-xs" />
              {filtersActive ? String(filtersActive) : "All"}
            </button>
            <button
              type="button"
              onClick={() => setManageAssetsOpen(true)}
              title="Manage asset list"
              aria-label="Manage asset list"
              className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground"
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className="size-4">
                <circle cx="12" cy="5" r="1.9" />
                <circle cx="12" cy="12" r="1.9" />
                <circle cx="12" cy="19" r="1.9" />
              </svg>
            </button>
          </div>
        </div>
        {filtersOpen && !showCollectibles && (
          <div className="px-5 mb-4 flex items-center gap-3">
            <FitFilterDropdown
              label="Network"
              compact
              value={networkFilter}
              onChange={(value) => setNetworkFilter(value as NetworkFilter)}
              onOpenPanelHeightChange={(height) =>
                setSelectorPanelHeights((current) => ({ ...current, network: height }))
              }
              options={networkFilterOptions}
            />

            <FitFilterDropdown
              label="Asset"
              compact
              value={protocolFilter}
              onChange={(value) => setProtocolFilter(value as ProtocolFilter)}
              onOpenPanelHeightChange={(height) =>
                setSelectorPanelHeights((current) => ({ ...current, asset: height }))
              }
              options={[
                { id: "all", label: "All", icon: <AllFilterIcon glyph="apps" /> },
                {
                  id: "btc",
                  label: "BTC",
                  icon: <BtcAssetChip />,
                  clusterIcon: <BtcAssetChip />,
                },
                ...(isRgbConnected || isRgbL1Connected
                  ? [
                      {
                        id: "rgb",
                        label: "RGB",
                        icon: <NetworkBadgeWrapper network="RGB20" size="sm" />,
                        clusterIcon: <NetworkBadgeWrapper network="RGB20" size="sm" />,
                      },
                    ]
                  : []),
                ...(isSparkConnected
                  ? [
                      {
                        id: "spark",
                        label: "Spark",
                        icon: <NetworkBadgeWrapper network="Spark" size="sm" />,
                        clusterIcon: <NetworkBadgeWrapper network="Spark" size="sm" />,
                      },
                    ]
                  : []),
                ...(isArkadeConnected
                  ? [
                      {
                        id: "arkade",
                        label: "Arkade",
                        icon: <NetworkBadgeWrapper network="Arkade" size="sm" />,
                        clusterIcon: <NetworkBadgeWrapper network="Arkade" size="sm" />,
                      },
                    ]
                  : []),
                ...(isLiquidConnected
                  ? [
                      {
                        id: "liquid",
                        label: "Liquid",
                        icon: <NetworkBadgeWrapper network="Liquid" size="sm" />,
                        clusterIcon: <NetworkBadgeWrapper network="Liquid" size="sm" />,
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        )}

        {showCollectibles && (
          <div className="px-4">
            <CollectibleGrid
              assets={collectibleAssets}
              imageUrls={collectibleMediaUrls}
              balanceVisible={balanceVisible}
              onOpen={(asset) => {
                setSelectedAsset(mapAssetViewToWalletAsset(asset));
                setCurrentView("asset-detail");
              }}
            />
          </div>
        )}
        <div
          className={`px-4 ${showCollectibles ? "hidden" : ""}`}
          data-testid="dashboard-asset-list"
        >
          <WalletAssetList
            hideHeader
            bottomSpacer={false}
            className="wallet-asset-list-polished [&_.mt-1.flex-nowrap]:-space-x-2 [&_.mt-1.flex-nowrap]:gap-0 [&_[data-asset-network-badge]]:hidden"
            items={walletAssetItems}
            isLoading={isAssetsLoading}
            emptyStates={walletAssetEmptyStates}
          />
          {/* Accounts still loading keep a placeholder row, so their cards
              take a reserved slot instead of popping in after the rest. */}
          {pendingAssetLayers.length > 0 && (
            <WalletAssetList
              hideHeader
              bottomSpacer={false}
              className="mt-3"
              items={[]}
              isLoading
              loadingRows={pendingAssetLayers.length}
            />
          )}
        </div>
        {selectorBottomSpacer > 0 && <div aria-hidden style={{ height: selectorBottomSpacer }} />}
      </ScrollArea>

      {/* Bottom Navigation */}
      <BottomNav
        activeView="dashboard"
        items={bottomNavItems}
        onChange={setCurrentView}
        className="[&>div]:justify-between [&>div]:px-2"
      />

      {/* Must stay AFTER BottomNav: the built CSS gives --z-modal and --z-nav
          the same value, so DOM order is what keeps the open sheet above the
          navbar. */}
      <ManageAssetsSheet open={manageAssetsOpen} onClose={() => setManageAssetsOpen(false)} />

      <BetaNoticeDialog />
      <WhatsNewNotice />

      {/* Visual Polish: short fade so the last asset slips behind the nav
          without leaving a tall dead band above it. */}
      <div className="fixed bottom-0 left-0 right-1 h-20 bg-gradient-to-t from-background to-transparent pointer-events-none z-20"></div>
    </div>
  );
}
