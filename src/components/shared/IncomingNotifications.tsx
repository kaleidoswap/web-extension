import { AssetIcon, cn, Icon } from "kaleido-ui";

import { useBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { useIncomingNotifications } from "@/hooks/use-incoming-notifications";
import { mapAssetViewToWalletAsset } from "@/lib/assets/utils";
import type { IncomingEvent } from "@/lib/notifications/incoming-detector";
import { useWalletStore } from "@/store/wallet-store";

function shortId(id: string | undefined): string {
  if (!id) return "";
  const bare = id.replace(/^rgb:/, "");
  return bare.length > 12 ? `${bare.slice(0, 6)}…${bare.slice(-4)}` : bare;
}

function formatTokenAmount(amount: number, precision: number): string {
  const value = amount / Math.pow(10, precision);
  return value.toLocaleString(undefined, { maximumFractionDigits: Math.min(precision, 8) });
}

/**
 * Small pills at the top of the popup announcing funds that just arrived.
 * They never block the screen, fade on their own and open the asset on tap.
 */
export function IncomingNotifications() {
  const currentView = useWalletStore((state) => state.currentView);
  // The receive screen already shows its own arrival state.
  const { events, dismiss } = useIncomingNotifications({ suppress: currentView === "deposit" });
  const { format } = useBitcoinFormat({ fiat: false });
  const balanceVisible = useWalletStore((state) => state.balanceVisible);
  const setSelectedAsset = useWalletStore((state) => state.setSelectedAsset);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);

  if (events.length === 0) return null;

  const open = (event: IncomingEvent) => {
    dismiss(event.id);
    if (event.snapshot.isBtc) {
      setSelectedAsset(null);
    } else {
      const view = useWalletStore
        .getState()
        .assetInventory.find((asset) => asset.key === event.snapshot.assetKey);
      if (!view) return;
      setSelectedAsset(mapAssetViewToWalletAsset(view));
    }
    setCurrentView("asset-detail");
  };

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-2 z-[100] flex flex-col items-center gap-1.5 px-4"
      data-testid="incoming-notifications"
    >
      {events.map((event) => {
        const { snapshot } = event;
        // An unrecognised token is never named by its ticker or shown with that
        // ticker's artwork: anyone can issue an asset called "USDT".
        const unit = snapshot.recognized ? snapshot.ticker : shortId(snapshot.assetId);
        const amount = !balanceVisible
          ? unit
          : snapshot.isBtc
            ? `+${format(event.amount)}`
            : `+${formatTokenAmount(event.amount, snapshot.precision)} ${unit}`;
        const settled = event.kind === "received";
        return (
          <button
            key={event.id}
            type="button"
            onClick={() => open(event)}
            className="pointer-events-auto flex max-w-full items-center gap-2.5 rounded-full border border-white/10 bg-surface-base/90 py-1.5 pl-1.5 pr-3.5 text-left shadow-lg backdrop-blur-md animate-in fade-in slide-in-from-top-2 duration-300 motion-reduce:animate-none"
          >
            <span className="relative shrink-0">
              {snapshot.recognized ? (
                <AssetIcon ticker={snapshot.ticker} size={28} />
              ) : (
                <span
                  aria-hidden
                  className="flex size-7 items-center justify-center rounded-full bg-white/10"
                >
                  <Icon name="token" className="text-icon-sm text-white/60" />
                </span>
              )}
              <span
                aria-hidden
                className={cn(
                  "absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full outline outline-2 outline-surface-base",
                  settled ? "bg-success" : "bg-warning",
                )}
              >
                <Icon
                  name={settled ? "check" : "call_received"}
                  className="text-icon-xs font-bold text-black"
                />
              </span>
            </span>
            <span className="min-w-0">
              <span className="block truncate text-xs font-bold tabular-nums text-white">
                {amount}
              </span>
              <span className="block truncate text-xxs font-medium text-white/50">
                {settled ? "Received" : "Incoming"} · {snapshot.location}
                {!snapshot.recognized && (
                  <>
                    {" · "}
                    <span className="text-warning">Unknown asset</span>
                  </>
                )}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
