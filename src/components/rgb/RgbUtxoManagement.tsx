import { RgbReceiveRequests } from "./RgbReceiveRequests";
import { Spinner } from "@/components/shared/spinner";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  CopyIcon,
  DisclosureCard,
  Icon,
  RgbNetworkIcon,
  ToneBadge,
  cn,
  useToast,
} from "kaleido-ui";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { RgbUnspent } from "@/lib/runtime/background-api-protocol";
import { CreateRgbUtxosModal } from "./CreateRgbUtxosModal";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";
import { useWalletStore } from "@/store/wallet-store";
import { formatSmallUnits } from "@/lib/assets/amounts";
import { explorerTxUrl } from "@/lib/explorer";
import type { WalletAccountNetwork } from "@/lib/wallet/networks";
import { getAssignmentAmount } from "@/protocols/rgb/assignment";

type FilterKey = "all" | "colorable" | "colored" | "reserved" | "normal";

interface UtxoBuckets {
  colorable: RgbUnspent[];
  colored: RgbUnspent[];
  reserved: RgbUnspent[];
  normal: RgbUnspent[];
}

interface AssetDisplayMeta {
  ticker: string;
  name: string;
  precision: number;
}

function isReserved(u: RgbUnspent): boolean {
  return (u.pending_blinded ?? 0) > 0;
}

function bucketize(unspents: RgbUnspent[]): UtxoBuckets {
  const colored: RgbUnspent[] = [];
  const colorable: RgbUnspent[] = [];
  const reserved: RgbUnspent[] = [];
  const normal: RgbUnspent[] = [];

  for (const u of unspents) {
    if (!u.utxo?.colorable) {
      normal.push(u);
      continue;
    }
    if (isReserved(u)) {
      reserved.push(u);
      continue;
    }
    if (u.rgb_allocations && u.rgb_allocations.length > 0) {
      colored.push(u);
    } else {
      colorable.push(u);
    }
  }
  return { colorable, colored, reserved, normal };
}

function sumBtc(unspents: RgbUnspent[]): number {
  return unspents.reduce((acc, u) => acc + (u.utxo?.btc_amount ?? 0), 0);
}

function getAllocationLabel(allocation: RgbUnspent["rgb_allocations"][number]): {
  assetId: string;
  rawAmount: string;
  settled: boolean;
} {
  const assetId = allocation.asset_id ?? "";
  const a = allocation.assignment;
  const rawAmount =
    a === "NonFungible" || (a && typeof a === "object") ? String(getAssignmentAmount(a)) : "—";
  return { assetId, rawAmount, settled: Boolean(allocation.settled) };
}

function shortenOutpoint(outpoint: string): string {
  const [tx, vout] = outpoint.split(":");
  if (!tx || tx.length < 16) return outpoint;
  return `${tx.slice(0, 8)}…${tx.slice(-6)}${vout !== undefined ? `:${vout}` : ""}`;
}

function shortenAssetId(assetId: string): string {
  if (!assetId) return "—";
  if (assetId.length <= 22) return assetId;
  return `${assetId.slice(0, 10)}…${assetId.slice(-8)}`;
}

function formatAllocationAmount(rawAmount: string, asset?: AssetDisplayMeta): string {
  if (rawAmount === "—") return rawAmount;
  if (!asset) return rawAmount;
  if (/^-?\d+$/.test(rawAmount)) {
    const formatted = formatSmallUnits(rawAmount, asset.precision);
    return asset.ticker ? `${formatted} ${asset.ticker}` : formatted;
  }
  return asset.ticker ? `${rawAmount} ${asset.ticker}` : rawAmount;
}

export function RgbUtxoManagement() {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const { toast } = useToast();
  const translateError = useTranslateCaughtError();
  const assetInventory = useWalletStore((s) => s.assetInventory);
  const walletAssets = useWalletStore((s) => s.assets);
  const rgbNetwork = useWalletStore((s) =>
    s.accounts.RGB_L1.connected ? s.accounts.RGB_L1.network : s.accounts.RGB.network,
  ) as WalletAccountNetwork | undefined;

  const [unspents, setUnspents] = useState<RgbUnspent[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<FilterKey>("all");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [requestOutpoint, setRequestOutpoint] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [copiedOutpoint, setCopiedOutpoint] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const assetMap = useMemo(() => {
    const map = new Map<string, AssetDisplayMeta>();
    for (const a of walletAssets) {
      if (a.asset_id) {
        map.set(a.asset_id, { ticker: a.ticker, name: a.name, precision: a.precision });
      }
    }
    for (const a of assetInventory) {
      if (a.asset_id) {
        map.set(a.asset_id, { ticker: a.ticker, name: a.name, precision: a.precision });
      }
    }
    return map;
  }, [assetInventory, walletAssets]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await backgroundApi.listRgbUnspents();
      setUnspents(response.unspents ?? []);
    } catch (err) {
      setError(translateError(err, tRef.current("rgbUx.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [translateError]);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(id);
  }, [refresh]);

  const buckets = useMemo(() => bucketize(unspents ?? []), [unspents]);
  const totalCount =
    buckets.colorable.length +
    buckets.colored.length +
    buckets.reserved.length +
    buckets.normal.length;
  const normalSats = useMemo(() => sumBtc(buckets.normal), [buckets.normal]);
  const rgbSats = useMemo(
    () => sumBtc([...buckets.colored, ...buckets.colorable, ...buckets.reserved]),
    [buckets.colored, buckets.colorable, buckets.reserved],
  );

  const filtered: RgbUnspent[] = useMemo(() => {
    switch (activeFilter) {
      case "colorable":
        return buckets.colorable;
      case "colored":
        return buckets.colored;
      case "reserved":
        return buckets.reserved;
      case "normal":
        return buckets.normal;
      default:
        return [...buckets.colored, ...buckets.colorable, ...buckets.reserved, ...buckets.normal];
    }
  }, [activeFilter, buckets]);

  const handleCreated = async () => {
    toast({ title: t("rgbUx.createdTitle"), description: t("rgbUx.createdDescription") });
    await refresh();
  };

  const handleCopyOutpoint = useCallback(
    async (outpoint: string) => {
      try {
        await navigator.clipboard.writeText(outpoint);
        setCopiedOutpoint(outpoint);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedOutpoint(null), 1800);
      } catch {
        toast({ title: t("rgbUx.loadFailed"), variant: "destructive" });
      }
    },
    [toast, t],
  );

  const hasReadySlots = buckets.colorable.length > 0;
  const readinessDotClass =
    unspents === null
      ? "bg-white/30"
      : hasReadySlots
        ? "bg-primary"
        : buckets.reserved.length > 0
          ? "bg-warning"
          : "bg-white/40";

  const readinessHeadline =
    unspents === null
      ? t("rgbUx.loadingUtxos")
      : hasReadySlots
        ? buckets.colorable.length === 1
          ? t("rgbUx.slotsReadyOne")
          : t("rgbUx.slotsReadyMany", { count: buckets.colorable.length })
        : buckets.reserved.length > 0
          ? t("rgbUx.allSlotsReserved")
          : t("rgbUx.noSlotsReady");

  const rgbSublabel =
    buckets.colored.length > 0
      ? t(
          buckets.colored.length === 1 ? "rgbUx.holdingAssetsCountOne" : "rgbUx.holdingAssetsCount",
          {
            count: buckets.colored.length,
          },
        )
      : t(
          buckets.colorable.length === 1 ? "rgbUx.receiveSlotsCountOne" : "rgbUx.receiveSlotsCount",
          { count: buckets.colorable.length },
        );

  const needsBtcForFees = unspents !== null && buckets.normal.length === 0;

  return (
    <div className="space-y-3" data-testid="rgb-utxo-management">
      {/* Summary & primary action card */}
      <div className="rounded-2xl bg-white/5 p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className={cn("size-2 shrink-0 rounded-full", readinessDotClass)} aria-hidden />
            <p className="text-sm font-semibold text-white truncate">{readinessHeadline}</p>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            aria-label={t("rgbUx.refresh")}
            title={t("rgbUx.refresh")}
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-white/10 hover:text-white"
          >
            <Icon
              name="autorenew"
              className={cn("text-icon-sm", loading && "ks-refresh-spin animate-spin")}
            />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-white/[0.04] px-3 py-2.5">
            <p className="text-xxs text-white/50">{t("rgbUx.feeBalanceLabel")}</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-white">
              {normalSats.toLocaleString()}{" "}
              <span className="text-xxs font-normal text-white/60">sats</span>
            </p>
            <p className="mt-0.5 text-xxs text-white/45 truncate">
              {t(buckets.normal.length === 1 ? "rgbUx.coinCountOne" : "rgbUx.coinCount", {
                count: buckets.normal.length,
              })}
            </p>
          </div>

          <div className="rounded-xl bg-white/[0.04] px-3 py-2.5">
            <p className="text-xxs text-white/50">{t("rgbUx.rgbBalanceLabel")}</p>
            <p className="mt-0.5 text-sm font-bold tabular-nums text-white">
              {rgbSats.toLocaleString()}{" "}
              <span className="text-xxs font-normal text-white/60">sats</span>
            </p>
            <p className="mt-0.5 text-xxs text-white/45 truncate">{rgbSublabel}</p>
          </div>
        </div>

        <Button
          variant={hasReadySlots ? "surface" : "cta"}
          size="sm"
          className={cn("w-full", hasReadySlots && "border border-white/10")}
          onClick={() => setShowCreateModal(true)}
          data-testid="rgb-prepare-colorable"
        >
          <span className="flex items-center justify-center gap-2">
            <Icon name={hasReadySlots ? "add" : "layers"} className="text-icon-md" />
            {hasReadySlots ? t("rgbUx.prepareMoreSlots") : t("rgbUx.prepareColorable")}
          </span>
        </Button>

        <p className="text-center text-xxs leading-relaxed text-white/55">
          {needsBtcForFees
            ? t("rgbUx.needBtcForSlots")
            : hasReadySlots
              ? t("rgbUx.prepareReadyHint")
              : t("rgbUx.prepareHint")}
        </p>
      </div>

      {/* Filter bar (wrapping so nothing is clipped off-screen) */}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("rgbUx.utxoTitle")}>
        {(
          [
            ["all", t("rgbUx.filterAll"), totalCount],
            ["colored", t("rgbUx.filterColored"), buckets.colored.length],
            ["colorable", t("rgbUx.filterColorable"), buckets.colorable.length],
            ["reserved", t("rgbUx.filterReserved"), buckets.reserved.length],
            ["normal", t("rgbUx.filterNormal"), buckets.normal.length],
          ] as const
        ).map(([key, label, count]) => (
          <FilterChip
            key={key}
            label={label}
            count={count}
            active={activeFilter === key}
            onClick={() => setActiveFilter(key)}
          />
        ))}
      </div>

      {error ? (
        <div className="rounded-xl bg-danger/10 px-3 py-3">
          <p className="text-xs text-danger">{error}</p>
          <button
            type="button"
            onClick={() => void refresh()}
            className="mt-2 text-xs text-danger/80 underline hover:text-white"
          >
            {t("rgbUx.tryAgain")}
          </button>
        </div>
      ) : loading && !unspents ? (
        <div className="flex justify-center py-6">
          <Spinner size="md" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl bg-white/[0.03] px-4 py-6 text-center">
          <p className="text-xs text-white/55">{t("rgbUx.noUtxos")}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((u) => (
            <UtxoCard
              key={u.utxo.outpoint}
              unspent={u}
              assetMap={assetMap}
              network={rgbNetwork}
              copied={copiedOutpoint === u.utxo.outpoint}
              onCopy={() => void handleCopyOutpoint(u.utxo.outpoint)}
              onRequests={() => setRequestOutpoint(u.utxo.outpoint)}
            />
          ))}
        </div>
      )}

      {requestOutpoint !== null && (
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xxs text-white/60">
              {shortenOutpoint(requestOutpoint)}
            </span>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-white/80 hover:bg-white/10 hover:text-white"
              onClick={() => setRequestOutpoint(null)}
            >
              <Icon name="close" className="text-icon-sm" />
              {t("rgbUx.closeLinkedRequests")}
            </button>
          </div>
          <RgbReceiveRequests outpoint={requestOutpoint || undefined} />
        </section>
      )}

      <DisclosureCard
        title={t("rgbUx.howItWorksTitle")}
        open={guideOpen}
        onOpenChange={setGuideOpen}
        icon={<Icon name="help" className="text-icon-sm text-white/60" />}
      >
        <dl className="space-y-2 text-xs">
          <div>
            <dt className="font-semibold text-primary">{t("rgbUx.receiveSlotTitle")}</dt>
            <dd className="text-white/65">{t("rgbUx.howItWorksColorable")}</dd>
          </div>
          <div>
            <dt className="font-semibold text-network-arkade">{t("rgbUx.holdsRgbTitle")}</dt>
            <dd className="text-white/65">{t("rgbUx.howItWorksColored")}</dd>
          </div>
          <div>
            <dt className="font-semibold text-warning">{t("rgbUx.reservedSlotTitle")}</dt>
            <dd className="text-white/65">{t("rgbUx.howItWorksReserved")}</dd>
          </div>
          <div>
            <dt className="font-semibold text-white/85">{t("rgbUx.feeCoinTitle")}</dt>
            <dd className="text-white/65">{t("rgbUx.howItWorksNormal")}</dd>
          </div>
        </dl>
      </DisclosureCard>

      <CreateRgbUtxosModal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onCreated={handleCreated}
        purpose="manage"
      />
    </div>
  );
}

function FilterChip({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition-all whitespace-nowrap",
        active
          ? "bg-white/14 text-white border-white/25"
          : count === 0
            ? "bg-white/[0.03] text-white/40 border-white/[0.06] hover:border-white/15 hover:text-white/70"
            : "bg-white/5 text-white/75 border-white/10 hover:border-white/20 hover:text-white",
      )}
    >
      {label}
      <span
        className={cn(
          "px-1.5 py-0.2 rounded-full text-xxs tabular-nums",
          active ? "bg-white/20 text-white" : "bg-white/8 text-white/60",
        )}
      >
        {count}
      </span>
    </button>
  );
}

function UtxoCard({
  unspent,
  assetMap,
  network,
  copied,
  onCopy,
  onRequests,
}: {
  unspent: RgbUnspent;
  assetMap: Map<string, AssetDisplayMeta>;
  network?: WalletAccountNetwork;
  copied: boolean;
  onCopy: () => void;
  onRequests: () => void;
}) {
  const { t } = useTranslation();
  const reserved = isReserved(unspent);
  const [txid] = unspent.utxo.outpoint.split(":");
  const txUrl = explorerTxUrl("RGB-L1", network, txid);

  const kind = !unspent.utxo.colorable
    ? ("normal" as const)
    : unspent.rgb_allocations.length > 0
      ? ("colored" as const)
      : reserved
        ? ("reserved" as const)
        : ("colorable" as const);

  const meta = {
    normal: {
      title: t("rgbUx.feeCoinTitle"),
      subtitle: t("rgbUx.usableForFees"),
      badge: t("rgbUx.normal"),
      tone: "muted" as const,
      iconBg: "bg-white/10 text-white/75",
      iconName: "currency_bitcoin" as const,
    },
    colored: {
      title: t("rgbUx.holdsRgbTitle"),
      subtitle: t("rgbUx.holdsRgbNote"),
      badge: t("rgbUx.colored"),
      tone: "info" as const,
      iconBg: "bg-network-arkade/15 text-network-arkade",
      iconName: "token" as const,
    },
    reserved: {
      title: t("rgbUx.reservedSlotTitle"),
      subtitle: t("rgbUx.reservedForInvoice"),
      badge: t("rgbUx.reserved"),
      tone: "warning" as const,
      iconBg: "bg-warning/15 text-warning",
      iconName: "schedule" as const,
    },
    colorable: {
      title: t("rgbUx.receiveSlotTitle"),
      subtitle: t("rgbUx.readyToReceive"),
      badge: t("rgbUx.colorableFree"),
      tone: "primary" as const,
      iconBg: "bg-primary/15 text-primary",
      iconName: "call_received" as const,
    },
  }[kind];

  return (
    <div className="rounded-2xl bg-white/5 p-3 space-y-2.5" data-testid="rgb-utxo-card">
      {/* Main human-readable row */}
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full mt-0.5",
            meta.iconBg,
          )}
        >
          {kind === "colored" ? (
            <RgbNetworkIcon className="size-4" alt="" />
          ) : (
            <Icon name={meta.iconName} className="text-icon-sm" />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-white truncate">{meta.title}</p>
            <p className="text-sm font-bold text-white tabular-nums shrink-0">
              {unspent.utxo.btc_amount.toLocaleString()}{" "}
              <span className="text-xxs font-normal text-white/60">sats</span>
            </p>
          </div>

          <div className="mt-0.5 flex items-center justify-between gap-2">
            <p className="text-xs text-white/60 truncate">{meta.subtitle}</p>
            <span className="shrink-0 whitespace-nowrap">
              <ToneBadge tone={meta.tone}>{meta.badge}</ToneBadge>
            </span>
          </div>
        </div>
      </div>

      {/* RGB asset allocations */}
      {unspent.rgb_allocations.length > 0 && (
        <div className="rounded-xl bg-white/[0.04] px-2.5 py-2 space-y-1.5">
          <p className="text-xxs font-bold uppercase tracking-wider text-white/45">
            {t("rgbUx.rgbAllocations")}
          </p>
          {unspent.rgb_allocations.map((allocation, i) => {
            const { assetId, rawAmount, settled } = getAllocationLabel(allocation);
            const asset = assetId ? assetMap.get(assetId) : undefined;
            const displayAmount = formatAllocationAmount(rawAmount, asset);
            return (
              <div key={i} className="flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-white/85">
                    {asset?.name || asset?.ticker || shortenAssetId(assetId)}
                  </span>
                  {asset && (
                    <span className="block truncate font-mono text-xxs text-white/40">
                      {shortenAssetId(assetId)}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {!settled && (
                    <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-xxs font-semibold text-warning">
                      {t("rgbUx.pendingAllocation")}
                    </span>
                  )}
                  <span className="font-bold text-white tabular-nums">{displayAmount}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Action for reserved UTXO */}
      {reserved && (
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs font-medium text-warning hover:underline"
          onClick={onRequests}
        >
          <Icon name="receipt_long" className="text-icon-sm" />
          {t("rgbUx.viewReservingRequests")}
        </button>
      )}

      {/* Technical outpoint footer */}
      <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
        <span className="font-mono text-xxs text-white/45 truncate">
          {shortenOutpoint(unspent.utxo.outpoint)}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onCopy}
            aria-label={copied ? t("rgbUx.copiedOutpoint") : t("rgbUx.copyOutpoint")}
            title={copied ? t("rgbUx.copiedOutpoint") : t("rgbUx.copyOutpoint")}
            className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xxs text-white/50 transition-colors hover:bg-white/10 hover:text-white"
          >
            <CopyIcon copied={copied} />
          </button>
          {txUrl && (
            <a
              href={txUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("rgbUx.openInExplorerShort")}
              title={t("rgbUx.openInExplorer")}
              className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xxs text-white/50 transition-colors hover:bg-white/10 hover:text-white"
            >
              <span>{t("rgbUx.openInExplorerShort")}</span>
              <Icon name="open_in_new" size="xs" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
