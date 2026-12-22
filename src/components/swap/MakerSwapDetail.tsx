/**
 * Full-screen details of one maker-rs v2 swap, opened from Activity.
 *
 * Deliberately not the swap screen: that screen is scoped to the swap network
 * chosen in Settings and lists only that network's routes, so a Signet swap
 * opened there while the setting says Mainnet landed on an empty swap form
 * ("No compatible providers on this network"). This screen reads the swap
 * record alone and shows it on the network it was created on.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageHeader, ToneBadge, useToast } from "kaleido-ui";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  MakerV2ReversePaymentProtocol,
  MakerV2SwapSummary,
} from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";

import { MakerSwapProgress } from "./MakerSwapProgress";
import { MakerRefundBanner, MakerRefundReview } from "./MakerRefund";
import { makerErrorText } from "./maker-routes";
import { makerSwapLegNetworks, makerSwapNetwork } from "./maker-swap-networks";

const detailLog = log.scope("MakerSwapDetail");

/** The swap record is local storage, kept current by the watcher; cheap to poll. */
const RECORD_POLL_MS = 5_000;

export function MakerSwapDetail({
  swapId,
  onBack,
  initialReview = false,
}: {
  swapId: string;
  onBack: () => void;
  /** Open straight on the refund review (Activity's or the banner's Refund). */
  initialReview?: boolean;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [swap, setSwap] = useState<MakerV2SwapSummary | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(initialReview);

  const refresh = useCallback(async () => {
    try {
      const { swaps } = await backgroundApi.listMakerV2Swaps();
      const found = swaps.find((candidate) => candidate.id === swapId) ?? null;
      setSwap(found);
      setMissing(found === null);
    } catch (err) {
      // Keep what is on screen; the background may be restarting.
      detailLog.warn("could not read the swap", err);
    }
  }, [swapId]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), RECORD_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const pay = useCallback(
    async (protocol: MakerV2ReversePaymentProtocol) => {
      setBusy(true);
      try {
        await backgroundApi.payMakerV2Reverse(swapId, protocol);
      } catch (err) {
        toast({
          title: "Could not pay the invoice",
          description: makerErrorText((err as Error)?.message ?? String(err)),
          variant: "destructive",
        });
      } finally {
        setBusy(false);
        void refresh();
      }
    },
    [refresh, swapId, toast],
  );

  const network = swap ? makerSwapNetwork(swap) : null;
  const legs = swap ? makerSwapLegNetworks(swap) : null;

  if (reviewing && network) {
    return (
      <MakerRefundReview
        swapId={swapId}
        network={network}
        chain={swap?.chain === "liquid" ? "liquid" : "bitcoin"}
        onBack={() => setReviewing(false)}
        onDone={() => {
          setReviewing(false);
          void refresh();
        }}
      />
    );
  }

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-background font-display text-foreground"
      data-testid="maker-swap-detail"
      data-network={network ?? undefined}
    >
      <PageHeader
        title={t("makerSwap.detailTitle")}
        onBack={onBack}
        right={
          network ? (
            <ToneBadge tone={network === "mainnet" ? "success" : "warning"}>
              <span data-testid="maker-swap-detail-network">
                {network === "mainnet"
                  ? t("makerSwap.networkMainnet")
                  : t("makerSwap.networkSignet")}
              </span>
            </ToneBadge>
          ) : undefined
        }
      />
      <div className="flex-1 overflow-y-auto px-5 pb-10 pt-4">
        {missing ? (
          <p className="pt-6 text-center text-sm text-muted-foreground" role="status">
            {t("makerSwap.detailMissing")}
          </p>
        ) : (
          <>
            {swap && network && (
              <MakerRefundBanner
                swap={swap}
                network={network}
                onRefund={() => setReviewing(true)}
              />
            )}
            <MakerSwapProgress
              swapId={swapId}
              swap={swap}
              fromNetwork={legs?.from ?? null}
              toNetwork={legs?.to ?? null}
              payer={swap?.paymentProtocol ?? null}
              busy={busy}
              onPay={(protocol) => void pay(protocol)}
              onRefund={() => setReviewing(true)}
              hideRefundButton
              onDone={onBack}
            />
          </>
        )}
      </div>
    </div>
  );
}
