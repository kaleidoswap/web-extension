import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, ToneBadge, useToast } from "kaleido-ui";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  RgbInstantOfferRow,
  RgbInstantPurchaseRow,
} from "@/lib/runtime/background-api-protocol";
import { confirmAction } from "@/lib/confirm-action";
import { useWalletStore } from "@/store/wallet-store";
import { formatSmallUnits } from "@/lib/assets/amounts";
import { Spinner } from "@/components/shared/spinner";

interface AssetMeta {
  ticker: string;
  precision: number;
}

const STAGE_TONE: Record<RgbInstantOfferRow["stage"], "muted" | "success" | "warning" | "info"> = {
  moving: "info",
  ready: "success",
  cancelling: "warning",
  sold: "muted",
  cancelled: "muted",
};

function originLabel(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** The RGB-L1 wallet's instant offers, whichever site listed them, and its purchases. */
export function RgbInstantOffers() {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const walletAssets = useWalletStore((s) => s.assets);
  const [offers, setOffers] = useState<RgbInstantOfferRow[] | null>(null);
  const [purchases, setPurchases] = useState<RgbInstantPurchaseRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const assets = useMemo(() => {
    const map = new Map<string, AssetMeta>();
    for (const a of walletAssets ?? []) {
      if (a.asset_id) map.set(a.asset_id, { ticker: a.ticker, precision: a.precision });
    }
    return map;
  }, [walletAssets]);

  const load = useCallback(async () => {
    try {
      const res = await backgroundApi.listRgbInstantOffers();
      setOffers(res.offers);
      setPurchases(res.purchases);
      setError(null);
    } catch (e) {
      setOffers([]);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const amount = (assetId: string, units: string) => {
    const meta = assets.get(assetId);
    const value = meta ? formatSmallUnits(units, meta.precision) : units;
    return `${value} ${meta?.ticker ?? t("instantOffers.baseUnits")}`;
  };
  const date = (seconds: number) =>
    new Date(seconds * 1000).toLocaleString(i18n.language, {
      dateStyle: "medium",
      timeStyle: "short",
    });

  const cancel = async (offer: RgbInstantOfferRow) => {
    const ok = await confirmAction(t("instantOffers.cancelWarning"), {
      title: t("instantOffers.cancelTitle"),
      confirmLabel: t("instantOffers.cancelConfirm"),
      keepLabel: t("instantOffers.keep"),
    });
    if (!ok) return;
    setBusy(`${offer.origin}|${offer.offerId}`);
    try {
      await backgroundApi.cancelRgbInstantOffer(offer.origin, offer.offerId);
      toast({ title: t("instantOffers.cancelSent") });
      await load();
    } catch (e) {
      toast({
        title: t("instantOffers.cancelFailed"),
        description: e instanceof Error ? e.message : String(e),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  if (offers === null) {
    return (
      <div className="flex justify-center py-6">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="rgb-instant-offers">
      {error && (
        <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("instantOffers.listedTitle")}
        </h3>
        {offers.length === 0 ? (
          <p className="rounded-xl bg-card/70 px-3 py-2 text-xs text-muted-foreground">
            {t("instantOffers.empty")}
          </p>
        ) : (
          <ul className="space-y-2">
            {offers.map((o) => {
              const key = `${o.origin}|${o.offerId}`;
              const cancellable = o.stage === "ready" || o.stage === "moving";
              return (
                <li
                  key={key}
                  data-testid="rgb-instant-offer"
                  className="space-y-1.5 rounded-xl bg-card/70 px-3 py-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{amount(o.assetId, o.amount)}</span>
                    <ToneBadge tone={STAGE_TONE[o.stage]}>
                      {t(`instantOffers.stage.${o.stage}`)}
                    </ToneBadge>
                  </div>
                  <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
                    <dt>{t("instantOffers.price")}</dt>
                    <dd className="text-right">
                      {t("instantOffers.sats", { amount: Number(o.priceSats).toLocaleString() })}
                    </dd>
                    <dt>{t("instantOffers.site")}</dt>
                    <dd className="truncate text-right">{originLabel(o.origin)}</dd>
                    <dt>{t("instantOffers.created")}</dt>
                    <dd className="text-right">{date(o.createdAt)}</dd>
                  </dl>
                  {cancellable && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full"
                      disabled={busy !== null}
                      onClick={() => void cancel(o)}
                    >
                      {busy === key ? t("instantOffers.cancelling") : t("instantOffers.cancel")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {purchases.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t("instantOffers.boughtTitle")}
          </h3>
          <ul className="space-y-2">
            {purchases.map((p) => (
              <li
                key={p.txid}
                data-testid="rgb-instant-purchase"
                className="flex items-center justify-between gap-2 rounded-xl bg-card/70 px-3 py-2.5 text-xs"
              >
                <span className="font-medium">{amount(p.assetId, p.amount)}</span>
                <span className="flex items-center gap-2 text-muted-foreground">
                  {p.waitingSafeHeight && (
                    <span title={t("instantOffers.waitingSafeHeightHint")}>
                      <ToneBadge tone="info">{t("instantOffers.waitingSafeHeight")}</ToneBadge>
                    </span>
                  )}
                  <span>
                    {t("instantOffers.sats", { amount: Number(p.priceSats).toLocaleString() })} ·{" "}
                    {originLabel(p.origin)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
