import { useState, useMemo } from "react";
import { useBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import { bottomNavItems } from "./shared/bottom-nav-items";
import {
  cn,
  Tabs,
  TabsContent,
  Button,
  PageHeader,
  ScrollArea,
  ActivityList,
  ActivityFilterBar,
  ActivityNetworkFilters,
  ActivityTypeTabs,
  Icon,
  LiquidNetworkIcon,
  RgbNetworkIcon,
  BottomNav,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "kaleido-ui";
import { FlowVisual } from "./shared/FlowVisual";
import { Spinner } from "./shared/spinner";
import { MultiLayerOrbitEmpty } from "./shared/MultiLayerOrbitEmpty";
import { OnchainIcon } from "./shared/OnchainIcon";
import { NetworkBadgeWrapper } from "./shared/NetworkBadgeWrapper";

// Types + pure formatters live in ./activity/ so this file can stay focused
// on data fetching, hooks, and JSX. Anything side-effect-free belongs there.
import type {
  ActivityItem,
  ActivityNetworkFilter,
  ActivityTab,
  StatusFilter,
} from "./activity/types";
import { getCarrierInfo } from "./activity/carrier";
import {
  formatCarrierValue,
  mapStatusToListStatus,
  matchesActivityNetwork,
  matchesActivitySearch,
  matchesActivityTab,
} from "./activity/formatters";
import { useActivityData } from "./activity/use-activity-data";
import { ActivityDetailsPanel } from "./activity/ActivityDetailsPanel";
import { confirmationCount, useRgbConfirmationProgress } from "./activity/use-rgb-confirmations";
import { RgbSendCancel } from "./activity/RgbSendCancel";
import { isCancellableRgbSend } from "./activity/rgb-send-cancel-model";
import { refreshBalances } from "@/lib/runtime/background-api-protocol";
import { useTranslation } from "react-i18next";
import { ArkadeIntentsSwapDetail } from "./intents/ArkadeIntentsSwapDetail";
import { useArkadeIntentsSwaps } from "@/hooks/use-arkade-intents-swaps";
import { takeRequestedIntentsSwapDetail } from "@/lib/intents/intents-detail-request";
import {
  takeRequestedMakerSwapDetail,
  type MakerSwapDetailRequest,
} from "@/lib/swap/maker-swap-request";
import { makerRefundState } from "./swap/maker-refund-model";
import { MakerSwapDetail } from "./swap/MakerSwapDetail";
import { useMakerSwaps } from "@/hooks/use-maker-swaps";

const INTENTS_ACTIVITY_PREFIX = "arkade-intents-";
const MAKER_ACTIVITY_PREFIX = "maker-v2-";

// ============================================================================
// Activity Component
// ============================================================================

export function Activity() {
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const { format: formatBtcAmount } = useBitcoinFormat();

  const { items, isLoading, isSettling, isRefreshing, loadError, loadWarning, refresh } =
    useActivityData();

  const [activeTab, setActiveTab] = useState<ActivityTab>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [networkFilter, setNetworkFilter] = useState<ActivityNetworkFilter>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  // Item whose carrier-value explainer is open (null = closed).
  const [carrierInfoItem, setCarrierInfoItem] = useState<ActivityItem | null>(null);
  const { t } = useTranslation();
  const { reload: reloadIntentsSwaps } = useArkadeIntentsSwaps();
  // Full-screen Intents swap detail; seeded by the home banner's hand-off.
  const [intentsDetailId, setIntentsDetailId] = useState<string | null>(() =>
    takeRequestedIntentsSwapDetail(),
  );
  const { swaps: makerSwaps, reload: reloadMakerSwaps } = useMakerSwaps();
  // Full-screen maker swap detail, on the swap's own network; seeded by a
  // hand-off from another screen (the home banner).
  const [makerDetail, setMakerDetail] = useState<MakerSwapDetailRequest | null>(() =>
    takeRequestedMakerSwapDetail(),
  );
  const openMakerSwap = (id: string, review = false) => setMakerDetail({ id, review });

  const copyToClipboard = async (text: string, fieldId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(fieldId);
      setTimeout(() => setCopiedField(null), 2000);
    } catch (err) {
      log.error("Failed to copy:", err);
    }
  };

  // ============================================================================
  // Filtering
  // ============================================================================

  const networkScopedItems = useMemo(
    () => items.filter((item) => matchesActivityNetwork(item.layer, networkFilter)),
    [items, networkFilter],
  );

  const availableNetworkFilters = useMemo(() => {
    const options: ActivityNetworkFilter[] = ["all"];
    if (items.some((item) => item.layer === "L1" || item.layer === "RGB-L1"))
      options.push("onchain");
    if (items.some((item) => item.layer === "LN" || item.layer === "RGB-LN"))
      options.push("lightning");
    if (items.some((item) => matchesActivityNetwork(item.layer, "rgb"))) options.push("rgb");
    if (items.some((item) => item.layer === "Spark")) options.push("spark");
    if (items.some((item) => item.layer === "Arkade")) options.push("arkade");
    if (items.some((item) => item.layer === "Liquid")) options.push("liquid");
    return options;
  }, [items]);
  const availableNetworkFilterOptions = useMemo(
    () =>
      availableNetworkFilters.map((filter) => ({
        value: filter,
        label:
          filter === "onchain"
            ? "On-chain"
            : filter === "lightning"
              ? "Lightning"
              : filter === "rgb"
                ? "RGB"
                : filter === "spark"
                  ? "Spark"
                  : filter === "arkade"
                    ? "Arkade"
                    : filter === "liquid"
                      ? "Liquid"
                      : "All",
        icon:
          filter === "onchain" ? (
            <OnchainIcon className="size-3" />
          ) : filter === "liquid" ? (
            <LiquidNetworkIcon className="size-3" alt="" />
          ) : filter === "rgb" ? (
            <RgbNetworkIcon className="size-3" alt="" />
          ) : undefined,
      })),
    [availableNetworkFilters],
  );

  const filteredItems = useMemo(() => {
    return networkScopedItems.filter((item) => {
      if (activeTab !== "all" && !matchesActivityTab(item.type, activeTab)) return false;

      if (statusFilter !== "all" && item.status !== statusFilter) return false;

      if (searchTerm) {
        return matchesActivitySearch(item, searchTerm);
      }

      return true;
    });
  }, [networkScopedItems, activeTab, statusFilter, searchTerm]);

  const hasToolbarFilters = statusFilter !== "all" || searchTerm !== "";
  const hasActiveFilters = networkFilter !== "all" || hasToolbarFilters;

  const clearFilters = () => {
    setNetworkFilter("all");
    setStatusFilter("all");
    setSearchTerm("");
  };

  const tabCounts = useMemo(
    () => ({
      all: networkScopedItems.length,
      received: networkScopedItems.filter((i) => matchesActivityTab(i.type, "received")).length,
      sent: networkScopedItems.filter((i) => matchesActivityTab(i.type, "sent")).length,
      swaps: networkScopedItems.filter((i) => matchesActivityTab(i.type, "swaps")).length,
    }),
    [networkScopedItems],
  );

  // ============================================================================
  // Render
  // ============================================================================

  const rgbConfirmations = useRgbConfirmationProgress(filteredItems);

  if (intentsDetailId) {
    return (
      <ArkadeIntentsSwapDetail
        swapId={intentsDetailId}
        onBack={() => {
          setIntentsDetailId(null);
          void reloadIntentsSwaps();
          void refresh();
        }}
      />
    );
  }

  if (makerDetail) {
    return (
      <MakerSwapDetail
        swapId={makerDetail.id}
        initialReview={makerDetail.review}
        onBack={() => {
          setMakerDetail(null);
          void reloadMakerSwaps();
          void refresh();
        }}
      />
    );
  }

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader
        title="Activity"
        right={
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={isRefreshing}
            aria-label="Refresh activity"
            title="Refresh activity"
            className="flex size-8 items-center justify-center rounded-full text-white/55 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
          >
            <Icon
              name="refresh"
              className={cn("text-icon-md", isRefreshing && "ks-refresh-spin animate-spin")}
            />
          </button>
        }
      />

      <ScrollArea className="flex-1" viewportAs="main" viewportClassName="pb-28">
        {/* Search & Filter Bar — network chips toggle themselves off, so
            selecting one alone does not add a redundant clear action. */}
        <div className="px-5 pt-3 pb-2.5 space-y-2.5 relative z-10">
          <ActivityFilterBar
            searchTerm={searchTerm}
            onSearchTermChange={setSearchTerm}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            hasActiveFilters={hasToolbarFilters}
            onClearFilters={clearFilters}
            searchPlaceholder="Search assets..."
            statusOptions={[
              { value: "all", label: "All Status" },
              { value: "confirmed", label: "Confirmed" },
              { value: "pending", label: "Pending" },
              { value: "failed", label: "Failed" },
            ]}
          />
          <ActivityNetworkFilters
            filters={availableNetworkFilterOptions}
            activeFilter={networkFilter}
            onChange={(nextFilter) =>
              setNetworkFilter((currentFilter) =>
                nextFilter !== "all" && nextFilter === currentFilter ? "all" : nextFilter,
              )
            }
          />
        </div>

        {loadWarning && (
          <div
            className="mx-5 mb-2 rounded-xl border border-warning/20 bg-warning/10 px-3 py-2 text-xs text-warning"
            role="status"
          >
            {loadWarning}
          </div>
        )}

        {/* Category Tabs */}
        <div className="px-5 pb-3">
          <Tabs value={activeTab} onValueChange={(val) => setActiveTab(val as ActivityTab)}>
            <ActivityTypeTabs counts={tabCounts} />

            {(["all", "received", "swaps", "sent"] as const).map((tab) => (
              <TabsContent
                key={tab}
                value={tab}
                data-testid={`activity-tab-${tab}`}
                className="mt-4"
              >
                {renderList()}
              </TabsContent>
            ))}
          </Tabs>
        </div>
      </ScrollArea>
      <BottomNav
        activeView="activity-list"
        items={bottomNavItems}
        onChange={setCurrentView}
        className="[&>div]:justify-between [&>div]:px-2"
      />
      <div className="pointer-events-none fixed bottom-0 left-0 right-1 z-20 h-20 bg-gradient-to-t from-background to-transparent" />

      {/* Carrier-value explainer — opened from the carrier row in the
          expanded details. Explains the concept, then shows the facts of
          this specific carrier (value, outpoint / payment hash, state). */}
      <Dialog
        open={carrierInfoItem !== null}
        onOpenChange={(open) => {
          if (!open) setCarrierInfoItem(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>What is this Bitcoin value?</DialogTitle>
            <DialogDescription className="pt-2 text-left">
              {carrierInfoItem && getCarrierInfo(carrierInfoItem.layer)?.explainer}
            </DialogDescription>
          </DialogHeader>
          {carrierInfoItem?.btcAmountMsat != null && (
            <div className="space-y-1 rounded-xl bg-white/5 p-3 font-mono text-xs text-white/90">
              <CarrierFactRow
                label={getCarrierInfo(carrierInfoItem.layer)?.factLabel ?? "Value"}
                value={`${Math.floor(carrierInfoItem.btcAmountMsat / 1000).toLocaleString("en-US")} sats`}
              />
              {carrierInfoItem.layer === "Arkade" && carrierInfoItem.kind && (
                <CarrierFactRow label="State" value={carrierInfoItem.kind} />
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );

  // ============================================================================
  // Transaction list renderer
  // ============================================================================

  function renderList() {
    return (
      <div data-testid="activity-list">
        <ActivityList
          items={filteredItems.map((item) => {
            const inbound =
              item.direction != null
                ? item.direction === "inbound"
                : item.type === "receive" ||
                  item.type === "issuance" ||
                  item.type === "ark_vtxo" ||
                  item.type === "ark_boarding";
            const progress = confirmationCount(rgbConfirmations.get(item.id));
            const rowLabel = progress
              ? t("rgbPhase.confirmingProgress", { ...progress })
              : item.label;
            const carrierSats =
              item.btcAmountMsat != null && getCarrierInfo(item.layer)
                ? Math.floor(item.btcAmountMsat / 1000)
                : null;
            return {
              id: item.id,
              direction: inbound ? ("inbound" as const) : ("outbound" as const),
              status: mapStatusToListStatus(item.status),
              displayAmount:
                item.rawSats !== undefined ? formatBtcAmount(item.rawSats) : item.amount,
              unit: item.rawSats !== undefined ? undefined : item.assetTicker,
              // Asset transfers with a sats leg (RGB-LN payments, Arkade asset
              // VTXOs) show the signed carrier value under the asset amount.
              // Plain text here — the explainer lives on the carrier row in
              // the expanded details.
              subAmount:
                carrierSats != null
                  ? `${inbound ? "+" : "-"}${formatCarrierValue(carrierSats)}`
                  : // A swap's headline amount is only half the story — show the
                    // side that was given up right on the row.
                    item.type === "swap" && item.from
                    ? item.from
                    : rowLabel,
              timestamp: Math.floor((item.timestamp ?? Date.now()) / 1000),
              networkBadge: (
                <span aria-hidden data-testid="activity-row-network" data-network={item.layer}>
                  <NetworkBadgeWrapper network={item.layer} size="sm" />
                </span>
              ),
              label: rowLabel,
              data: item,
            };
          })}
          isLoading={isLoading || ((isSettling || isRefreshing) && filteredItems.length === 0)}
          error={items.length === 0 ? loadError : null}
          hasActiveFilters={hasActiveFilters}
          expandedId={expandedId}
          onExpandedChange={setExpandedId}
          onRetry={refresh}
          onClearFilters={clearFilters}
          emptyIcon={
            activeTab === "swaps" ? (
              <FlowVisual kind="swap" state="active" fromNetwork="btc" toNetwork="rgb" size={88} />
            ) : (
              <MultiLayerOrbitEmpty />
            )
          }
          renderEmptyActions={() => (
            <div className="w-full max-w-56">
              <Button variant="h1" size="lg" onClick={() => setCurrentView("deposit")}>
                <Icon name="call_received" className="text-icon-lg" />
                Receive
              </Button>
            </div>
          )}
          renderDetails={(activityItem) =>
            activityItem.data ? (
              <>
                <ActivityDetailsPanel
                  item={activityItem.data}
                  confirmationProgress={rgbConfirmations.get(activityItem.data.id) ?? null}
                  copiedField={copiedField}
                  onCopy={copyToClipboard}
                  formatBtcAmount={formatBtcAmount}
                  onCarrierInfo={() => setCarrierInfoItem(activityItem.data!)}
                />
                {isCancellableRgbSend(activityItem.data) && (
                  <RgbSendCancel item={activityItem.data} onChanged={() => void refresh()} />
                )}
                {!isCancellableRgbSend(activityItem.data) &&
                  activityItem.data.source === "transfer" &&
                  activityItem.data.status === "pending" && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="mt-3 w-full"
                      data-testid="rgb-transfer-check-status"
                      onClick={() =>
                        void refreshBalances()
                          .catch(() => undefined)
                          .then(() => refresh())
                      }
                    >
                      <Icon name="refresh" size="sm" />
                      Check status
                    </Button>
                  )}
                {activityItem.data.id.startsWith(INTENTS_ACTIVITY_PREFIX) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-3 w-full"
                    data-testid="intents-open-detail"
                    onClick={() =>
                      setIntentsDetailId(
                        activityItem.data!.id.slice(INTENTS_ACTIVITY_PREFIX.length),
                      )
                    }
                  >
                    <Icon name="receipt_long" size="sm" />
                    {t("arkadeLive.openSwapDetail")}
                  </Button>
                )}
                {activityItem.data.id.startsWith(MAKER_ACTIVITY_PREFIX) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-3 w-full"
                    data-testid="maker-swap-open-detail"
                    onClick={() =>
                      // The details screen, not the swap form: the form is
                      // scoped to the swap network in Settings, the swap is not.
                      openMakerSwap(activityItem.data!.id.slice(MAKER_ACTIVITY_PREFIX.length))
                    }
                  >
                    <Icon name="receipt_long" size="sm" />
                    {t("arkadeLive.openSwapDetail")}
                  </Button>
                )}
                {(() => {
                  if (!activityItem.data.id.startsWith(MAKER_ACTIVITY_PREFIX)) return null;
                  const id = activityItem.data.id.slice(MAKER_ACTIVITY_PREFIX.length);
                  const swap = makerSwaps.find((candidate) => candidate.id === id);
                  const refund = swap ? makerRefundState(swap) : null;
                  if (refund?.kind !== "available" && refund?.kind !== "available-from-block") {
                    return null;
                  }
                  return (
                    <div className="mt-3 space-y-2" data-testid="maker-activity-refund">
                      <p className="text-center text-xs font-semibold text-warning">
                        {refund.kind === "available"
                          ? t("makerSwap.refundAvailable")
                          : t("makerSwap.refundAvailableFromBlock", { block: refund.block })}
                      </p>
                      <Button
                        size="sm"
                        className="w-full bg-warning text-background hover:bg-warning/90"
                        data-testid="maker-activity-refund-button"
                        onClick={() => openMakerSwap(id, true)}
                      >
                        <Icon
                          name={refund.kind === "available" ? "arrow_back" : "schedule"}
                          size="sm"
                        />
                        {refund.kind === "available"
                          ? t("makerSwap.refundButton")
                          : t("makerSwap.refundReviewTitle")}
                      </Button>
                    </div>
                  );
                })()}
              </>
            ) : null
          }
        />
        {isSettling && !isLoading && filteredItems.length > 0 && (
          <div
            role="status"
            className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground"
          >
            <Spinner size="xs" tone="muted" />
            Loading activity...
          </div>
        )}
      </div>
    );
  }
}

/** Label · dotted leader · value — one fact line in the carrier explainer,
 * matching the detail-row language of the expanded card. */
function CarrierFactRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-h-6 items-center gap-3">
      <span className="shrink-0 font-display text-xxs font-bold uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
      <span aria-hidden className="min-w-4 flex-1 border-b border-dotted border-white/15" />
      <span>{value}</span>
    </div>
  );
}
