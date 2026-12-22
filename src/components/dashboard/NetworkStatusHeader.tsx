import { useTranslation } from "react-i18next";
import { useId, useState, type ReactNode } from "react";
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Icon,
  InfoPanel,
  ScrollArea,
  type AccountStatusTabItem,
} from "kaleido-ui";

/** Why a chip carries a corner dot, in words, so the dot is never unexplained. */
export interface NetworkStatusAttention {
  tone: "warning" | "danger";
  message: string;
}

export type NetworkStatusHeaderItem<TId extends string> = AccountStatusTabItem<TId> & {
  attention?: NetworkStatusAttention;
};

/**
 * Dashboard header network-status indicators.
 *
 * Replaces kaleido-ui's AccountStatusTabs row (which always renders a separate
 * status dot and only scrolls on overflow) with compact indicators that carry
 * status by exception — see getHeaderStatusTone.
 *
 * Four indicators is the maximum (the RGB slot is RLN *or* on-chain, never
 * both), and 4x32 plus gaps is 140px against the 146px the header leaves at
 * the 320px minimum — so no overflow handling is needed.
 *
 * Hover and keyboard focus still scale a chip; transitions disable themselves
 * under prefers-reduced-motion. The read-only details modal mirrors the
 * kaleido-ui AccountStatusTabs modal (same testids and structure).
 */
export function NetworkStatusHeader<TId extends string>({
  accounts,
  onEdit,
  renderDashboard,
}: {
  accounts: NetworkStatusHeaderItem<TId>[];
  onEdit?: (id: TId) => void;
  /** Per-network read-only content (balances, assets, UTXOs) under the status grid. */
  renderDashboard?: (id: TId) => ReactNode;
}) {
  const { t } = useTranslation();
  const statusId = useId();
  const [selectedAccountId, setSelectedAccountId] = useState<TId | null>(null);
  const selectedAccount = selectedAccountId
    ? (accounts.find((account) => account.id === selectedAccountId) ?? null)
    : null;

  return (
    <>
      <div
        data-testid="dashboard-network-status"
        // Vertical overflow stays visible, with padding reserved for the 1.1x
        // hover / focus scale, so highlighted circular controls are never
        // cropped.
        className="flex min-w-0 items-center justify-end gap-1 overflow-y-visible py-1 pl-3"
      >
        {accounts.map((account) => (
          <div key={account.id} className="group relative shrink-0 dashboard-status-item">
            <button
              type="button"
              onClick={() => setSelectedAccountId(account.id)}
              aria-label={t("walletUx.openAccountDetails", { title: account.title })}
              aria-describedby={`${statusId}-${account.id}`}
              className="inline-flex size-8 items-center justify-center rounded-full bg-transparent p-0 transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 motion-reduce:transition-none"
            >
              <span className="shrink-0">{account.icon}</span>
            </button>

            {/* Keep the summary below the header and available on keyboard focus. */}
            <div
              id={`${statusId}-${account.id}`}
              role="tooltip"
              className="pointer-events-none invisible absolute top-full right-0 z-20 w-48 rounded-2xl bg-popover/95 p-3.5 opacity-0 shadow-2xl backdrop-blur-xl transition-all duration-150 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 motion-reduce:transition-none"
            >
              <div className="flex items-start gap-3">
                <span className="shrink-0">{account.icon}</span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <div className="text-xxs font-black uppercase tracking-[0.18em] text-white/55">
                      {account.label}
                    </div>
                    <span className={cn("size-2 rounded-full", account.dotTone)} />
                  </div>
                  <div className="mt-1 text-sm font-semibold text-white/90">{account.title}</div>
                  <div className="mt-1 text-xs font-medium text-white/45">{account.state}</div>
                </div>
              </div>
              {account.attention && (
                <p
                  data-testid={`dashboard-status-attention-${account.id}`}
                  className={cn(
                    "mt-3 flex items-start gap-1.5 text-xs font-medium leading-relaxed",
                    account.attention.tone === "danger" ? "text-destructive" : "text-warning",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "mt-1 size-1.5 shrink-0 rounded-full",
                      account.attention.tone === "danger" ? "bg-destructive" : "bg-warning",
                    )}
                  />
                  {account.attention.message}
                </p>
              )}
              <p className="mt-3 text-xs leading-relaxed text-white/60">{account.detail}</p>
              <p className="mt-2 text-xs leading-relaxed text-white/45">{account.description}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {account.capabilityBullets.map((capability) => (
                  <span
                    key={capability}
                    className="rounded-full bg-white/8 px-2 py-1 text-xxs font-medium text-white/60"
                  >
                    {capability}
                  </span>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>

      <Dialog
        open={selectedAccountId !== null}
        onOpenChange={(open) => !open && setSelectedAccountId(null)}
      >
        {selectedAccount && (
          // The extension's own ScrollArea, not the browser scrollbar; the
          // content never scrolls sideways.
          <DialogContent className="grid-cols-[minmax(0,1fr)] overflow-hidden bg-popover p-0 text-white">
            <ScrollArea className="min-w-0" viewportClassName="max-h-[90vh] overflow-x-hidden">
              <div
                className="min-w-0 p-6"
                data-testid={`account-status-details-${selectedAccount.id}`}
              >
                <DialogHeader className="text-left">
                  <div className="flex items-start gap-3">
                    <div
                      data-testid={`account-status-protocol-logo-${selectedAccount.id}`}
                      className={cn(
                        "flex size-16 shrink-0 items-center justify-center rounded-2xl",
                        selectedAccount.accentBg,
                      )}
                    >
                      {selectedAccount.detailIcon ?? selectedAccount.icon}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xxs font-black uppercase tracking-[0.18em] text-muted-foreground">
                          {selectedAccount.label}
                        </span>
                        <span className={cn("size-2 rounded-full", selectedAccount.dotTone)} />
                      </div>
                      <DialogTitle className="mt-1 text-xl font-bold text-white">
                        {selectedAccount.title}
                      </DialogTitle>
                      <DialogDescription className="mt-2 text-sm leading-relaxed text-white/60">
                        {selectedAccount.description}
                      </DialogDescription>
                    </div>
                  </div>
                </DialogHeader>

                <div className="mt-5 grid grid-cols-2 gap-3">
                  {onEdit ? (
                    <button
                      type="button"
                      onClick={() => onEdit(selectedAccount.id)}
                      className={cn(
                        "rounded-2xl px-4 py-3 text-left transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                        selectedAccount.networkBannerClassName,
                      )}
                    >
                      <div className="flex items-center justify-between gap-1 text-icon-xxs font-black uppercase tracking-[0.18em]">
                        <span>Network</span>
                        <Icon name="chevron_right" size="xs" aria-hidden="true" />
                      </div>
                      <div className="mt-1 break-words text-sm font-semibold">
                        {selectedAccount.networkLabel}
                      </div>
                    </button>
                  ) : (
                    <div
                      className={cn(
                        "rounded-2xl px-4 py-3",
                        selectedAccount.networkBannerClassName,
                      )}
                    >
                      <div className="text-icon-xxs font-black uppercase tracking-[0.18em]">
                        Network
                      </div>
                      <div className="mt-1 break-words text-sm font-semibold">
                        {selectedAccount.networkLabel}
                      </div>
                    </div>
                  )}
                  <div className="rounded-2xl bg-muted/40 px-4 py-3">
                    <div className="text-icon-xxs font-black uppercase tracking-[0.18em] text-white/45">
                      Status
                    </div>
                    <div className="mt-1 break-words text-sm font-semibold text-white/90">
                      {selectedAccount.state}
                    </div>
                  </div>
                </div>

                {selectedAccount.attention && (
                  <InfoPanel
                    tone={selectedAccount.attention.tone}
                    icon={selectedAccount.attention.tone === "danger" ? "error" : "warning"}
                    className="mt-5"
                  >
                    <span data-testid={`account-status-attention-${selectedAccount.id}`}>
                      {selectedAccount.attention.message}
                    </span>
                    {onEdit && (
                      <button
                        type="button"
                        onClick={() => onEdit(selectedAccount.id)}
                        className="mt-2 block rounded text-sm font-semibold underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                      >
                        {t("walletUx.attentionOpenSettings")}
                      </button>
                    )}
                  </InfoPanel>
                )}

                {renderDashboard?.(selectedAccount.id)}

                <p className="mt-5 text-sm leading-relaxed text-muted-foreground">
                  {selectedAccount.detail}
                </p>

                {selectedAccount.details && selectedAccount.details.length > 0 && (
                  <details
                    key={selectedAccount.id}
                    className="mt-5 rounded-2xl bg-muted/25 px-4 py-3"
                  >
                    <summary className="cursor-pointer rounded text-sm font-medium text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                      {t("walletUx.advancedDetails")}
                    </summary>
                    <dl className="mt-3 space-y-2">
                      {selectedAccount.details.map((item) => (
                        <div
                          key={item.label}
                          className="grid grid-cols-[max-content_minmax(0,1fr)] gap-3 text-xs"
                        >
                          <dt className="text-muted-foreground">{item.label}</dt>
                          <dd className="min-w-0 break-words text-right font-medium text-white/90">
                            {item.value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}

                <div className="mt-5">
                  <div className="text-icon-xxs font-black uppercase tracking-[0.18em] text-white/45">
                    Capabilities
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {selectedAccount.capabilityBullets.map((capability) => (
                      <span
                        key={capability}
                        className="inline-flex items-center gap-1.5 rounded-full bg-white/8 px-2.5 py-1 text-xxs font-medium text-white/70"
                      >
                        <span className="size-1.5 rounded-full bg-primary/70" />
                        {capability}
                      </span>
                    ))}
                  </div>
                </div>

                {onEdit && (
                  <Button
                    type="button"
                    data-testid={`account-status-edit-${selectedAccount.id}`}
                    onClick={() => onEdit(selectedAccount.id)}
                    className="mt-6 w-full bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    <Icon name="settings" size="sm" />
                    Edit Settings
                  </Button>
                )}
              </div>
            </ScrollArea>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
