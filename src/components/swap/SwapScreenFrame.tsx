import type { ReactNode } from "react";

import { BottomNav, Icon, PageHeader, ScrollArea } from "kaleido-ui";

import { bottomNavItems, type BottomNavView } from "@/components/shared/bottom-nav-items";

import type { SwapStep } from "./swap-model";

interface SwapScreenFrameProps {
  step: SwapStep;
  /** Compact marker of the network being traded on, shown in the header. */
  networkBadge?: ReactNode;
  isRefreshing?: boolean;
  onRefresh?: () => void;
  onBack: () => void;
  onNavigate: (view: BottomNavView) => void;
  children: ReactNode;
}

export function SwapScreenFrame({
  step,
  networkBadge,
  isRefreshing = false,
  onRefresh,
  onBack,
  onNavigate,
  children,
}: SwapScreenFrameProps) {
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background font-display text-white">
      <PageHeader
        title={step === "review" ? "Swap Review" : "Swap"}
        onBack={step === "review" ? onBack : undefined}
        right={
          step === "input" && (networkBadge || onRefresh) ? (
            <div className="flex items-center gap-1.5">
              {networkBadge}
              {onRefresh && (
                <button
                  type="button"
                  onClick={onRefresh}
                  aria-label="Refresh balances and trading pairs"
                  disabled={isRefreshing}
                  title="Refresh balances"
                  className="flex size-7 items-center justify-center rounded-full bg-white/[0.08] transition-all hover:bg-white/[0.12] disabled:opacity-40"
                >
                  <span
                    className={`text-white/60${isRefreshing ? " ks-refresh-spin animate-spin" : ""}`}
                  >
                    <Icon name="refresh" size="xs" />
                  </span>
                </button>
              )}
            </div>
          ) : undefined
        }
      />
      {step === "success" ? (
        <main className="min-h-0 flex-1 px-4 py-4">{children}</main>
      ) : (
        <>
          <ScrollArea className="flex-1" viewportAs="main" viewportClassName="px-4 py-4 pb-28">
            {children}
          </ScrollArea>
          <BottomNav
            activeView="swap"
            items={bottomNavItems}
            onChange={onNavigate}
            className="[&>div]:justify-between [&>div]:px-2"
          />
          <div className="pointer-events-none fixed bottom-0 left-0 right-1 z-20 h-20 bg-gradient-to-t from-background to-transparent" />
        </>
      )}
    </div>
  );
}
