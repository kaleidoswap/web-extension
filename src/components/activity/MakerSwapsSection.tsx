/** Home-screen banner for maker-rs v2 swaps with a refund to take. */

import { useTranslation } from "react-i18next";
import { Icon } from "kaleido-ui";
import type { MakerV2SwapSummary } from "@/lib/runtime/background-api-protocol";
import { makerSwapsToRefund } from "@/components/swap/maker-refund-model";

/**
 * Home-screen banner for maker swaps with a refund to take. Opens the swap's
 * refund review (one swap) or Activity's swap list (several).
 */
export function MakerRefundAttentionBanner({
  swaps,
  onOpen,
}: {
  swaps: MakerV2SwapSummary[];
  onOpen: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const refundable = makerSwapsToRefund(swaps);
  if (refundable.length === 0) return null;
  return (
    <button
      type="button"
      onClick={() => onOpen(refundable.length === 1 ? refundable[0].id : null)}
      className="flex w-full items-center gap-3 rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-left"
      data-testid="maker-refund-attention-banner"
    >
      <Icon name="restore" className="text-warning" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-foreground">
          {t("makerSwap.bannerRefundable", { count: refundable.length })}
        </p>
        <p className="text-xxs text-muted-foreground">{t("makerSwap.bannerHint")}</p>
      </div>
      <Icon name="chevron_right" size="sm" className="text-muted-foreground" />
    </button>
  );
}
