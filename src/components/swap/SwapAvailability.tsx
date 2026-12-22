import { useEffect, useState } from "react";
import { Button, Icon } from "kaleido-ui";
import { useTranslation } from "react-i18next";

import {
  SWAP_ENVIRONMENT_LABELS,
  type SwapEnvironment,
  type SwapNetworkChoice,
} from "@/lib/swap/environments";

import type { SwapUnavailable } from "./swap-availability";

/** How long loading may take before the screen says so and offers a retry. */
const SLOW_LOAD_MS = 8_000;

function SkeletonRow() {
  return (
    <div className="h-30 space-y-3 p-3.5">
      <div className="h-3 w-16 rounded-full bg-white/[0.06]" />
      <div className="flex items-center justify-between">
        <div className="flex h-14 w-36 items-center gap-3 rounded-full bg-white/[0.04] px-3">
          <div className="size-9 rounded-full bg-white/[0.08]" />
          <div className="h-4 w-14 rounded-full bg-white/[0.08]" />
        </div>
        <div className="h-6 w-16 rounded-lg bg-white/[0.06]" />
      </div>
    </div>
  );
}

/** The swap card's outline while swaps load, so the page does not jump when they land. */
export function SwapLoading({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (slow) return;
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => clearTimeout(timer);
  }, [slow]);

  return (
    <div className="space-y-2" data-testid="swap-input-skeleton" aria-busy="true">
      <div aria-hidden className="space-y-3">
        <div className="relative animate-pulse rounded-2xl bg-card/70">
          <SkeletonRow />
          <div className="mx-6 h-px bg-white/[0.06]" />
          <div className="absolute left-1/2 top-1/2 flex size-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-card text-white/25">
            <Icon name="swap_horiz" size="sm" className="rotate-90" />
          </div>
          <SkeletonRow />
        </div>
        <div className="h-14 animate-pulse rounded-2xl bg-card/50 [animation-delay:300ms]" />
      </div>
      <div className="flex flex-col items-center gap-1 pt-3 text-center">
        <div role="status" className="space-y-1">
          <p className="text-sm text-white/60">{t("swapState.loading")}</p>
          {slow && <p className="text-xs text-white/50">{t("swapState.slow")}</p>}
        </div>
        {slow && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSlow(false);
              onRetry();
            }}
          >
            {t("swapState.tryAgain")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Nothing to swap: says why, and offers what can be done about it. */
export function SwapUnavailableState({
  unavailable,
  environment,
  switchTo,
  onSwitchNetwork,
  onRetry,
  onManageAccounts,
}: {
  unavailable: SwapUnavailable;
  environment: SwapEnvironment;
  /** Another network this wallet has accounts on, if any. */
  switchTo: SwapNetworkChoice | null;
  onSwitchNetwork: (environment: SwapNetworkChoice) => void;
  onRetry: () => void;
  onManageAccounts: () => void;
}) {
  const { t } = useTranslation();
  const network = SWAP_ENVIRONMENT_LABELS[environment];
  const { reason } = unavailable;
  const failed = reason === "unreachable" || reason === "load-failed";
  const description =
    reason === "unreachable"
      ? t("swapState.unreachable", { provider: unavailable.providers.join(" + ") })
      : reason === "load-failed"
        ? t("swapState.loadFailed")
        : reason === "no-accounts"
          ? t("swapState.noAccounts", { network })
          : t("swapState.noRoutes", { network });

  const retry = { label: t("swapState.tryAgain"), onClick: onRetry };
  const accounts = { label: t("swapState.manageAccounts"), onClick: onManageAccounts };
  const change = switchTo && {
    label: t("swapState.switchTo", { network: SWAP_ENVIRONMENT_LABELS[switchTo] }),
    onClick: () => onSwitchNetwork(switchTo),
  };
  const [primary, secondary] = failed
    ? [retry, change]
    : change
      ? [change, accounts]
      : [accounts, retry];

  return (
    <div
      className="flex flex-col items-center gap-5 rounded-2xl bg-card/70 px-6 py-10 text-center"
      data-testid="swap-unavailable"
      data-reason={reason}
    >
      <div
        className={`flex size-14 items-center justify-center rounded-full ${
          failed ? "bg-warning/10 text-warning" : "bg-white/[0.06] text-white/50"
        }`}
      >
        <Icon name={failed ? "warning" : "swap_horiz"} className="text-3xl" />
      </div>
      <div role={failed ? "alert" : "status"} className="space-y-1.5">
        <p className="text-base font-semibold text-white">
          {failed ? t("swapState.failedTitle") : t("swapState.emptyTitle", { network })}
        </p>
        <p className="text-sm leading-relaxed text-white/60">{description}</p>
      </div>
      <div className="flex w-full flex-col gap-1">
        <Button className="w-full" onClick={primary.onClick}>
          {primary.label}
        </Button>
        {secondary && (
          <Button variant="ghost" className="w-full" onClick={secondary.onClick}>
            {secondary.label}
          </Button>
        )}
      </div>
    </div>
  );
}
