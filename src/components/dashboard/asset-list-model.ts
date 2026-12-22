import type { NetworkType, WalletAssetListItem } from "kaleido-ui";
import { colors } from "kaleido-ui/tokens";
import type { UnifiedAssetView, WalletAsset } from "@/types/wallet";
import type { WalletStore } from "@/store/slices/types";
import type { WalletAccountId, WalletAccounts } from "@/lib/wallet/accounts";
import type { ProtocolType } from "@/protocols/types/base";
import type { WalletAccountNetwork } from "@/lib/wallet/networks";
import { getVisibleDashboardRgbAssets } from "@/lib/dashboard-network-summary";
import { getDashboardAssetDisplayName } from "@/lib/assets/dashboard-display";
import { mapAssetViewToWalletAsset } from "@/lib/assets/utils";
import {
  getFilteredBtcAmount,
  shouldShowBtcAssetForProtocolFilter,
  type BtcBalanceSlices,
  type WalletNetworkFilter,
  type WalletProtocolFilter,
} from "@/lib/assets/wallet-filtering";
import {
  getKnownAsset,
  isKnownUsdtAsset,
  rgbAssetLogoOverride,
  trustedAssetLogo,
} from "@/lib/assets/known-assets";

interface DashboardAssetListArgs
  extends BtcBalanceSlices, Pick<WalletStore, "setSelectedAsset" | "setCurrentView"> {
  networkFilter: WalletNetworkFilter;
  protocolFilter: WalletProtocolFilter;
  isRgbOnchainPending: boolean;
  isExternalLightningPending: boolean;
  isSparkBtcPending: boolean;
  isArkadeBtcPending: boolean;
  isLiquidBtcPending: boolean;
  /** True when the active BTC view has unconfirmed/pending BTC transactions or sats. */
  hasPendingBtc?: boolean;
  isBtcLoading: boolean;
  hasFreshExternalLightningBalance: boolean;
  isAssetsLoading: boolean;
  balanceVisible: boolean;
  rgbAssets: WalletAsset[];
  /** Image data URLs of collectible RGB assets, by asset id. */
  collectibleLogos?: ReadonlyMap<string, string>;
  /** Collectible RGB assets, shown in their own grid instead of the list. */
  collectibleIds?: ReadonlySet<string>;
  rgbAccountId: "RGB" | "RGB_L1";
  rgbNetwork: WalletAccountNetwork;
  accountNativeAssets: UnifiedAssetView[];
  liquidAssets: UnifiedAssetView[];
  hiddenAssetIdSet: ReadonlySet<string>;
  rlnAssetStatusById: ReadonlyMap<string, "pending">;
  formatBtcAmountOnly: (sats: number) => string;
  formatDisplayAssetAmount: (amount: number, precision: number) => string;
}

export type DashboardAssetLayer = Extract<
  ProtocolType,
  "RGB_LN" | "RGB_L1" | "SPARK" | "ARKADE" | "LIQUID"
>;

function isAssetLayerListed(
  layer: DashboardAssetLayer,
  networkFilter: WalletNetworkFilter,
  protocolFilter: WalletProtocolFilter,
): boolean {
  if (layer === "RGB_LN" || layer === "RGB_L1") {
    return (
      (protocolFilter === "all" || protocolFilter === "rgb") &&
      networkFilter !== "spark" &&
      networkFilter !== "arkade" &&
      networkFilter !== "liquid"
    );
  }
  if (layer === "LIQUID") {
    return (
      (protocolFilter === "all" || protocolFilter === "liquid") &&
      (networkFilter === "all" || networkFilter === "liquid")
    );
  }
  const own = layer === "SPARK" ? "spark" : "arkade";
  return (
    (protocolFilter === "all" || protocolFilter === own) &&
    (networkFilter === "all" || networkFilter === own)
  );
}

/**
 * Asset layers the list would show but whose assets have not loaded yet since
 * the account connected: the list keeps a placeholder row for each instead of
 * letting their cards pop in later. An account still connecting counts; one
 * that failed or was never set up does not, so a dead account cannot pin a
 * placeholder.
 */
export function getPendingAssetLayers({
  accounts,
  activeRgbAccountId,
  loadedLayers,
  networkFilter,
  protocolFilter,
}: {
  accounts: WalletAccounts;
  activeRgbAccountId: "RGB" | "RGB_L1";
  loadedLayers: readonly ProtocolType[];
  networkFilter: WalletNetworkFilter;
  protocolFilter: WalletProtocolFilter;
}): DashboardAssetLayer[] {
  const layers: [DashboardAssetLayer, WalletAccountId][] = [
    [activeRgbAccountId === "RGB" ? "RGB_LN" : "RGB_L1", activeRgbAccountId],
    ["SPARK", "SPARK"],
    ["ARKADE", "ARKADE"],
    ["LIQUID", "LIQUID"],
  ];
  return layers
    .filter(([layer, accountId]) => {
      const account = accounts[accountId];
      return (
        (account.connected || account.status === "connecting") &&
        !loadedLayers.includes(layer) &&
        isAssetLayerListed(layer, networkFilter, protocolFilter)
      );
    })
    .map(([layer]) => layer);
}

/** Derive display rows without reading stores or performing network requests. */
export function buildDashboardAssetItems(args: DashboardAssetListArgs): WalletAssetListItem[] {
  const {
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
    hasPendingBtc = false,
    isBtcLoading,
    hasFreshExternalLightningBalance,
    isAssetsLoading,
    balanceVisible,
    rgbAssets,
    collectibleLogos,
    collectibleIds,
    rgbAccountId,
    rgbNetwork,
    accountNativeAssets,
    liquidAssets,
    hiddenAssetIdSet,
    rlnAssetStatusById,
    formatBtcAmountOnly,
    formatDisplayAssetAmount,
    setSelectedAsset,
    setCurrentView,
  } = args;
  const getBtcNetworks = (): NetworkType[] => {
    if (networkFilter === "onchain") return ["L1"];
    if (networkFilter === "lightning") return ["LN"];
    if (networkFilter === "spark") return ["Spark"];
    if (networkFilter === "arkade") return ["Arkade"];
    if (networkFilter === "liquid") return ["Liquid"];

    const networks: NetworkType[] = [];
    if (btcOnchain > 0 || isRgbOnchainPending) networks.push("L1");
    if (btcLightning > 0 || isExternalLightningPending || hasFreshExternalLightningBalance) {
      networks.push("LN");
    }
    if (btcSpark > 0 || isSparkBtcPending) networks.push("Spark");
    if (btcArkade > 0 || isArkadeBtcPending) networks.push("Arkade");
    if (btcLiquid > 0 || isLiquidBtcPending) networks.push("Liquid");
    return networks.length > 0 ? networks : ["L1"];
  };

  const walletAssetItems: WalletAssetListItem[] = [];

  // USDT lives as an RGB contract (on-chain + over the RLN node) AND as a Liquid
  // asset. These are distinct tokens on distinct chains, but the user thinks of
  // them as one "USDT", so the Liquid loop below merges into the RGB card (adding
  // a "Liquid" chip + balance) instead of emitting a separate card. Only known
  // Tether ids merge: tickers are issuer-chosen, so a token calling itself USDT
  // keeps its own card. Only combine mainnet with mainnet or testnet with testnet,
  // and only under the "all" filter where both accounts are listed.
  let usdtRgbCard:
    { index: number; decimal: number; precision: number; dominantDecimal: number } | undefined;

  const btcAmt = getFilteredBtcAmount(networkFilter, {
    btcTotal,
    btcOnchain,
    btcLightning,
    btcSpark,
    btcArkade,
    btcLiquid,
  });
  const isSelectedBtcLoading =
    networkFilter === "onchain"
      ? isRgbOnchainPending
      : networkFilter === "lightning"
        ? isExternalLightningPending
        : networkFilter === "spark"
          ? isSparkBtcPending
          : networkFilter === "arkade"
            ? isArkadeBtcPending
            : networkFilter === "liquid"
              ? isLiquidBtcPending
              : isBtcLoading;

  if (shouldShowBtcAssetForProtocolFilter(protocolFilter)) {
    walletAssetItems.push({
      id: "btc",
      ticker: "BTC",
      name: "Bitcoin",
      displayBalance: isSelectedBtcLoading
        ? "Loading..."
        : formatBtcAmountOnly(networkFilter === "all" ? btcTotal : btcAmt),
      networks: getBtcNetworks(),
      balanceVisible: balanceVisible && !isSelectedBtcLoading,
      accentColor: colors.network.bitcoin,
      status: !isSelectedBtcLoading && hasPendingBtc ? "pending" : undefined,
      onClick: () => {
        setSelectedAsset(null);
        setCurrentView("asset-detail");
      },
    });
  }

  if (
    !isAssetsLoading &&
    (protocolFilter === "all" || protocolFilter === "rgb") &&
    networkFilter !== "spark" &&
    networkFilter !== "arkade" &&
    networkFilter !== "liquid"
  ) {
    for (const asset of rgbAssets) {
      const bal = asset.balance as Record<string, number>;
      const offChainBalance = Number(bal?.offchain_outbound || 0);
      // RLN reports the on-chain RGB amount in `future`; node-less RGB-L1 has no
      // Lightning split, so its whole (spendable/settled/total) balance is
      // on-chain. Fall back to it when there's no `future` and no LN portion.
      const onChainBalance =
        Number(bal?.future || 0) ||
        (offChainBalance === 0 ? Number(bal?.spendable ?? bal?.settled ?? bal?.total ?? 0) : 0);
      const totalBalance = onChainBalance + offChainBalance;
      const hasOnChain = onChainBalance > 0;
      const hasOffChain = offChainBalance > 0;

      // `future` is the expected on-chain balance once every pending transfer
      // settles, `spendable`/`settled` is what's already confirmed. The gap is
      // an incoming amount that hasn't confirmed yet — flag the card as pending
      // so the balance isn't shown as if it were fully spendable.
      const confirmedOnChain = Number(bal?.spendable ?? bal?.settled ?? 0);
      const hasPendingIncoming =
        networkFilter !== "lightning" && onChainBalance - confirmedOnChain > 0;

      if (networkFilter === "onchain" && !hasOnChain) continue;
      if (networkFilter === "lightning" && !hasOffChain) continue;
      if (hiddenAssetIdSet.has(asset.asset_id)) continue;
      if (collectibleIds?.has(asset.asset_id)) continue;

      const formatAssetAmount = (amount: number) =>
        formatDisplayAssetAmount(amount, asset.precision || 0);
      // On-chain RGB balance shows the RGB badge; the Lightning (RLN) portion
      // shows the Lightning badge. Both "RGB-L1" and "RGB-LN" render the same
      // RGB logo in kaleido-ui, so use "LN" for the off-chain part to get a
      // distinct Lightning glyph.
      const networks: NetworkType[] =
        networkFilter === "onchain"
          ? ["RGB-L1"]
          : networkFilter === "lightning"
            ? ["LN"]
            : [
                ...(hasOnChain ? (["RGB-L1"] as const) : []),
                ...(hasOffChain ? (["LN"] as const) : []),
              ];

      walletAssetItems.push({
        id: asset.asset_id,
        ticker: asset.ticker,
        name: getDashboardAssetDisplayName(asset.name, asset.ticker),
        logoUri:
          collectibleLogos?.get(asset.asset_id) ??
          rgbAssetLogoOverride(rgbAccountId, rgbNetwork, asset.asset_id),
        displayBalance: formatAssetAmount(
          networkFilter === "onchain"
            ? onChainBalance
            : networkFilter === "lightning"
              ? offChainBalance
              : totalBalance,
        ),
        networks: networks.length > 0 ? networks : ["RGB20"],
        balanceVisible,
        accentColor: colors.network.rgb,
        status:
          rlnAssetStatusById.get(asset.asset_id) ?? (hasPendingIncoming ? "pending" : undefined),
        onClick: () => {
          setSelectedAsset(asset);
          setCurrentView("asset-detail");
        },
      });

      if (networkFilter === "all") {
        if (isKnownUsdtAsset(rgbAccountId, rgbNetwork, asset.asset_id)) {
          usdtRgbCard = {
            index: walletAssetItems.length - 1,
            decimal: totalBalance / Math.pow(10, asset.precision || 0),
            precision: asset.precision || 0,
            dominantDecimal: totalBalance / Math.pow(10, asset.precision || 0),
          };
        }
      }
    }
  }

  if (
    !isAssetsLoading &&
    (protocolFilter === "all" || protocolFilter === "spark" || protocolFilter === "arkade") &&
    (networkFilter === "all" || networkFilter === "spark" || networkFilter === "arkade")
  ) {
    for (const asset of accountNativeAssets) {
      if (protocolFilter === "spark" && asset.accountId !== "SPARK") continue;
      if (protocolFilter === "arkade" && asset.accountId !== "ARKADE") continue;
      if (networkFilter === "spark" && asset.accountId !== "SPARK") continue;
      if (networkFilter === "arkade" && asset.accountId !== "ARKADE") continue;
      if (hiddenAssetIdSet.has(asset.asset_id)) continue;

      const totalBalance = Number(
        asset.balance.spendable || asset.balance.available || asset.balance.total || 0,
      );
      const isSparkAsset = asset.accountId === "SPARK";
      const isUsdbAsset =
        isSparkAsset &&
        getKnownAsset("SPARK", asset.accountNetwork, asset.asset_id)?.ticker === "USDB";

      walletAssetItems.push({
        id: `${asset.accountId.toLowerCase()}-${asset.asset_id}`,
        ticker: asset.ticker,
        name: getDashboardAssetDisplayName(asset.name, asset.ticker),
        displayBalance: formatDisplayAssetAmount(totalBalance, asset.precision),
        networks: [isSparkAsset ? "Spark" : "Arkade"],
        logoUri: trustedAssetLogo(asset.accountId, asset.accountNetwork, asset.asset_id),
        balanceVisible,
        accentColor: isSparkAsset ? colors.tx.swap : colors.network.arkade,
        onClick: () => {
          if (isUsdbAsset) {
            setCurrentView("usdb");
            return;
          }
          setSelectedAsset(mapAssetViewToWalletAsset(asset));
          setCurrentView("asset-detail");
        },
      });
    }
  }

  // Liquid is a separate account, so it remains in the unfiltered wallet view
  // and disappears only while the RGB-specific layer selector is active.
  if (
    !isAssetsLoading &&
    (protocolFilter === "all" || protocolFilter === "liquid") &&
    (networkFilter === "all" || networkFilter === "liquid")
  ) {
    for (const asset of liquidAssets) {
      // Hidden Liquid assets are skipped before the USDT card merge below,
      // so hiding the Liquid backing leaves the RGB card (and vice versa) intact.
      if (hiddenAssetIdSet.has(asset.asset_id)) continue;

      const totalBalance = Number(
        asset.balance.spendable || asset.balance.available || asset.balance.total || 0,
      );
      const liquidDecimal = totalBalance / Math.pow(10, asset.precision || 0);

      // Merge Liquid USDt into the RGB USDT card (see usdtRgbCard): one card
      // carrying RGB-L1 / RGB-LN / Liquid chips and a summed balance. Tapping
      // routes to the dominant-balance backing's detail.
      const sameFiatNetwork = (rgbNetwork === "mainnet") === (asset.accountNetwork === "mainnet");
      const rgbCard =
        sameFiatNetwork && isKnownUsdtAsset("LIQUID", asset.accountNetwork, asset.asset_id)
          ? usdtRgbCard
          : undefined;
      if (rgbCard) {
        const item = walletAssetItems[rgbCard.index];
        if (!item.networks?.includes("Liquid")) {
          item.networks = [...(item.networks ?? []), "Liquid"];
        }
        const prec = Math.max(rgbCard.precision, asset.precision || 0);
        rgbCard.decimal += liquidDecimal;
        rgbCard.precision = prec;
        const combinedRaw = Math.round(rgbCard.decimal * Math.pow(10, prec));
        item.displayBalance = formatDisplayAssetAmount(combinedRaw, prec);
        if (liquidDecimal > rgbCard.dominantDecimal) {
          rgbCard.dominantDecimal = liquidDecimal;
          const liquidView = asset;
          item.onClick = () => {
            setSelectedAsset(mapAssetViewToWalletAsset(liquidView));
            setCurrentView("asset-detail");
          };
        }
        continue;
      }

      walletAssetItems.push({
        id: `liquid-${asset.asset_id}`,
        ticker: asset.ticker,
        name: getDashboardAssetDisplayName(asset.name, asset.ticker),
        displayBalance: formatDisplayAssetAmount(totalBalance, asset.precision),
        networks: ["Liquid"],
        logoUri: trustedAssetLogo(asset.accountId, asset.accountNetwork, asset.asset_id),
        balanceVisible,
        accentColor: colors.network.liquid,
        onClick: () => {
          setSelectedAsset(mapAssetViewToWalletAsset(asset));
          setCurrentView("asset-detail");
        },
      });
    }
  }

  return walletAssetItems;
}

/** Treat registered mainnet dollar-pegged assets as worth one dollar per unit. */
export function calculateTokenValueSats(
  assetInventory: UnifiedAssetView[],
  activeRgbAccountId: "RGB" | "RGB_L1",
  btcPriceUSD: number,
  accountNetwork: (accountId: WalletAccountId) => WalletAccountNetwork,
): number {
  if (!btcPriceUSD || btcPriceUSD <= 0) return 0;
  let totalSats = 0;
  const visibleRgbAssetIds = new Set(
    getVisibleDashboardRgbAssets(assetInventory, activeRgbAccountId).map((asset) => asset.key),
  );
  for (const asset of assetInventory) {
    if (
      (asset.accountId === "RGB" || asset.accountId === "RGB_L1") &&
      !visibleRgbAssetIds.has(asset.key)
    ) {
      continue;
    }
    if (asset.isNativeBtc) continue;
    const network = accountNetwork(asset.accountId);
    if (network !== "mainnet" || asset.accountNetwork !== network) continue;
    if (!getKnownAsset(asset.accountId, network, asset.asset_id)?.usdPeg) continue;
    const displayAmount = asset.balance.total / Math.pow(10, asset.precision || 0);
    totalSats += Math.round((displayAmount / btcPriceUSD) * 100_000_000);
  }
  return totalSats;
}
