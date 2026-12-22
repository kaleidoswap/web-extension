import { useTranslation } from "react-i18next";
import {
  confirmationCount,
  useRgbConfirmationProgress,
} from "@/components/activity/use-rgb-confirmations";
import { SkeletonListRows } from "@/components/shared/skeleton";
import { cn, Icon, StatusBadge } from "kaleido-ui";
import { NetworkBadgeWrapper } from "../shared/NetworkBadgeWrapper";
import { AssetActivityFilters } from "./AssetActivityFilters";
import { formatDate, getActivityFilterLabel, mapStatusToBadge } from "./helpers";
import type {
  AssetActivityFilter,
  BtcActivityFilter,
  BtcActivityItem,
  RgbActivityItem,
} from "./types";

interface AssetActivitySectionProps {
  isBitcoin: boolean;
  isRgbAsset: boolean;
  assetTicker: string;
  formatBtc: (sat: number) => string;

  // BTC activity
  isBtcActivityLoading: boolean;
  btcActivityError: string | null;
  filteredBtcActivity: BtcActivityItem[];
  availableBtcActivityFilters: BtcActivityFilter[];
  btcActivityFilter: BtcActivityFilter;
  onBtcFilterChange: (filter: BtcActivityFilter) => void;
  onRefreshBtc: () => void;

  // RGB / account asset activity
  isActivityLoading: boolean;
  activityError: string | null;
  filteredRgbActivity: RgbActivityItem[];
  availableAssetActivityFilters: AssetActivityFilter[];
  assetActivityFilter: AssetActivityFilter;
  onAssetFilterChange: (filter: AssetActivityFilter) => void;
  onRefreshRgb: () => void;
}

/** Loading placeholder rows shared by the BTC and RGB activity lists. */
function ActivitySkeleton({
  titleWidth,
  sublineWidth,
}: {
  titleWidth: string;
  sublineWidth: string;
}) {
  return <SkeletonListRows titleWidth={titleWidth} sublineWidth={sublineWidth} />;
}

/**
 * "Recent Activity" section of the asset detail screen: refresh control,
 * network filter chips, and the filtered transaction list (BTC layers or a
 * single RGB/Spark/Arkade asset), including loading / error / empty states.
 */
export function AssetActivitySection({
  isBitcoin,
  isRgbAsset,
  assetTicker,
  formatBtc,
  isBtcActivityLoading,
  btcActivityError,
  filteredBtcActivity,
  availableBtcActivityFilters,
  btcActivityFilter,
  onBtcFilterChange,
  onRefreshBtc,
  isActivityLoading,
  activityError,
  filteredRgbActivity,
  availableAssetActivityFilters,
  assetActivityFilter,
  onAssetFilterChange,
  onRefreshRgb,
}: AssetActivitySectionProps) {
  const { t } = useTranslation();
  const rgbConfirmations = useRgbConfirmationProgress(filteredRgbActivity);
  return (
    <div className="pt-2">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-xs font-bold uppercase tracking-widest text-foreground/80">
          Recent Activity
        </h2>
        {isBitcoin && !isBtcActivityLoading && (
          <button
            type="button"
            aria-label="Refresh activity"
            onClick={onRefreshBtc}
            className="flex size-7 items-center justify-center rounded-full border border-white/[0.08] bg-card/70 text-muted-foreground transition-all hover:bg-white/[0.08] hover:text-foreground active:scale-90"
          >
            <Icon name="refresh" className="text-icon-sm" />
          </button>
        )}
        {!isBitcoin && !isActivityLoading && (
          <button
            type="button"
            aria-label="Refresh activity"
            onClick={onRefreshRgb}
            className="flex size-7 items-center justify-center rounded-full border border-white/[0.08] bg-card/70 text-muted-foreground transition-all hover:bg-white/[0.08] hover:text-foreground active:scale-90"
          >
            <Icon name="refresh" className="text-icon-sm" />
          </button>
        )}
      </div>

      {isBitcoin && availableBtcActivityFilters.length > 1 && (
        <AssetActivityFilters
          filters={availableBtcActivityFilters}
          activeFilter={btcActivityFilter}
          onSelect={(filter) => onBtcFilterChange(filter as BtcActivityFilter)}
        />
      )}

      {!isBitcoin && isRgbAsset && availableAssetActivityFilters.length > 1 && (
        <AssetActivityFilters
          filters={availableAssetActivityFilters}
          activeFilter={assetActivityFilter}
          onSelect={(filter) => onAssetFilterChange(filter as AssetActivityFilter)}
        />
      )}

      <div className="space-y-3">
        {/* ── BTC activity ── */}
        {isBitcoin &&
          (isBtcActivityLoading ? (
            <ActivitySkeleton titleWidth="w-28" sublineWidth="w-20" />
          ) : btcActivityError ? (
            <div className="text-center py-8 text-muted-foreground">
              <Icon name="error_outline" className="text-icon-3xl mb-2 opacity-40 block" />
              <p className="text-xs">{btcActivityError}</p>
            </div>
          ) : filteredBtcActivity.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <p>
                {btcActivityFilter === "all"
                  ? "No transactions yet"
                  : `No ${getActivityFilterLabel(btcActivityFilter).toLowerCase()} activity yet`}
              </p>
            </div>
          ) : (
            filteredBtcActivity.slice(0, 10).map((item) => (
              <div
                key={item.id}
                data-testid={`btc-activity-${item.id}`}
                className="flex items-center justify-between gap-3 rounded-2xl bg-card p-4 shadow-inner transition-colors hover:bg-accent"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    data-testid="btc-activity-icon"
                    className={cn(
                      "flex size-10 shrink-0 items-center justify-center rounded-lg shadow-inner",
                      item.type === "receive"
                        ? "bg-primary/20 text-primary"
                        : "bg-black/20 text-muted-foreground",
                    )}
                  >
                    <Icon
                      name={item.type === "receive" ? "arrow_downward" : "arrow_outward"}
                      className="text-icon-xl"
                    />
                  </div>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-bold text-body tracking-wide text-white">
                      {item.title}
                    </span>
                    <div className="flex items-center gap-2 mt-1">
                      <StatusBadge
                        status={mapStatusToBadge(item.status)}
                        className="text-xxs px-1.5 py-0.5"
                      />
                      <span className="text-xxs text-muted-foreground">
                        {formatDate(item.timestamp)}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                  <span data-testid="btc-activity-network">
                    <NetworkBadgeWrapper network={item.layer} showLabel size="sm" />
                  </span>
                  <p
                    data-testid="btc-activity-amount"
                    className={cn(
                      "font-bold text-body tracking-wide",
                      item.type === "receive" ? "text-primary" : "text-white",
                    )}
                  >
                    {item.type === "receive" ? "+" : "-"}
                    {formatBtc(item.amountSat)}
                  </p>
                </div>
              </div>
            ))
          ))}

        {/* ── RGB activity — loading ── */}
        {!isBitcoin && isActivityLoading && (
          <ActivitySkeleton titleWidth="w-24" sublineWidth="w-16" />
        )}

        {/* ── RGB activity — error ── */}
        {!isBitcoin && !isActivityLoading && activityError && (
          <div className="text-center py-8 text-muted-foreground">
            <Icon name="error_outline" className="text-icon-3xl mb-2 opacity-40 block" />
            <p className="text-xs">{activityError}</p>
          </div>
        )}

        {/* ── RGB activity — empty ── */}
        {!isBitcoin && !isActivityLoading && !activityError && filteredRgbActivity.length === 0 && (
          <div className="text-center py-8 text-muted-foreground">
            <Icon name="history_toggle_off" className="text-icon-4xl mb-2 opacity-50 block" />
            <p>
              {assetActivityFilter === "all"
                ? "No history for this asset yet"
                : `No ${getActivityFilterLabel(assetActivityFilter).toLowerCase()} activity for this asset yet`}
            </p>
          </div>
        )}

        {/* ── RGB activity — items ── */}
        {!isBitcoin &&
          !isActivityLoading &&
          filteredRgbActivity.map((item) => {
            const isSwap = item.type === "swap";
            const isReceive = !isSwap && (item.type === "receive" || item.type === "issuance");
            const iconName = isSwap
              ? "swap_horiz"
              : item.type === "issuance"
                ? "token"
                : isReceive
                  ? "south_west"
                  : "north_east";
            const amountColor = isSwap ? "text-white" : isReceive ? "text-primary" : "text-white";
            const iconBg = isSwap
              ? "bg-white/10 text-white"
              : isReceive
                ? "bg-primary/20 text-primary"
                : "bg-white/10 text-muted-foreground";

            return (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 rounded-2xl bg-card p-4 shadow-inner transition-colors hover:bg-accent"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className={cn(
                      "flex size-10 shrink-0 items-center justify-center rounded-xl shadow-inner",
                      iconBg,
                    )}
                  >
                    <Icon name={iconName} className="text-icon-xl" />
                  </div>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-bold text-sm text-white tracking-wide">
                      {isSwap
                        ? `Swapped ${assetTicker}`
                        : item.kind === "Mint"
                          ? t("rgbPhase.minted")
                          : item.type === "issuance"
                            ? "Issuance"
                            : isReceive
                              ? `Received ${assetTicker}`
                              : `Sent ${assetTicker}`}
                    </span>
                    <div className="flex items-center gap-2 mt-1">
                      <StatusBadge
                        status={mapStatusToBadge(item.status)}
                        className="text-xxs px-1.5 py-0.5"
                      />
                      {item.status === "pending" && item.phase && (
                        <span
                          data-testid="rgb-transfer-phase"
                          className="text-xxs font-semibold text-warning"
                        >
                          {item.phase === "confirming" &&
                          confirmationCount(rgbConfirmations.get(item.id))
                            ? t("rgbPhase.confirmingProgress", {
                                ...confirmationCount(rgbConfirmations.get(item.id)),
                              })
                            : t(`rgbPhase.${item.phase}`)}
                        </span>
                      )}
                      <span className="text-xxs text-muted-foreground">
                        {formatDate(item.timestamp)}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex min-w-0 max-w-[50%] shrink-0 flex-col items-end gap-1 text-right">
                  <NetworkBadgeWrapper network={item.layer} showLabel size="sm" />
                  <p
                    className={cn(
                      "max-w-full truncate font-bold text-sm tracking-wide",
                      amountColor,
                    )}
                    title={`${isSwap ? "" : isReceive ? "+" : "-"}${item.amount} ${assetTicker}`}
                  >
                    {isSwap ? "" : isReceive ? "+" : "-"}
                    {item.amount}{" "}
                    <span className="text-xxs text-muted-foreground uppercase">{assetTicker}</span>
                  </p>
                </div>
              </div>
            );
          })}
      </div>
    </div>
  );
}
