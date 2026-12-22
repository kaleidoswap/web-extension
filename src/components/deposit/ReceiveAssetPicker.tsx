import { useEffect, useState } from "react";
import { AssetIcon, cn, Icon, NetworkBadge, PageHeader, ScrollArea } from "kaleido-ui";
import type { DepositAccountId, DepositSelectionAsset as UiAsset } from "kaleido-ui";
import { BottomSheet } from "@/components/shared/BottomSheet";
import { qrNetworkLogo } from "@/components/shared/qr-network-logo";
import { ANY_RGB_ASSET_ID } from "./picker-assets";
import { trustedAssetLogo } from "@/lib/assets/known-assets";
import type { Asset } from "./amount-helpers";
import { BTC_ASSET_ID } from "@/types/wallet";

type DepositSelectionAsset = UiAsset &
  Pick<Asset, "artworkAccount" | "artworkNetwork" | "knownStablecoin">;

const PROTOCOL_BADGE: Record<string, { label: string; className: string }> = {
  RGB: { label: "RGB", className: "bg-network-rgb-chip text-network-rgb-text" },
  SPARK: { label: "Spark", className: "bg-network-spark-chip text-network-spark-text" },
  ARKADE: { label: "Arkade", className: "bg-network-arkade-chip text-network-arkade-text" },
  LIQUID: { label: "Liquid", className: "bg-network-liquid-chip text-network-liquid-text" },
};

function formatBalance(asset: DepositSelectionAsset): string {
  const raw = asset.balance ?? 0;
  const precision = asset.precision ?? 0;
  return (raw / 10 ** precision).toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.min(precision, 8),
  });
}

const NEW_ASSET_OPTIONS: Array<{
  account: DepositAccountId;
  title: string;
  subtitle: string;
  className: string;
}> = [
  {
    account: "RGB",
    title: "New RGB Asset",
    subtitle: "Any RGB asset, on Bitcoin",
    className: "bg-primary/10 hover:bg-primary/20",
  },
  {
    account: "SPARK",
    title: "New Spark Asset",
    subtitle: "A token on Spark",
    className: "bg-info/10 hover:bg-info/20",
  },
  {
    account: "ARKADE",
    title: "New Arkade Asset",
    subtitle: "An asset on Arkade",
    className: "bg-network-arkade/10 hover:bg-network-arkade/20",
  },
  {
    account: "LIQUID",
    title: "New Liquid Asset",
    subtitle: "Any Liquid asset, one address",
    className: "bg-network-liquid/10 hover:bg-network-liquid/20",
  },
];

function AssetRow({
  asset,
  onSelect,
}: {
  asset: DepositSelectionAsset;
  onSelect: (asset: DepositSelectionAsset) => void;
}) {
  const badge = asset.accountId ? PROTOCOL_BADGE[asset.accountId] : undefined;
  const balance = asset.balance ?? 0;
  return (
    <button
      type="button"
      data-testid={`deposit-asset-${asset.asset_id}`}
      className="group flex w-full min-w-0 items-center gap-3 overflow-hidden rounded-2xl bg-white/3 px-4 py-3 text-sm transition-all hover:bg-accent"
      onClick={() => onSelect(asset)}
    >
      <AssetIcon
        ticker={asset.ticker}
        logoUri={trustedAssetLogo(
          asset.artworkAccount ?? asset.accountId,
          asset.artworkNetwork,
          asset.asset_id,
        )}
        networkLogoSrc={asset.accountId === "RGB" ? qrNetworkLogo("rgb") : undefined}
        size={40}
        className="flex-shrink-0"
      />
      <div className="min-w-0 flex-1 text-left">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-bold tracking-wide text-white transition-colors group-hover:text-primary/90">
            {asset.ticker}
          </span>
          {badge && (
            <span
              className={cn(
                "shrink-0 rounded-full px-1.5 py-0.5 text-tiny font-bold uppercase tracking-wider",
                badge.className,
              )}
            >
              {badge.label}
            </span>
          )}
        </div>
        <div className="mt-0.5 truncate text-xs text-white/40">{asset.name ?? "Asset"}</div>
      </div>
      {balance > 0 && (
        <div className="flex-shrink-0 text-right">
          <div className="text-xs font-bold tabular-nums text-white">{formatBalance(asset)}</div>
          <div className="mt-0.5 text-tiny uppercase tracking-wider text-white/35">
            {asset.ticker}
          </div>
        </div>
      )}
      <Icon
        name="arrow_forward"
        className="flex-shrink-0 text-icon-sm text-white/20 transition-colors group-hover:text-white/50"
      />
    </button>
  );
}

function SectionToggle({
  label,
  count,
  open,
  onToggle,
  testId,
  disabled,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  testId?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-expanded={open}
      onClick={onToggle}
      disabled={disabled}
      className={cn(
        "flex w-full items-center gap-2 rounded-2xl px-4 py-2.5 transition-all",
        open ? "bg-white/4" : "bg-white/3 hover:bg-accent",
        disabled && "cursor-default",
      )}
    >
      <span className="text-xxs font-bold uppercase tracking-[0.18em] text-white/55">{label}</span>
      <span className="inline-flex size-5 items-center justify-center rounded-full bg-white/10 text-tiny font-bold text-white/70">
        {count}
      </span>
      <span className="flex-1" />
      {!disabled && (
        <Icon name={open ? "expand_less" : "expand_more"} size="md" className="text-white/40" />
      )}
    </button>
  );
}

export interface ReceiveAssetPickerProps {
  onBack: () => void;
  onBridge: () => void;
  searchQuery: string;
  setSearchQuery: (value: string) => void;
  /** Every receivable asset matching the search: BTC, the "any RGB" entry, owned assets. */
  filteredAssets: DepositSelectionAsset[];
  onSelectAsset: (asset: DepositSelectionAsset) => void;
  /** One tap to an RGB invoice for any asset; absent when RGB on-chain is off. */
  onQuickRgb?: () => void;
  /** Offered when the wallet does not hold USDT over RGB yet. */
  onReceiveUsdt?: () => void;
  handleAddNewAsset: (account: DepositAccountId) => void;
  isRgbConnected: boolean;
  isSparkConnected: boolean;
  isArkadeConnected: boolean;
  isLiquidConnected: boolean;
}

/**
 * Receive, step 1. The two things most people receive come first: Bitcoin and
 * an RGB asset in one tap. Stablecoins the wallet holds are listed open; any
 * other asset sits behind "Your assets" or the search.
 */
export function ReceiveAssetPicker({
  onBack,
  onBridge,
  searchQuery,
  setSearchQuery,
  filteredAssets,
  onSelectAsset,
  onQuickRgb,
  onReceiveUsdt,
  handleAddNewAsset,
  isRgbConnected,
  isSparkConnected,
  isArkadeConnected,
  isLiquidConnected,
}: ReceiveAssetPickerProps) {
  const isSearching = searchQuery.trim() !== "";
  const btcAsset = filteredAssets.find((asset) => asset.asset_id === BTC_ASSET_ID);
  const owned = filteredAssets
    .filter((asset) => asset.asset_id !== BTC_ASSET_ID && asset.asset_id !== ANY_RGB_ASSET_ID)
    .sort((a, b) => (b.balance ?? 0) - (a.balance ?? 0));
  const stables = owned.filter((asset) => asset.knownStablecoin);
  const others = owned.filter((asset) => !asset.knownStablecoin);
  const [othersOpen, setOthersOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  useEffect(() => {
    if (isSearching) setOthersOpen(true);
  }, [isSearching]);
  const newAssetOptions = NEW_ASSET_OPTIONS.filter(
    (option) =>
      (option.account === "RGB" && isRgbConnected) ||
      (option.account === "SPARK" && isSparkConnected) ||
      (option.account === "ARKADE" && isArkadeConnected) ||
      (option.account === "LIQUID" && isLiquidConnected),
  );
  const noResults = isSearching && filteredAssets.length === 0;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground">
      <PageHeader title="Receive" onBack={onBack} />
      <div className="flex-shrink-0 px-5 pb-3 pt-3">
        <div className="relative">
          <Icon
            name="search"
            size="sm"
            className="absolute left-3 top-1/2 -translate-y-1/2 text-white/30"
          />
          <input
            data-testid="deposit-asset-search"
            aria-label="Search assets"
            className="w-full rounded-xl border border-transparent bg-white/5 py-2.5 pl-10 pr-4 text-sm text-white outline-none transition-all placeholder:text-white/25 focus:border-primary/25 focus:bg-white/8"
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search assets..."
            type="text"
            value={searchQuery}
          />
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1" viewportClassName="space-y-1.5 px-5 pb-3">
        {!isSearching && (onQuickRgb || btcAsset) && (
          <div className="grid grid-cols-2 gap-2 pb-1.5">
            {btcAsset && (
              <button
                type="button"
                data-testid="deposit-asset-btc"
                onClick={() => onSelectAsset(btcAsset)}
                className="group flex flex-col items-start gap-2 rounded-2xl bg-white/3 p-3 text-left transition-all hover:bg-accent"
              >
                <AssetIcon ticker="BTC" size={36} />
                <span className="text-sm font-bold text-white group-hover:text-primary/90">
                  Bitcoin
                </span>
                <span className="text-xxs leading-tight text-white/45">
                  Choose destination account next
                </span>
                <span className="flex flex-wrap gap-1">
                  <NetworkBadge network="L1" size="sm" />
                  <NetworkBadge network="LN" size="sm" />
                  {isSparkConnected && <NetworkBadge network="Spark" size="sm" />}
                  {isArkadeConnected && <NetworkBadge network="Arkade" size="sm" />}
                  {isLiquidConnected && <NetworkBadge network="Liquid" size="sm" />}
                </span>
              </button>
            )}
            {onQuickRgb && (
              <button
                type="button"
                data-testid="deposit-quick-rgb"
                onClick={onQuickRgb}
                className="group flex flex-col items-start gap-2 rounded-2xl bg-gradient-to-br from-primary/15 to-primary/5 p-3 text-left transition-all hover:from-primary/25 hover:to-primary/10"
              >
                <AssetIcon ticker="RGB" logoUri={qrNetworkLogo("rgb")} size={36} />
                <span className="text-sm font-bold text-white group-hover:text-primary">
                  RGB asset
                </span>
                <span className="text-xxs leading-tight text-white/55">
                  Invoice for any RGB asset in one tap
                </span>
              </button>
            )}
          </div>
        )}

        {isSearching && btcAsset && <AssetRow asset={btcAsset} onSelect={onSelectAsset} />}

        {noResults ? (
          <div className="py-8 text-center text-sm text-white/30">No assets match your search</div>
        ) : (
          <>
            {(stables.length > 0 || (onReceiveUsdt && !isSearching)) && (
              <div className="space-y-1.5 pt-1" data-testid="deposit-stablecoins">
                <p className="px-1 pt-1 text-xxs font-bold uppercase tracking-[0.18em] text-white/55">
                  Stablecoins
                </p>
                {onReceiveUsdt && !isSearching && (
                  <button
                    type="button"
                    data-testid="deposit-receive-usdt"
                    onClick={onReceiveUsdt}
                    className="group flex w-full min-w-0 items-center gap-3 rounded-2xl bg-white/3 px-4 py-3 text-sm transition-all hover:bg-accent"
                  >
                    <AssetIcon
                      ticker="USDT"
                      networkLogoSrc={qrNetworkLogo("rgb")}
                      size={40}
                      className="flex-shrink-0"
                    />
                    <div className="min-w-0 flex-1 text-left">
                      <div className="font-bold tracking-wide text-white group-hover:text-primary/90">
                        USDT
                      </div>
                      <div className="mt-0.5 truncate text-xs text-white/40">
                        Dollars on Bitcoin
                      </div>
                    </div>
                    <Icon
                      name="arrow_forward"
                      className="flex-shrink-0 text-icon-sm text-white/20 group-hover:text-white/50"
                    />
                  </button>
                )}
                {stables.map((asset) => (
                  <AssetRow key={asset.asset_id} asset={asset} onSelect={onSelectAsset} />
                ))}
              </div>
            )}

            {others.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <SectionToggle
                  label="Your assets"
                  count={others.length}
                  open={othersOpen || isSearching}
                  onToggle={() => !isSearching && setOthersOpen((open) => !open)}
                  testId="deposit-toggle-owned-assets"
                  disabled={isSearching}
                />
                {(othersOpen || isSearching) &&
                  others.map((asset) => (
                    <AssetRow key={asset.asset_id} asset={asset} onSelect={onSelectAsset} />
                  ))}
              </div>
            )}
          </>
        )}

        {!isSearching && (
          <div className="space-y-1.5 pt-2">
            <button
              type="button"
              onClick={onBridge}
              className="group flex w-full items-center gap-3 rounded-2xl bg-white/3 p-3 transition-all hover:bg-accent"
            >
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/15">
                <Icon name="swap_horiz" className="text-lg text-primary" />
              </div>
              <div className="flex-1 text-left">
                <p className="text-sm font-semibold text-white group-hover:text-primary">
                  Bridge from another chain
                </p>
                <p className="text-xxs leading-tight text-white/40">
                  USDC, USDT, ETH, SOL via Flashnet
                </p>
              </div>
              <Icon
                name="arrow_forward"
                className="text-lg text-white/30 group-hover:text-primary"
              />
            </button>
            {newAssetOptions.length > 0 && (
              <button
                type="button"
                data-testid="deposit-add-asset"
                onClick={() => setAddOpen(true)}
                className="group flex w-full items-center gap-3 rounded-2xl bg-white/3 p-3 transition-all hover:bg-accent"
              >
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/15">
                  <Icon name="add" size="md" className="text-primary" />
                </div>
                <div className="flex-1 text-left">
                  <p className="text-sm font-semibold text-white group-hover:text-primary">
                    Add an asset
                  </p>
                  <p className="text-xxs leading-tight text-white/40">
                    An asset this wallet doesn't hold yet
                  </p>
                </div>
                <Icon
                  name="arrow_forward"
                  className="text-lg text-white/30 group-hover:text-primary"
                />
              </button>
            )}
          </div>
        )}
      </ScrollArea>

      <BottomSheet open={addOpen} onClose={() => setAddOpen(false)} title="Add an asset">
        <div className="space-y-2">
          {newAssetOptions.map((option) => (
            <button
              key={option.account}
              type="button"
              data-testid={`deposit-new-asset-${option.account.toLowerCase()}`}
              className={cn(
                "group flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left transition-all",
                option.className,
              )}
              onClick={() => {
                setAddOpen(false);
                handleAddNewAsset(option.account);
              }}
            >
              <AssetIcon ticker={option.account} size={36} className="flex-shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold tracking-wide text-white">{option.title}</div>
                <div className="mt-0.5 text-xxs text-white/40">{option.subtitle}</div>
              </div>
              <Icon name="add" size="sm" className="text-white/30 group-hover:text-white/60" />
            </button>
          ))}
        </div>
      </BottomSheet>
    </div>
  );
}
