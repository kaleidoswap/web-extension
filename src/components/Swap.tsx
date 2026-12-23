import type { WalletAccounts } from "@/lib/wallet/accounts";
import {
  SWAP_NETWORK_CHOICES,
  isSwapNetworkChoice,
  type SwapEnvironment,
  type SwapNetworkChoice,
} from "@/lib/swap/environments";
import { useMakerNetworkState } from "@/hooks/use-maker-network-state";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  ASSET_CATEGORY_LABELS,
  calculateMaxOutboundHtlcMsat,
  clampInputToMaxAmount,
  DEFAULT_ACTIVE_ASSET_CATEGORIES,
  findPair,
  formatAmountForWarning,
  formatSettledOutputAmount,
  getSwapAmountUnit,
  formatRawAmountForInput,
  getActivePairForTicker,
  getAssetCategoryForAsset,
  getAssetId,
  getIdentifiedSwapAssetId,
  filterPairsByChannelLiquidity,
  getAssetNetworkForPair,
  getDisplayUnitForAsset,
  getInputPrecision,
  getMaxHtlcWarning,
  getFlashnetStoreAsset,
  getPairAssetForOption,
  getSwapAssetOptionId,
  getSwapPairIdentity,
  getVenueCounts,
  isBtcTicker,
  isFlashnetPair,
  isQuoteValid,
  MSATS_PER_SAT,
  parseInputToApiAmount,
  type SwapPair,
  type SwapPairAsset,
  type SwapChannel,
  type SwapStep,
  type SwapVenueFilter,
} from "@/components/swap/swap-model";
import { useToast, type AssetSelectorOption } from "kaleido-ui";
import { usePolling } from "@/hooks/use-polling";
import { sparkRoute, SPARK_SWAP_ASSETS } from "@/lib/swap/orchestra-spark";
import { invalidate as invalidateQueryCache } from "@/lib/runtime/query-cache";
import { resetAssetsCacheLatch } from "@/store/slices/assets.slice";
import { useSwapData } from "@/hooks/use-swap-data";
import { useSwapExecution } from "@/hooks/use-swap-execution";
import { useSwapQuote } from "@/hooks/use-swap-quote";
import { useRgbChannels } from "@/hooks/use-rgb-channels";
import { useBalance } from "@/hooks/use-balance";
import { MakerSwapFundingError, useMakerSwap } from "@/hooks/use-maker-swap";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { requestMakerSwapDetail } from "@/lib/swap/maker-swap-request";
import { log } from "@/lib/log";
import { applyAmountFieldEdit, focusedInputWithValue, groupWholeUnits } from "@/lib/assets/amounts";

import { RGB_HTLC_MIN_SAT } from "./deposit/amount-helpers";
import { SwapInputStep } from "./swap/SwapInputStep";
import { SwapReview } from "./swap/SwapReview";
import { SwapProgress } from "./swap/SwapProgress";
import { SwapFailed } from "./swap/SwapFailed";
import { SwapSuccess } from "./swap/SwapSuccess";
import { SwapScreenFrame } from "./swap/SwapScreenFrame";
import { SwapNetworkSelect } from "./swap/SwapNetworkChoice";
import { SwapLoading, SwapUnavailableState } from "./swap/SwapAvailability";
import { swapUnavailable } from "./swap/swap-availability";
import { connectedSwapEnvironments } from "@/lib/swap/connected-environments";
import { MakerSwapInput } from "./swap/MakerSwapInput";
import { MakerSwapProgress } from "./swap/MakerSwapProgress";
import { ArkadeIntentsSwapDetail } from "./intents/ArkadeIntentsSwapDetail";
import {
  prepareArkadeMakerSwap,
  validateArkadeMakerQuote,
  executeArkadeMakerQuote,
  type ArkadeMakerQuote,
} from "./swap/arkade-maker-swap";
import { MakerSwapReview } from "./swap/MakerSwapReview";
import { MakerSwapsInProgress } from "./swap/MakerSwapsInProgress";
import {
  amountProblem,
  type AmountLimitProblem,
  formatSats,
  parseUsdtInput,
  chainSwapAssets,
  submarineSourceOf,
  USDT_DECIMALS,
  LIQUID_FEE_RESERVE_SAT,
  unitsToInput,
} from "./swap/btc-lightning-model";
import {
  ASSET_ROUTE_PROBLEM_TEXT,
  assetRouteFeeTermsText,
  assetRouteLimitsText,
  assetRouteProblem,
  makerErrorText,
  assetRouteReady,
  usesLiquidFees,
  walletPaysLiquidFees,
  estimateMakerRoute,
  findMakerRoute,
  isAssetRoute,
  makerAssetOf,
  makerEndpointNetwork,
  makerLimits,
  makerOptionId,
  makerSendForDebit,
  parseMakerOptionId,
  readMakerTerms,
  reversePayer,
  sameEndpoint,
  submarineLockupFor,
  type MakerEndpoint,
  type MakerEstimate,
  type MakerRoute,
} from "./swap/maker-routes";
import {
  getSwapSelectorCategories,
  getSwapSelectorNetworkMetadata,
  getSwapSelectorNetworks,
  getSwapSelectorQuickAssets,
  toPickerOptions,
  type SwapSelectorNetwork,
} from "./swap/swap-selector-options";

import { makerAssetArtwork, swapArtworkAccount, swapAssetLogo } from "./swap/swap-asset-logo";

type SwapSelectorOption = Omit<AssetSelectorOption, "id" | "network"> & {
  id: string;
  network: SwapSelectorNetwork;
  pairId: string;
  pair: SwapPair;
  asset: SwapPairAsset;
};

/**
 * A maker-rs v2 endpoint in the asset picker: an asset held by one of this
 * wallet's accounts. Listed beside the RFQ options; picking one on each side
 * selects a route between the user's own accounts.
 */
type MakerSelectorOption = Omit<AssetSelectorOption, "id" | "network"> & {
  id: string;
  network: SwapSelectorNetwork;
  makerEndpoint: MakerEndpoint;
};

type AnySelectorOption = SwapSelectorOption | MakerSelectorOption;

const swapUiLog = log.scope("SwapUI");

/** What the picker shows a row as. An RFQ row and a maker row with the same key are one row. */
function optionKey(option: { ticker: string; network: SwapSelectorNetwork }): string {
  return `${option.ticker.toUpperCase()}|${option.network}`;
}

function buildMakerSelectorOption(
  endpoint: MakerEndpoint,
  environment: string,
): MakerSelectorOption {
  const network = makerEndpointNetwork(endpoint);
  const usdt = endpoint.ticker === "USDT";
  const artwork = makerAssetArtwork(makerAssetOf(endpoint), environment);
  return {
    id: makerOptionId(endpoint),
    ticker: endpoint.ticker,
    name: usdt ? "Tether USD" : "Bitcoin",
    icon: swapAssetLogo(endpoint.ticker, network, artwork.assetNetwork, artwork.assetId),
    network,
    venue: "maker",
    category: usdt ? "stablecoins" : null,
    categoryLabel: usdt ? ASSET_CATEGORY_LABELS.stablecoins : undefined,
    makerEndpoint: endpoint,
    ...getSwapSelectorNetworkMetadata(network),
  };
}

function uniqueEndpoints(endpoints: MakerEndpoint[]): MakerEndpoint[] {
  return endpoints.filter(
    (endpoint, index) => endpoints.findIndex((other) => sameEndpoint(other, endpoint)) === index,
  );
}

export function Swap() {
  const accounts = useWalletStore((state) => state.accounts);
  const chosenEnvironment = useWalletStore((state) => state.swapEnvironment);
  const setSwapEnvironment = useWalletStore((state) => state.setSwapEnvironment);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const {
    state: networkState,
    failed: networkStateFailed,
    reload: reloadNetworkState,
  } = useMakerNetworkState(accounts);
  const [busy, setBusy] = useState(false);
  const availableEnvironments = useMemo(
    () => connectedSwapEnvironments(accounts, networkState),
    [accounts, networkState],
  );
  // Never asked here: mainnet by default, or the only swap network the
  // wallet's accounts use. A wallet with test accounts switches it in the header.
  const testAccounts = availableEnvironments.some((env) => env !== "mainnet");
  const offered = availableEnvironments.filter(isSwapNetworkChoice);
  const environment: SwapEnvironment = !testAccounts
    ? "mainnet"
    : isSwapNetworkChoice(chosenEnvironment)
      ? chosenEnvironment
      : offered.length === 1
        ? offered[0]
        : "mainnet";
  const scopedAccounts = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(accounts).map(([id, account]) => {
          const network = networkState?.swapEnvironments?.[id];
          return [id, { ...account, connected: account.connected && network === environment }];
        }),
      ) as WalletAccounts,
    [accounts, environment, networkState],
  );
  // Remount the entire quote/review state when account identity or environment changes.
  const scope = JSON.stringify(
    Object.values(accounts).map(({ id, network, networkChangedAt, connected }) => [
      id,
      network,
      networkChangedAt,
      connected,
    ]),
  );
  const activeScope = useRef<{ key: string; accounts: WalletAccounts } | null>(null);
  if (!busy && networkState && environment)
    activeScope.current = {
      key: `${environment}:${scope}:${JSON.stringify(networkState.swapEnvironments)}`,
      accounts: scopedAccounts,
    };
  const active = activeScope.current;

  const networkBadge = testAccounts ? (
    <SwapNetworkSelect environment={environment} disabled={busy} onChange={setSwapEnvironment} />
  ) : null;
  const switchTo =
    SWAP_NETWORK_CHOICES.find((choice) => choice !== environment && offered.includes(choice)) ??
    null;
  return active && environment && (networkState || busy) ? (
    <EnvironmentSwap
      key={active.key}
      environment={environment}
      scopedAccounts={active.accounts}
      onBusyChange={setBusy}
      networkBadge={networkBadge}
      switchTo={switchTo}
      onSwitchNetwork={setSwapEnvironment}
      onReloadNetworks={reloadNetworkState}
    />
  ) : (
    // Header and navigation stay, so a slow or failed answer never traps the user.
    <SwapScreenFrame
      step="input"
      networkBadge={networkBadge}
      onBack={() => {}}
      onNavigate={setCurrentView}
    >
      {networkStateFailed ? (
        <SwapUnavailableState
          unavailable={{ reason: "load-failed" }}
          environment={environment}
          switchTo={null}
          onSwitchNetwork={setSwapEnvironment}
          onRetry={reloadNetworkState}
          onManageAccounts={() => setCurrentView("settings")}
        />
      ) : (
        <SwapLoading onRetry={reloadNetworkState} />
      )}
    </SwapScreenFrame>
  );
}

function EnvironmentSwap({
  environment,
  scopedAccounts,
  onBusyChange,
  networkBadge,
  switchTo,
  onSwitchNetwork,
  onReloadNetworks,
}: {
  environment: SwapEnvironment;
  scopedAccounts: WalletAccounts;
  onBusyChange: (busy: boolean) => void;
  networkBadge: ReactNode;
  switchTo: SwapNetworkChoice | null;
  onSwitchNetwork: (environment: SwapNetworkChoice) => void;
  onReloadNetworks: () => void;
}) {
  const accounts = scopedAccounts;
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const goBack = useWalletStore((state) => state.goBack);
  const selectedAsset = useWalletStore((state) => state.selectedAsset);
  const bitcoinUnit = useWalletStore((state) => state.bitcoinUnit);
  const setBitcoinUnit = useWalletStore((state) => state.setBitcoinUnit);
  const allAssetInventory = useWalletStore((state) => state.assetInventory);
  const assetInventoryLoadedProtocols = useWalletStore(
    (state) => state.assetInventoryLoadedProtocols,
  );
  const assetInventory = useMemo(
    () =>
      allAssetInventory.filter(
        (asset) =>
          accounts[asset.accountId].connected &&
          asset.accountNetwork === accounts[asset.accountId].network &&
          asset.accountNetworkChangedAt === accounts[asset.accountId].networkChangedAt,
      ),
    [accounts, allAssetInventory],
  );
  const loadAssets = useWalletStore((state) => state.loadAssets);
  useEffect(() => {
    void loadAssets({ force: true });
  }, [loadAssets]);
  const rlnConnected = accounts.RGB.connected;
  const sparkConnected = environment === "mainnet" && accounts.SPARK.connected;

  // The maker-rs v2 venue (Settings → Experimental) adds routes between the
  // wallet's own accounts; without it the screen lists RFQ pairs only.
  const [makerRefreshKey, setMakerRefreshKey] = useState(0);
  const maker = useMakerSwap(makerRefreshKey, environment, scopedAccounts);
  const [makerReviewRoute, setMakerReviewRoute] = useState<MakerRoute | null>(null);
  const [makerReview, setMakerReview] = useState<MakerEstimate | null>(null);
  /** What the review showed leaving the source, for the swap it created. */
  const [makerReviewedDebit, setMakerReviewedDebit] = useState<{
    swapId: string;
    amount: number;
  } | null>(null);
  // Activity opens a swap's details on their own screen (MakerSwapDetail);
  // here a swap is opened from this screen's own list or after a confirm.
  const [makerSwapId, setMakerSwapId] = useState<string | null>(null);
  const [intentsQuote, setIntentsQuote] = useState<ArkadeMakerQuote | null>(null);
  const [intentsSwapId, setIntentsSwapId] = useState<string | null>(null);
  const makerActionPending = useRef(false);
  const [makerBusy, setMakerBusy] = useState(false);
  const [makerStartError, setMakerStartError] = useState<string | null>(null);
  // BTC on an RLN pair leaves through the node's Lightning channels.
  const { lightningBalance: rlnLightningBalanceSat, refetch: refetchBalance } = useBalance({
    enabled: rlnConnected,
    refreshInterval: 30_000,
  });
  const { t } = useTranslation();
  const { toast } = useToast();

  const [step, setStep] = useState<SwapStep>(() => (makerSwapId ? "processing" : "input"));
  useEffect(() => {
    onBusyChange(step === "processing" || makerBusy || intentsSwapId !== null);
    return () => onBusyChange(false);
  }, [onBusyChange, step, makerBusy, intentsSwapId]);
  const [fromInput, setFromInput] = useState("");
  const [selectedPercentage, setSelectedPercentage] = useState<number | null>(null);
  const [fromAssetOptionId, setFromAssetOptionId] = useState<string | null>(null);
  const [toAssetOptionId, setToAssetOptionId] = useState<string | null>(null);
  const { channels } = useRgbChannels({
    enabled: rlnConnected,
    intervalMs: 10_000,
  });

  const {
    pairs,
    visiblePairs: venueFilteredPairs,
    venueFilter,
    setVenueFilter,
    flashnetUnavailable,
    makerUnavailable,
    isInitializing,
    initError,
    reload,
    fromTicker,
    setFromTicker,
    toTicker,
    setToTicker,
    nodePubkey,
    setNodePubkey,
  } = useSwapData({
    rlnConnected,
    sparkConnected,
    selectedAssetTicker: selectedAsset?.ticker ?? null,
  });

  const maxOutboundHtlcMsat = useMemo(
    () => calculateMaxOutboundHtlcMsat(channels as SwapChannel[], RGB_HTLC_MIN_SAT),
    [channels],
  );

  // Channel-aware tradability filter — hides KaleidoSwap pairs the maker
  // can't actually fulfil because the user (and symmetrically the maker)
  // have no channel for the requested asset. Without this gate, the user
  // can pick an unsupported asset, get a quote, then fail at /swaps/init
  // with "Insufficient liquidity for rgb:...".
  // Flashnet pairs pass through unchanged — their gating is min-amount
  // based and handled by Orchestra.
  //
  // We compute the tradable subset off the full `pairs` list (not the
  // venue-filtered one) so the per-venue tab counts reflect *real*
  // tradable pairs, not "pairs that exist on this venue but you can't
  // actually trade right now".
  const tradablePairs = useMemo(
    () => filterPairsByChannelLiquidity(pairs, channels as SwapChannel[]),
    [channels, pairs],
  );
  const visiblePairs = useMemo(
    () => filterPairsByChannelLiquidity(venueFilteredPairs, channels as SwapChannel[]),
    [channels, venueFilteredPairs],
  );

  // Per-venue pair counts drive the tab strip — when only one venue has
  // pairs at all, we hide the strip entirely (single-tab UI is just noise).
  // Tab counts reflect tradable pairs only — surfacing "12 KaleidoSwap"
  // when the user can actually trade zero of them would be misleading.
  const venueCounts = useMemo(() => getVenueCounts(tradablePairs), [tradablePairs]);
  const showVenueTabs = venueCounts.kaleidoswap > 0 && venueCounts.flashnet > 0;

  const buildSelectorOption = useCallback(
    (pair: SwapPair, asset: SwapPairAsset): SwapSelectorOption => {
      const network = getAssetNetworkForPair(pair, asset);
      const category = getAssetCategoryForAsset(visiblePairs, asset);
      const account = swapArtworkAccount(network);
      return {
        id: getSwapAssetOptionId(pair, asset),
        pairId: getSwapPairIdentity(pair),
        pair,
        asset,
        ticker: asset.ticker,
        name: asset.name ?? asset.ticker,
        icon: swapAssetLogo(
          asset.ticker,
          network,
          account ? accounts[account].network : undefined,
          getIdentifiedSwapAssetId(asset) ?? null,
        ),
        network,
        protocol: asset.protocol,
        venue: pair.venue,
        assetId: getAssetId(asset),
        category,
        categoryLabel: category ? ASSET_CATEGORY_LABELS[category] : undefined,
        ...getSwapSelectorNetworkMetadata(network),
      };
    },
    [accounts, visiblePairs],
  );

  const rfqFromOptions = useMemo<SwapSelectorOption[]>(() => {
    const byId = new Map<string, SwapSelectorOption>();
    for (const pair of visiblePairs) {
      for (const asset of [pair.base, pair.quote]) {
        const option = buildSelectorOption(pair, asset);
        if (!byId.has(option.id)) byId.set(option.id, option);
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.ticker.localeCompare(b.ticker));
  }, [buildSelectorOption, visiblePairs]);

  // Maker sources join the list. One that shows exactly like an RFQ row (BTC
  // on Spark, BTC on the Lightning node) is that row: picking it offers both
  // venues' destinations, so the alias records which maker endpoint it is.
  const { fromAssetSelectorOptions, makerAliasById } = useMemo(() => {
    const rfqIdByKey = new Map(rfqFromOptions.map((option) => [optionKey(option), option.id]));
    const alias = new Map<string, MakerEndpoint>();
    const merged: AnySelectorOption[] = [...rfqFromOptions];
    for (const endpoint of uniqueEndpoints(maker.routes.map((route) => route.from))) {
      const option = buildMakerSelectorOption(endpoint, environment);
      const rfqId = rfqIdByKey.get(optionKey(option));
      if (rfqId) alias.set(rfqId, endpoint);
      else merged.push(option);
    }
    // Stable sort: within a ticker, RFQ rows keep their place ahead of maker rows.
    merged.sort((a, b) => a.ticker.localeCompare(b.ticker));
    return { fromAssetSelectorOptions: merged, makerAliasById: alias };
  }, [environment, maker.routes, rfqFromOptions]);

  /** The picker id for a maker endpoint as a source: its RFQ twin when it has one. */
  const sourceOptionIdFor = useCallback(
    (endpoint: MakerEndpoint): string => {
      for (const [id, aliased] of makerAliasById) {
        if (sameEndpoint(aliased, endpoint)) return id;
      }
      return makerOptionId(endpoint);
    },
    [makerAliasById],
  );

  const makerEndpointOf = useCallback(
    (optionId: string | null | undefined): MakerEndpoint | null =>
      parseMakerOptionId(optionId) ?? (optionId ? (makerAliasById.get(optionId) ?? null) : null),
    [makerAliasById],
  );

  const makerDestinationsFor = useCallback(
    (from: MakerEndpoint | null): MakerSelectorOption[] =>
      from
        ? maker.routes
            .filter((route) => sameEndpoint(route.from, from))
            .map((route) => buildMakerSelectorOption(route.to, environment))
        : [],
    [environment, maker.routes],
  );
  const pickerFromOptions = useMemo(
    () => toPickerOptions(fromAssetSelectorOptions),
    [fromAssetSelectorOptions],
  );
  const fromSelectorNetworks = useMemo(
    () => getSwapSelectorNetworks(pickerFromOptions),
    [pickerFromOptions],
  );
  const fromSelectorQuickAssets = useMemo(
    () => getSwapSelectorQuickAssets(pickerFromOptions),
    [pickerFromOptions],
  );
  const fromSelectorCategories = useMemo(
    () => getSwapSelectorCategories(pickerFromOptions),
    [pickerFromOptions],
  );

  const resolvedFromOption = useMemo(() => {
    // 1. Explicit option ID takes priority
    if (fromAssetOptionId) {
      const byId = fromAssetSelectorOptions.find((o) => o.id === fromAssetOptionId);
      if (byId) return byId;
    }

    // 2. Resolve from the active pair these tickers form so both sides
    //    come from the same venue (prevents e.g. KaleidoSwap BTC + Spark USDB mismatch)
    const activePair = findPair(visiblePairs, fromTicker, toTicker);
    if (activePair) {
      const fromAsset = activePair.base.ticker === fromTicker ? activePair.base : activePair.quote;
      const optionId = getSwapAssetOptionId(activePair, fromAsset);
      const byPair = fromAssetSelectorOptions.find((o) => o.id === optionId);
      if (byPair) return byPair;
    }

    // 3. Final fallback: first option with matching ticker
    return fromAssetSelectorOptions.find((o) => o.ticker === fromTicker) ?? null;
  }, [fromAssetOptionId, fromAssetSelectorOptions, fromTicker, toTicker, visiblePairs]);

  const rfqToOptions = useMemo<SwapSelectorOption[]>(() => {
    const byId = new Map<string, SwapSelectorOption>();
    for (const pair of visiblePairs) {
      const baseId = getSwapAssetOptionId(pair, pair.base);
      const quoteId = getSwapAssetOptionId(pair, pair.quote);
      if (
        resolvedFromOption &&
        baseId !== resolvedFromOption.id &&
        quoteId !== resolvedFromOption.id
      ) {
        continue;
      }
      const counterpart =
        !resolvedFromOption || baseId === resolvedFromOption.id ? pair.quote : pair.base;
      const option = buildSelectorOption(pair, counterpart);
      if (!byId.has(option.id)) byId.set(option.id, option);
    }
    return Array.from(byId.values()).sort((a, b) => a.ticker.localeCompare(b.ticker));
  }, [buildSelectorOption, resolvedFromOption, visiblePairs]);

  const fromMakerEndpoint = makerEndpointOf(resolvedFromOption?.id);
  const toAssetSelectorOptions = useMemo<AnySelectorOption[]>(() => {
    const rfqKeys = new Set(rfqToOptions.map(optionKey));
    const makerOptions = makerDestinationsFor(fromMakerEndpoint).filter(
      (option) => !rfqKeys.has(optionKey(option)),
    );
    return [...rfqToOptions, ...makerOptions].sort((a, b) => a.ticker.localeCompare(b.ticker));
  }, [fromMakerEndpoint, makerDestinationsFor, rfqToOptions]);

  const resolvedToOption = useMemo(() => {
    // 1. Explicit option ID takes priority
    if (toAssetOptionId) {
      const byId = toAssetSelectorOptions.find((o) => o.id === toAssetOptionId);
      if (byId) return byId;
    }

    // 2. Resolve from the same active pair as the from-asset so both
    //    sides stay in the same venue
    const activePair = findPair(visiblePairs, fromTicker, toTicker);
    if (activePair) {
      const toAsset = activePair.base.ticker === toTicker ? activePair.base : activePair.quote;
      const optionId = getSwapAssetOptionId(activePair, toAsset);
      const byPair = toAssetSelectorOptions.find((o) => o.id === optionId);
      if (byPair) return byPair;
    }

    // 3. Final fallback: first option with matching ticker
    return toAssetSelectorOptions.find((o) => o.ticker === toTicker) ?? null;
  }, [toAssetOptionId, toAssetSelectorOptions, fromTicker, toTicker, visiblePairs]);

  useEffect(() => {
    swapUiLog.debug("derived selector options", {
      venueFilter,
      fromOptions: fromAssetSelectorOptions.map((option) => ({
        id: option.id,
        ticker: option.ticker,
        network: option.network,
        category: option.category,
        venue: option.venue,
      })),
      toOptions: toAssetSelectorOptions.map((option) => ({
        id: option.id,
        ticker: option.ticker,
        network: option.network,
        category: option.category,
        venue: option.venue,
      })),
      selected: {
        from: resolvedFromOption?.id ?? null,
        to: resolvedToOption?.id ?? null,
      },
    });
  }, [
    fromAssetSelectorOptions,
    resolvedFromOption,
    resolvedToOption,
    toAssetSelectorOptions,
    venueFilter,
  ]);

  useEffect(() => {
    if (!resolvedFromOption && fromAssetSelectorOptions.length > 0) {
      const next = fromAssetSelectorOptions[0];
      setFromAssetOptionId(next.id);
      setFromTicker(next.ticker);
    } else if (resolvedFromOption && fromAssetOptionId !== resolvedFromOption.id) {
      setFromAssetOptionId(resolvedFromOption.id);
    }

    if (!resolvedToOption && toAssetSelectorOptions.length > 0) {
      const next = toAssetSelectorOptions[0];
      setToAssetOptionId(next.id);
      setToTicker(next.ticker);
    } else if (resolvedToOption && toAssetOptionId !== resolvedToOption.id) {
      setToAssetOptionId(resolvedToOption.id);
    }
  }, [
    fromAssetOptionId,
    fromAssetSelectorOptions,
    resolvedFromOption,
    resolvedToOption,
    setFromTicker,
    setToTicker,
    toAssetOptionId,
    toAssetSelectorOptions,
  ]);

  const pickerToOptions = useMemo(
    () => toPickerOptions(toAssetSelectorOptions),
    [toAssetSelectorOptions],
  );

  const selectedMakerRoute = useMemo(
    () => findMakerRoute(maker.routes, fromMakerEndpoint, parseMakerOptionId(resolvedToOption?.id)),
    [fromMakerEndpoint, maker.routes, resolvedToOption],
  );

  const makerRoute = step === "review" && makerReviewRoute ? makerReviewRoute : selectedMakerRoute;

  const selectedPair = useMemo(
    () =>
      makerRoute
        ? null
        : (visiblePairs.find((pair) => {
            if (!resolvedFromOption || !resolvedToOption) return false;
            const baseId = getSwapAssetOptionId(pair, pair.base);
            const quoteId = getSwapAssetOptionId(pair, pair.quote);
            return (
              (baseId === resolvedFromOption.id && quoteId === resolvedToOption.id) ||
              (quoteId === resolvedFromOption.id && baseId === resolvedToOption.id)
            );
          }) ?? findPair(visiblePairs, fromTicker, toTicker)),
    [fromTicker, makerRoute, resolvedFromOption, resolvedToOption, toTicker, visiblePairs],
  );
  const flashnetSelectedPair = isFlashnetPair(selectedPair);
  const selectedFromAsset = useMemo(
    () =>
      selectedPair && resolvedFromOption
        ? getPairAssetForOption(selectedPair, resolvedFromOption)
        : getActivePairForTicker(visiblePairs, fromTicker, toTicker),
    [fromTicker, resolvedFromOption, selectedPair, toTicker, visiblePairs],
  );
  const fromArtworkAccount = swapArtworkAccount(resolvedFromOption?.network ?? null);
  const toArtworkAccount = swapArtworkAccount(resolvedToOption?.network ?? null);
  const fromArtworkNetwork = fromArtworkAccount ? accounts[fromArtworkAccount].network : undefined;
  const toArtworkNetwork = toArtworkAccount ? accounts[toArtworkAccount].network : undefined;
  const fromArtworkAssetId = selectedFromAsset
    ? (getIdentifiedSwapAssetId(selectedFromAsset) ?? null)
    : undefined;
  const toArtworkAssetId =
    resolvedToOption && "asset" in resolvedToOption
      ? (getIdentifiedSwapAssetId(resolvedToOption.asset) ?? null)
      : undefined;
  const fromInputPrecision = useMemo(
    () => getInputPrecision(selectedFromAsset, bitcoinUnit),
    [bitcoinUnit, selectedFromAsset],
  );
  const fromAssetId = selectedFromAsset ? getAssetId(selectedFromAsset) : null;
  const fromStoreAsset = flashnetSelectedPair
    ? getFlashnetStoreAsset({
        assetInventory,
        pairAsset: selectedFromAsset,
        sparkNetwork: accounts.SPARK.network,
      })
    : fromAssetId
      ? (assetInventory.find(
          (asset) => asset.accountId === "RGB" && asset.asset_id === fromAssetId,
        ) ?? null)
      : null;
  const fromUnitLabel = getDisplayUnitForAsset(selectedFromAsset, fromTicker, bitcoinUnit);

  const availableFromRawAmount = useMemo(() => {
    if (!selectedFromAsset) return 0;
    if (isBtcTicker(selectedFromAsset.ticker)) {
      if (flashnetSelectedPair) {
        return Math.max(
          0,
          fromStoreAsset?.balance?.spendable ?? fromStoreAsset?.balance?.settled ?? 0,
        );
      }
      const satBalance = Math.max(0, rlnLightningBalanceSat || 0);
      return satBalance * MSATS_PER_SAT;
    }

    const outbound = flashnetSelectedPair ? 0 : (fromStoreAsset?.balance?.offchain_outbound ?? 0);
    const spendable = fromStoreAsset?.balance?.spendable ?? 0;
    return Math.max(0, outbound > 0 ? outbound : spendable);
  }, [rlnLightningBalanceSat, flashnetSelectedPair, fromStoreAsset, selectedFromAsset]);

  // Spendable ceiling for the balance gate. For BTC over RLN the swap source is
  // channel outbound liquidity (surfaced separately as `isAmountAboveMaxHtlc`),
  // not the on-chain wallet balance, so we don't gate that case on balance —
  // `Infinity` opts it out. Everywhere else (Flashnet BTC, and every token)
  // `availableFromRawAmount` is the true spendable, in the same API unit as
  // the quote input (`fromAmountApi`).
  const selectedFromIsBtc = Boolean(selectedFromAsset && isBtcTicker(selectedFromAsset.ticker));
  const balanceGateApplies = flashnetSelectedPair || !selectedFromIsBtc;
  const maxSpendableApiAmount = balanceGateApplies
    ? availableFromRawAmount
    : Number.POSITIVE_INFINITY;
  // No inventory row means zero only once that account's inventory has loaded.
  // Before that the balance is unknown, and an unknown balance must not read
  // as "0" or reject the amount as insufficient.
  const isFromBalanceKnown =
    !balanceGateApplies ||
    fromStoreAsset !== null ||
    assetInventoryLoadedProtocols.includes(flashnetSelectedPair ? "SPARK" : "RGB_LN");

  // A maker route is priced from the maker's published terms, not by RFQ.
  const quotePairs = useMemo(
    () => (makerRoute ? [] : selectedPair ? [selectedPair] : visiblePairs),
    [makerRoute, selectedPair, visiblePairs],
  );

  const {
    quote,
    quoteRef,
    isLoadingQuote,
    quoteError,
    quoteSecsLeft,
    requestQuote,
    resetQuote,
    isQuoteForCurrentInputs,
  } = useSwapQuote({
    step,
    visiblePairs: quotePairs,
    fromTicker,
    toTicker,
    fromInput,
    bitcoinUnit,
    rlnConnected,
    sparkConnected,
    maxOutboundHtlcMsat,
    maxSpendableApiAmount,
  });

  const {
    swapProgress,
    errorDetail,
    swapResult,
    sparkSwap,
    applySparkStatus,
    executeSwap,
    resetExecution,
  } = useSwapExecution({
    bitcoinUnit,
    nodePubkey,
    onNodePubkeyChange: setNodePubkey,
  });

  // Reopen a paid swap independently of route availability. Neither this
  // lookup nor subsequent status polls can initiate a transfer.
  const resumeSpark = useRef(true);
  useEffect(() => {
    if (!sparkConnected || !resumeSpark.current) return;
    let cancelled = false;
    void backgroundApi
      .orchestraSparkStatus()
      .then((state) => {
        if (cancelled || !resumeSpark.current) return;
        resumeSpark.current = false;
        if (state) setStep(applySparkStatus(state));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sparkConnected, applySparkStatus]);

  usePolling(
    async () => {
      const state = await backgroundApi.orchestraSparkStatus();
      if (state && state.quoteId === sparkSwap?.quoteId) setStep(applySparkStatus(state));
    },
    3000,
    !!sparkSwap && step === "processing",
  );

  useEffect(() => {
    if (!sparkSwap || (step !== "success" && step !== "failed")) return;
    invalidateQueryCache("balance:");
    invalidateQueryCache("assets:");
    resetAssetsCacheLatch();
    void loadAssets({ force: true });
  }, [loadAssets, sparkSwap, step]);

  const sparkFrom = sparkSwap?.sourceAsset;
  const sparkTo = sparkFrom ? sparkRoute(sparkFrom).destinationAsset : undefined;
  const handleVenueChange = useCallback(
    (next: SwapVenueFilter) => {
      if (next === venueFilter) return;
      setFromInput("");
      setFromAssetOptionId(null);
      setToAssetOptionId(null);
      resetQuote();
      setVenueFilter(next);
    },
    [resetQuote, setVenueFilter, venueFilter],
  );

  // The tabs go away when one venue is left: a filter on the other would hide
  // every pair with no way to clear it.
  useEffect(() => {
    if (!isInitializing && !showVenueTabs) handleVenueChange("all");
  }, [handleVenueChange, isInitializing, showVenueTabs]);

  const maxFromRawAmount = useMemo(() => {
    if (!selectedFromAsset) return 0;
    if (isBtcTicker(selectedFromAsset.ticker)) {
      if (flashnetSelectedPair) return availableFromRawAmount;
      return Math.max(0, maxOutboundHtlcMsat);
    }
    return availableFromRawAmount;
  }, [availableFromRawAmount, flashnetSelectedPair, maxOutboundHtlcMsat, selectedFromAsset]);

  // Clamp input whenever the max loads or changes (max arrives async after typing).
  // Belt-and-suspenders alongside the explicit warning below.
  useEffect(() => {
    if (!fromInput || maxFromRawAmount <= 0 || !selectedFromAsset) return;
    const clamped = clampInputToMaxAmount(
      fromInput,
      maxFromRawAmount,
      selectedFromAsset,
      bitcoinUnit,
      flashnetSelectedPair ? "sat" : "msat",
    );
    if (clamped !== fromInput) setFromInput(clamped);
  }, [maxFromRawAmount]); // eslint-disable-line react-hooks/exhaustive-deps

  const fromAmountApi = useMemo(
    () =>
      parseInputToApiAmount(
        fromInput,
        selectedFromAsset,
        bitcoinUnit,
        flashnetSelectedPair ? "sat" : "msat",
      ),
    [bitcoinUnit, flashnetSelectedPair, fromInput, selectedFromAsset],
  );

  // Insufficient-balance flag for the input step: the amount entered exceeds
  // what the wallet can actually spend for this pair (see `maxSpendableApiAmount`).
  const isAmountAboveBalance =
    isFromBalanceKnown && fromAmountApi > 0 && fromAmountApi > maxSpendableApiAmount;

  const maxHtlcWarning = useMemo(
    () =>
      getMaxHtlcWarning({
        selectedFromAsset,
        flashnetSelectedPair,
        maxOutboundHtlcMsat,
        fromAmountApi,
        bitcoinUnit,
        fromUnitLabel,
      }),
    [
      bitcoinUnit,
      flashnetSelectedPair,
      fromAmountApi,
      fromUnitLabel,
      maxOutboundHtlcMsat,
      selectedFromAsset,
    ],
  );

  const isAmountAboveMaxHtlc = maxHtlcWarning !== null;

  const makerTerms = useMemo(
    () => readMakerTerms(maker.pairs, makerRoute),
    [maker.pairs, makerRoute],
  );
  // From USDT the amount is typed in USDT and held as units; otherwise sats.
  const makerSourceDecimals =
    makerRoute?.from.ticker === "USDT"
      ? (makerTerms.asset?.decimals ??
        USDT_DECIMALS[makerAssetOf(makerRoute.from) === "L-USDT" ? "L-USDT" : "USDT-RGB"])
      : null;
  const makerSendSat = !makerRoute
    ? 0
    : makerSourceDecimals !== null
      ? parseUsdtInput(fromInput, makerSourceDecimals)
      : Number(fromInput.replace(/\D/g, "")) || 0;
  const makerEstimate = useMemo(
    () => (makerRoute ? estimateMakerRoute(makerRoute, makerTerms, makerSendSat) : null),
    [makerRoute, makerSendSat, makerTerms],
  );
  const makerBalance = makerRoute ? maker.balanceOf(makerRoute.from) : null;
  const makerAssetRoute = makerRoute ? isAssetRoute(makerRoute) : false;
  const makerRouteReady = makerRoute ? assetRouteReady(makerRoute, maker.assetRoutes) : true;
  // The maker's lockup carries the claim's L-BTC fee: no L-BTC of the wallet's.
  const makerLbtcFromLockup =
    makerRoute !== null &&
    makerRoute !== undefined &&
    usesLiquidFees(makerRoute) &&
    !walletPaysLiquidFees(makerRoute, maker.assetRoutes);
  const makerProblem = useMemo((): string | AmountLimitProblem | null => {
    if (!makerRoute) return null;
    if (makerAssetRoute) {
      // An asset route the wallet engine cannot run is blocked before any amount.
      if (!makerRouteReady) return ASSET_ROUTE_PROBLEM_TEXT.engineMissing;
      if (makerSendSat <= 0) return null;
      const problem = assetRouteProblem({
        route: makerRoute,
        terms: makerTerms,
        estimate: makerEstimate,
        balance: makerBalance,
        lbtcSat: maker.lbtcSat,
        engineReady: makerRouteReady,
        capabilities: maker.assetRoutes,
      });
      return problem ? ASSET_ROUTE_PROBLEM_TEXT[problem] : null;
    }
    if (makerSendSat <= 0) return null;
    if (!makerEstimate) return "Route unavailable";
    if (
      makerRoute.from.account === "LIQUID" &&
      makerRoute.from.ticker === "BTC" &&
      makerBalance !== null &&
      makerEstimate.debitSat + LIQUID_FEE_RESERVE_SAT > makerBalance
    )
      return "Not enough L-BTC for fees";
    if (makerBalance !== null && makerEstimate.debitSat > makerBalance)
      return "Insufficient Balance";
    const limits = makerLimits(makerTerms);
    if (makerRoute.kind === "submarine" && makerTerms.btc && limits) {
      // The limits bound the invoice; say them as what leaves the account.
      const problem = amountProblem(makerEstimate.invoiceSat, limits);
      return (
        problem && {
          ...problem,
          limitSat: submarineLockupFor(problem.limitSat, makerTerms.btc),
        }
      );
    }
    return amountProblem(makerEstimate.limitedSat, limits);
  }, [
    maker.assetRoutes,
    maker.lbtcSat,
    makerAssetRoute,
    makerBalance,
    makerEstimate,
    makerRoute,
    makerRouteReady,
    makerSendSat,
    makerTerms,
  ]);

  const handlePercentageClick = useCallback(
    (percent: number) => {
      if (makerRoute) {
        if (!makerBalance) return;
        // From Arkade the corridor fee rides on top, so size the swap to fit.
        const send = makerSendForDebit(makerRoute, makerTerms, (makerBalance * percent) / 100);
        setFromInput(
          makerSourceDecimals !== null
            ? unitsToInput(send, makerSourceDecimals)
            : groupWholeUnits(String(send)),
        );
        setSelectedPercentage(percent);
        return;
      }
      if (!selectedFromAsset || maxFromRawAmount <= 0) return;

      let targetRawAmount = Math.floor((maxFromRawAmount * percent) / 100);
      if (isBtcTicker(selectedFromAsset.ticker)) {
        targetRawAmount = flashnetSelectedPair
          ? Math.floor(targetRawAmount)
          : Math.floor(targetRawAmount / MSATS_PER_SAT) * MSATS_PER_SAT;
      }

      setFromInput(
        formatRawAmountForInput(
          targetRawAmount,
          selectedFromAsset,
          bitcoinUnit,
          flashnetSelectedPair ? "sat" : "msat",
        ),
      );
      setSelectedPercentage(percent);
    },
    [
      bitcoinUnit,
      flashnetSelectedPair,
      makerBalance,
      makerRoute,
      makerSourceDecimals,
      makerTerms,
      maxFromRawAmount,
      selectedFromAsset,
    ],
  );

  const availableFromText = isFromBalanceKnown
    ? `${formatAmountForWarning(
        availableFromRawAmount,
        selectedFromAsset,
        bitcoinUnit,
        flashnetSelectedPair ? "sat" : "msat",
      )} ${fromUnitLabel}`
    : "…";

  const swappableFromText = `${formatAmountForWarning(
    maxFromRawAmount,
    selectedFromAsset,
    bitcoinUnit,
    flashnetSelectedPair ? "sat" : "msat",
  )} ${fromUnitLabel}`;

  const reviewQuote = step === "review" ? quoteRef.current : quote;

  async function handleReview() {
    if (makerRoute) {
      if (!makerEstimate || makerSendSat <= 0) {
        toast({ title: "Enter an amount", variant: "destructive" });
        return;
      }
      if (makerProblem) {
        toast({
          title:
            typeof makerProblem === "string"
              ? makerProblem
              : t(makerProblem.kind === "min" ? "makerSwap.minimumIs" : "makerSwap.maximumIs", {
                  limit: formatSats(makerProblem.limitSat),
                }),
          variant: "destructive",
        });
        return;
      }
      if (makerActionPending.current) return;
      setMakerStartError(null);
      setIntentsQuote(null);
      setMakerReviewRoute(makerRoute);
      if (makerRoute.kind === "intents") {
        makerActionPending.current = true;
        setMakerBusy(true);
        setMakerReview(makerEstimate);
        setStep("review");
        try {
          const prepared = await prepareArkadeMakerSwap(makerRoute, makerEstimate);
          setIntentsQuote(prepared);
          setMakerReview(prepared.estimate);
        } catch (err) {
          setMakerStartError(makerErrorText((err as Error)?.message ?? String(err)));
        } finally {
          makerActionPending.current = false;
          setMakerBusy(false);
        }
      } else {
        setMakerReview(makerEstimate);
        setStep("review");
      }
      return;
    }
    if (!fromInput || parseFloat(fromInput.replace(/,/g, "")) <= 0) {
      toast({ title: "Enter an amount", variant: "destructive" });
      return;
    }
    if (!toTicker) {
      toast({ title: "Select destination asset", variant: "destructive" });
      return;
    }
    if (!isFromBalanceKnown) {
      toast({ title: "Syncing account state and balances" });
      return;
    }
    if (isAmountAboveBalance) {
      toast({
        title: "Insufficient balance",
        description: `You have ${availableFromText} available.`,
        variant: "destructive",
      });
      return;
    }
    if (isAmountAboveMaxHtlc) {
      toast({
        title: "Amount exceeds max HTLC",
        description: maxHtlcWarning ?? "Reduce the amount before continuing.",
        variant: "destructive",
      });
      return;
    }
    const currentQuote = quoteRef.current;
    if (!currentQuote) {
      toast({
        title: "Waiting for quote",
        description: "Please wait a moment",
        variant: "destructive",
      });
      return;
    }
    if (!isQuoteValid(currentQuote) || !isQuoteForCurrentInputs()) {
      toast({
        title: isQuoteValid(currentQuote) ? "Quote outdated" : "Quote expired",
        description: "Refreshing…",
        variant: "destructive",
      });
      void requestQuote();
      return;
    }

    if (flashnetSelectedPair && !(await requestQuote(true))) return;
    setStep("review");
  }

  const handleExecuteSwap = useCallback(async () => {
    const currentQuote = quoteRef.current;
    if (
      !currentQuote ||
      !isQuoteValid(currentQuote) ||
      !isQuoteForCurrentInputs() ||
      isAmountAboveBalance
    ) {
      toast({
        title: "No quote available",
        description: "Please go back and get a new quote",
        variant: "destructive",
      });
      setStep("input");
      return;
    }

    setStep("processing");
    resumeSpark.current = false;
    const nextStep = await executeSwap({
      quote: currentQuote,
      fromInput,
      fromTicker,
      toTicker,
    });
    setStep(nextStep);
  }, [
    executeSwap,
    fromInput,
    fromTicker,
    isAmountAboveBalance,
    isQuoteForCurrentInputs,
    quoteRef,
    toTicker,
    toast,
  ]);

  const handleExecuteMakerSwap = useCallback(async () => {
    if (!makerRoute || !makerReview || makerActionPending.current) return;
    makerActionPending.current = true;
    setMakerStartError(null);
    setMakerBusy(true);
    try {
      if (makerRoute.kind === "intents") {
        if (!intentsQuote) throw new Error("Review the swap again to get a quote");
        await validateArkadeMakerQuote(intentsQuote);
        const balance = maker.balanceOf(makerRoute.from);
        if (balance !== null && intentsQuote.estimate.debitSat > balance)
          throw new Error("Insufficient Balance");
        // The receive watcher is armed by quote creation. Show its persisted
        // record while the hold-invoice payment waits for the automatic claim.
        setIntentsSwapId(intentsQuote.id);
        try {
          await executeArkadeMakerQuote(intentsQuote);
        } catch (intentsErr) {
          // A send that fails after dispatch may still have broadcast a lockup;
          // move to the swap view instead of leaving Confirm armed to re-quote.
          if (intentsQuote.route.from.account === "ARKADE") {
            setStep("processing");
          }
          throw intentsErr;
        }
        setMakerRefreshKey((key) => key + 1);
        return;
      }
      const id = await maker.execute(makerRoute, makerReview, (createdId) => {
        // The swap exists and is about to be funded: from here the user
        // follows this record, whatever funding reports.
        setMakerReviewedDebit({ swapId: createdId, amount: makerReview.debitSat });
        setMakerSwapId(createdId);
        setStep("processing");
      });
      setMakerSwapId(id);
      setStep("processing");
    } catch (err) {
      if (err instanceof MakerSwapFundingError) {
        // Stay on the swap: its record says whether a lockup is out or an
        // attempt is unresolved. A fresh confirm would issue a new invoice
        // and could lock a second time.
        setMakerSwapId(err.swapId);
        setStep("processing");
      }
      setMakerStartError(makerErrorText((err as Error)?.message ?? String(err)));
      toast({
        title: "Could not start the swap",
        description: makerErrorText((err as Error)?.message ?? String(err)),
        variant: "destructive",
      });
    } finally {
      makerActionPending.current = false;
      setMakerBusy(false);
    }
  }, [maker, makerReview, makerRoute, intentsQuote, toast]);

  const handlePayMakerSwap = useCallback(
    async (protocol: Parameters<typeof backgroundApi.payMakerV2Reverse>[1]) => {
      if (!makerSwapId) return;
      setMakerBusy(true);
      try {
        await backgroundApi.payMakerV2Reverse(makerSwapId, protocol);
      } catch (err) {
        toast({
          title: "Could not pay the invoice",
          description: makerErrorText((err as Error)?.message ?? String(err)),
          variant: "destructive",
        });
      } finally {
        setMakerBusy(false);
        void maker.refreshSwaps();
      }
    },
    [maker, makerSwapId, toast],
  );

  // Every refund goes through its review (amount, network fee, this wallet's
  // own destination), on the swap's details screen in Activity.
  const handleRefundMakerSwap = useCallback(() => {
    if (!makerSwapId) return;
    requestMakerSwapDetail(makerSwapId, { review: true });
    setCurrentView("activity-list");
  }, [makerSwapId, setCurrentView]);

  const openMakerSwap = useCallback((id: string) => {
    setMakerReview(null);
    setMakerSwapId(id);
    setStep("processing");
  }, []);

  // The swap on the progress screen may come from the in-progress list rather
  // than the route on the card, so its badges are read off the swap itself.
  const progressSwap = makerSwapId
    ? (maker.swaps.find((swap) => swap.id === makerSwapId) ?? null)
    : null;
  const progressNetworks = useMemo((): {
    from: SwapSelectorNetwork | null;
    to: SwapSelectorNetwork | null;
  } => {
    if (makerRoute && makerReview) {
      return {
        from: makerEndpointNetwork(makerRoute.from),
        to: makerEndpointNetwork(makerRoute.to),
      };
    }
    if (!progressSwap) return { from: null, to: null };
    if (progressSwap.kind === "submarine") {
      const source = submarineSourceOf(progressSwap);
      return {
        from:
          source === "USDT-RGB" ? "RGB" : progressSwap.chain === "liquid" ? "Liquid" : "Bitcoin",
        to: "LN",
      };
    }
    if (progressSwap.kind === "chain") {
      const { from, to } = chainSwapAssets(progressSwap);
      return {
        from: from === "L-USDT" ? "Liquid" : "Bitcoin",
        to: to === "BTC" ? "Bitcoin" : "Liquid",
      };
    }
    const payer = progressSwap.paymentProtocol;
    const payout = progressSwap.pairId.split("/")[1];
    return {
      from: payer ? makerEndpointNetwork({ account: payer, ticker: "BTC" }) : "LN",
      to: payout === "USDT-RGB" ? "RGB" : progressSwap.chain === "liquid" ? "Liquid" : "Bitcoin",
    };
  }, [makerReview, makerRoute, progressSwap]);
  const progressPayer =
    progressSwap?.paymentProtocol ?? (makerRoute ? reversePayer(makerRoute) : null);

  function handleBack() {
    if (makerActionPending.current) return;
    if (step === "input") {
      goBack("dashboard");
      return;
    }

    if (step === "review" || step === "failed") {
      setStep("input");
    }
  }

  function handleDone() {
    if (makerSwapId) {
      // A maker swap keeps running on its own; back to the card, not away.
      setMakerSwapId(null);
      setMakerReview(null);
      setStep("input");
      setFromInput("");
      setSelectedPercentage(null);
      return;
    }
    setCurrentView("dashboard");
    setStep("input");
    setFromInput("");
    setSelectedPercentage(null);
    resetQuote();
    resetExecution();
  }

  function handleRetry() {
    setStep("input");
    resetQuote();
    setSelectedPercentage(null);
    resetExecution();
  }

  function handleFlip() {
    if (makerRoute) {
      setFromTicker(makerRoute.to.ticker);
      setToTicker(makerRoute.from.ticker);
      setFromAssetOptionId(sourceOptionIdFor(makerRoute.to));
      setToAssetOptionId(makerOptionId(makerRoute.from));
      setFromInput("");
      setSelectedPercentage(null);
      return;
    }
    const previousFromTicker = fromTicker;
    const previousToTicker = toTicker;
    const previousFromId = fromAssetOptionId;
    const previousToId = toAssetOptionId;
    setFromTicker(previousToTicker);
    setToTicker(previousFromTicker);
    setFromAssetOptionId(previousToId);
    setToAssetOptionId(previousFromId);
    setFromInput("");
    setSelectedPercentage(null);
    resetQuote();
  }

  const handleFromTickerChange = useCallback(
    (optionId: string) => {
      const option = fromAssetSelectorOptions.find((candidate) => candidate.id === optionId);
      if (!option) return;
      setFromAssetOptionId(option.id);
      setFromTicker(option.ticker);
      setFromInput("");
      setSelectedPercentage(null);
      resetQuote();
      const nextToOptions = visiblePairs
        .filter((pair) => {
          const baseId = getSwapAssetOptionId(pair, pair.base);
          const quoteId = getSwapAssetOptionId(pair, pair.quote);
          return baseId === option.id || quoteId === option.id;
        })
        .map((pair) => {
          const baseId = getSwapAssetOptionId(pair, pair.base);
          return buildSelectorOption(pair, baseId === option.id ? pair.quote : pair.base);
        })
        .filter((candidate) => candidate.id !== option.id);
      const nextToIds = [
        ...nextToOptions.map((candidate) => candidate.id),
        ...makerDestinationsFor(makerEndpointOf(option.id)).map((candidate) => candidate.id),
      ];
      const nextTickers = new Map<string, string>([
        ...nextToOptions.map((candidate) => [candidate.id, candidate.ticker] as const),
        ...makerDestinationsFor(makerEndpointOf(option.id)).map(
          (candidate) => [candidate.id, candidate.ticker] as const,
        ),
      ]);
      const currentToIsCompatible = toAssetOptionId !== null && nextToIds.includes(toAssetOptionId);
      if (!currentToIsCompatible && nextToIds.length > 0) {
        setToAssetOptionId(nextToIds[0]);
        setToTicker(nextTickers.get(nextToIds[0]) ?? "");
      }
    },
    [
      buildSelectorOption,
      fromAssetSelectorOptions,
      makerDestinationsFor,
      makerEndpointOf,
      resetQuote,
      setFromTicker,
      setToTicker,
      toAssetOptionId,
      visiblePairs,
    ],
  );

  const handleToTickerChange = useCallback(
    (optionId: string) => {
      const option = toAssetSelectorOptions.find((candidate) => candidate.id === optionId);
      if (!option) return;
      setToAssetOptionId(option.id);
      setToTicker(option.ticker);
      resetQuote();
    },
    [resetQuote, setToTicker, toAssetSelectorOptions],
  );

  const handleFromInputChange = useCallback(
    (raw: string) => {
      if (makerRoute) {
        if (makerRoute.from.ticker === "USDT") {
          // USDT is typed with decimals; keep one dot and at most six places.
          const clean = raw.replace(/,/g, ".").replace(/[^\d.]/g, "");
          const [whole = "", ...rest] = clean.split(".");
          const frac = rest.join("").slice(0, makerSourceDecimals ?? 8);
          setFromInput(rest.length > 0 ? `${whole}.${frac}` : whole);
        } else {
          // Sats: separators never count here, so the digits are regrouped
          // whatever was typed or pasted.
          const edited = applyAmountFieldEdit(focusedInputWithValue(raw), raw, {
            previous: fromInput,
            precision: 0,
            allowGrouping: true,
          });
          setFromInput(groupWholeUnits(edited.replace(/\D/g, "")));
        }
        setSelectedPercentage(null);
        return;
      }
      // "." signals decimal intent. In sats mode (precision=0) the dot would be stripped by
      // sanitize, so switch to BTC unit first.
      if (
        raw.endsWith(".") &&
        fromInputPrecision === 0 &&
        selectedFromAsset &&
        isBtcTicker(selectedFromAsset.ticker)
      ) {
        setBitcoinUnit("BTC");
        setFromInput(".");
        setSelectedPercentage(null);
        return;
      }

      const sanitizedValue = applyAmountFieldEdit(focusedInputWithValue(raw), raw, {
        previous: fromInput,
        precision: fromInputPrecision,
        allowGrouping: !!selectedFromAsset && isBtcTicker(selectedFromAsset.ticker),
      });
      // Preserve trailing dot so the user can finish typing (e.g. "1." -> "1.5").
      if (sanitizedValue.endsWith(".")) {
        setFromInput(sanitizedValue);
        setSelectedPercentage(null);
        return;
      }

      const clampedValue = clampInputToMaxAmount(
        sanitizedValue,
        maxFromRawAmount,
        selectedFromAsset,
        bitcoinUnit,
        flashnetSelectedPair ? "sat" : "msat",
      );
      setFromInput(clampedValue);
      setSelectedPercentage(null);
    },
    [
      bitcoinUnit,
      flashnetSelectedPair,
      fromInput,
      fromInputPrecision,
      makerRoute,
      makerSourceDecimals,
      maxFromRawAmount,
      selectedFromAsset,
      setBitcoinUnit,
    ],
  );

  const handleToggleFromUnit = useCallback(() => {
    const cycle: (typeof bitcoinUnit)[] = ["sats", "BTC", "mBTC"];
    const next = cycle[(cycle.indexOf(bitcoinUnit) + 1) % cycle.length];
    setBitcoinUnit(next);
    setFromInput("");
  }, [bitcoinUnit, setBitcoinUnit]);

  // Manual refresh: invalidate the bg-side balance caches (Spark adapter
  // drops its 3 s coalescing cache, Arkade/RGB do their own thing), then
  // force-reload the asset inventory and re-fetch trading pairs/pools.
  // Solves the "Spark balance shows zero" race where Spark hadn't synced
  // yet on the first listAllAssets call and the empty result got cached.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const handleRefresh = useCallback(async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    onReloadNetworks();
    setMakerRefreshKey((key) => key + 1);
    try {
      await Promise.allSettled([backgroundApi.refreshBalances(), loadAssets({ force: true })]);
      void refetchBalance();
      // Re-fetch pairs + min-amounts (useSwapData's reload bumps a nonce
      // that re-triggers its initial fetch effect).
      reload();
    } finally {
      setIsRefreshing(false);
    }
  }, [isRefreshing, loadAssets, onReloadNetworks, refetchBalance, reload]);

  // Both venues and the accounts' networks, without waiting for a balance sync.
  const handleReloadSwaps = useCallback(() => {
    onReloadNetworks();
    setMakerRefreshKey((key) => key + 1);
    reload();
  }, [onReloadNetworks, reload]);
  const noSwaps = visiblePairs.length + maker.routes.length === 0;

  if (intentsSwapId) {
    return (
      <div>
        {makerStartError && (
          <p role="alert" className="bg-warning/10 p-3 text-sm text-warning">
            {makerStartError}
          </p>
        )}
        <ArkadeIntentsSwapDetail
          key={`${intentsSwapId}:${makerRefreshKey}`}
          swapId={intentsSwapId}
          onBack={() => {
            setIntentsSwapId(null);
            setIntentsQuote(null);
            setMakerReview(null);
            setStep("input");
          }}
        />
      </div>
    );
  }

  return (
    <SwapScreenFrame
      networkBadge={networkBadge}
      step={step}
      isRefreshing={isRefreshing}
      onRefresh={() => void handleRefresh()}
      onBack={handleBack}
      onNavigate={setCurrentView}
    >
      {step === "input" && <MakerSwapsInProgress swaps={maker.swaps} onOpen={openMakerSwap} />}

      {makerRoute && step === "input" && (
        <MakerSwapInput
          route={makerRoute}
          estimate={makerEstimate}
          problem={makerProblem}
          balanceSat={makerBalance}
          sourceDecimals={makerSourceDecimals}
          limitsText={makerAssetRoute ? assetRouteLimitsText(makerRoute, makerTerms) : null}
          feeTermsText={makerAssetRoute ? assetRouteFeeTermsText(makerRoute, makerTerms) : null}
          lbtcSat={maker.lbtcSat}
          lbtcFromLockup={makerLbtcFromLockup}
          engineMissing={makerAssetRoute && !makerRouteReady}
          fromSelectedId={resolvedFromOption?.id ?? fromAssetOptionId ?? undefined}
          toSelectedId={resolvedToOption?.id ?? toAssetOptionId ?? undefined}
          fromInput={fromInput}
          fromOptions={pickerFromOptions}
          toOptions={pickerToOptions}
          fromNetworks={fromSelectorNetworks}
          fromQuickAssets={fromSelectorQuickAssets}
          fromCategories={fromSelectorCategories}
          defaultActiveCategories={DEFAULT_ACTIVE_ASSET_CATEGORIES}
          selectedPercentage={selectedPercentage}
          onFromTickerChange={handleFromTickerChange}
          onToTickerChange={handleToTickerChange}
          onFromInputChange={handleFromInputChange}
          onPercentageClick={handlePercentageClick}
          onFlip={handleFlip}
          onSubmit={handleReview}
        />
      )}

      {!makerRoute && step === "input" && (
        <SwapInputStep
          showVenueTabs={showVenueTabs}
          venueFilter={venueFilter}
          venueCounts={venueCounts}
          onVenueChange={handleVenueChange}
          placeholder={
            // Maker routes land after the RFQ pairs: hold the empty state until both are in.
            isInitializing || (maker.loading && noSwaps) ? (
              <SwapLoading onRetry={handleReloadSwaps} />
            ) : noSwaps ? (
              <SwapUnavailableState
                unavailable={swapUnavailable({
                  hasAccounts: Object.values(accounts).some((account) => account.connected),
                  makerFailed: makerUnavailable || maker.pairsError !== null,
                  flashnetFailed: flashnetUnavailable,
                  loadFailed: initError !== null,
                })}
                environment={environment}
                switchTo={switchTo}
                onSwitchNetwork={onSwitchNetwork}
                onRetry={handleReloadSwaps}
                onManageAccounts={() => setCurrentView("settings")}
              />
            ) : null
          }
          fromTicker={fromTicker}
          toTicker={toTicker}
          fromSelectedId={resolvedFromOption?.id ?? fromAssetOptionId ?? undefined}
          toSelectedId={resolvedToOption?.id ?? toAssetOptionId ?? undefined}
          fromInput={fromInput}
          fromOptions={pickerFromOptions}
          toOptions={pickerToOptions}
          fromNetworks={fromSelectorNetworks}
          fromQuickAssets={fromSelectorQuickAssets}
          fromCategories={fromSelectorCategories}
          defaultActiveCategories={DEFAULT_ACTIVE_ASSET_CATEGORIES}
          availableFromText={availableFromText}
          swappableFromText={swappableFromText}
          selectedPercentage={selectedPercentage}
          maxFromRawAmount={maxFromRawAmount}
          fromUnitLabel={fromUnitLabel}
          selectedFromAsset={selectedFromAsset}
          flashnetSelectedPair={flashnetSelectedPair}
          maxOutboundHtlcMsat={maxOutboundHtlcMsat}
          bitcoinUnit={bitcoinUnit}
          quote={quote}
          isLoadingQuote={isLoadingQuote}
          quoteError={quoteError}
          quoteSecsLeft={quoteSecsLeft}
          maxHtlcWarning={maxHtlcWarning}
          isAmountAboveMaxHtlc={isAmountAboveMaxHtlc}
          isAmountAboveBalance={isAmountAboveBalance}
          onFromTickerChange={handleFromTickerChange}
          onToTickerChange={handleToTickerChange}
          onFromInputChange={handleFromInputChange}
          onPercentageClick={handlePercentageClick}
          onToggleFromUnit={handleToggleFromUnit}
          onFlip={handleFlip}
          onSubmit={handleReview}
        />
      )}

      {step === "review" && makerRoute && makerReview && (
        <MakerSwapReview
          route={makerRoute}
          lbtcFromLockup={makerLbtcFromLockup}
          estimate={makerReview}
          network={environment}
          error={makerStartError}
          intentsQuote={intentsQuote}
          fromLabel={makerEndpointNetwork(makerRoute.from)}
          toLabel={makerEndpointNetwork(makerRoute.to)}
          isExecuting={makerBusy}
          onConfirm={() => void handleExecuteMakerSwap()}
        />
      )}

      {step === "processing" && makerSwapId && (
        <MakerSwapProgress
          swapId={makerSwapId}
          swap={maker.swaps.find((swap) => swap.id === makerSwapId) ?? null}
          fromNetwork={progressNetworks.from}
          toNetwork={progressNetworks.to}
          payer={progressPayer}
          busy={makerBusy}
          onPay={(protocol) => void handlePayMakerSwap(protocol)}
          onRefund={handleRefundMakerSwap}
          onDone={handleDone}
          reviewedDebit={
            makerReviewedDebit?.swapId === makerSwapId ? makerReviewedDebit.amount : undefined
          }
        />
      )}

      {step === "review" && !makerRoute && (
        <SwapReview
          reviewQuote={reviewQuote}
          quoteError={quoteError}
          fromTicker={fromTicker}
          toTicker={toTicker}
          fromNetwork={resolvedFromOption?.network ?? null}
          fromAssetNetwork={fromArtworkNetwork}
          toAssetNetwork={toArtworkNetwork}
          toNetwork={resolvedToOption?.network ?? null}
          bitcoinUnit={bitcoinUnit}
          fromUnitLabel={fromUnitLabel}
          isLoadingQuote={isLoadingQuote}
          quoteSecsLeft={quoteSecsLeft}
          onBack={() => setStep("input")}
          onConfirm={handleExecuteSwap}
          onRefreshQuote={() => void requestQuote()}
        />
      )}

      {step === "processing" && !makerSwapId && (
        <SwapProgress
          swapProgress={swapProgress}
          fromTicker={sparkFrom ?? fromTicker}
          fromUnit={sparkFrom ? getSwapAmountUnit(sparkFrom, bitcoinUnit) : fromUnitLabel}
          toTicker={sparkTo ?? toTicker}
          fromNetwork={sparkSwap ? "Spark" : (resolvedFromOption?.network ?? null)}
          fromAssetId={sparkFrom ? SPARK_SWAP_ASSETS[sparkFrom].id : fromArtworkAssetId}
          toAssetId={sparkTo ? SPARK_SWAP_ASSETS[sparkTo].id : toArtworkAssetId}
          fromAssetNetwork={sparkSwap ? "mainnet" : fromArtworkNetwork}
          toAssetNetwork={sparkSwap ? "mainnet" : toArtworkNetwork}
          toNetwork={sparkSwap ? "Spark" : (resolvedToOption?.network ?? null)}
          trackingDelayed={sparkSwap?.trackingDelayed}
          orderId={sparkSwap?.orderId ?? sparkSwap?.quoteId}
          fromInput={
            sparkSwap
              ? formatSettledOutputAmount(
                  String(sparkSwap.amountIn),
                  {
                    ticker: sparkSwap.sourceAsset,
                    precision: SPARK_SWAP_ASSETS[sparkSwap.sourceAsset].decimals,
                  },
                  bitcoinUnit,
                )
              : fromInput
          }
        />
      )}

      {step === "failed" && (
        <SwapFailed
          refunded={sparkSwap?.status === "refunded"}
          errorDetail={errorDetail}
          swapProgress={swapProgress}
          onRetry={handleRetry}
          onDone={handleDone}
        />
      )}

      {step === "success" && (
        <SwapSuccess
          swapResult={swapResult}
          fromNetwork={sparkSwap ? "Spark" : (resolvedFromOption?.network ?? null)}
          fromAssetId={sparkFrom ? SPARK_SWAP_ASSETS[sparkFrom].id : fromArtworkAssetId}
          toAssetId={sparkTo ? SPARK_SWAP_ASSETS[sparkTo].id : toArtworkAssetId}
          fromAssetNetwork={sparkSwap ? "mainnet" : fromArtworkNetwork}
          toAssetNetwork={sparkSwap ? "mainnet" : toArtworkNetwork}
          toNetwork={sparkSwap ? "Spark" : (resolvedToOption?.network ?? null)}
          onRetry={handleRetry}
          onDone={handleDone}
        />
      )}
    </SwapScreenFrame>
  );
}
