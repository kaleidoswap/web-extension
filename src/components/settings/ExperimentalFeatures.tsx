import { useWalletStore } from "@/store/wallet-store";
import { MakerV2Settings } from "./MakerV2Settings";
import { cn, PageHeader, ScrollArea, Icon, RgbNetworkIcon, LightningNetworkIcon } from "kaleido-ui";

export function ExperimentalFeatures() {
  const { accounts, setCurrentView, goBack, experimentalRgbEnabled, setExperimentalRgbEnabled } =
    useWalletStore();

  const rlnAccount = accounts.RGB;
  const rlnStatus = rlnAccount.connected
    ? "Connected"
    : rlnAccount.configured
      ? "Offline"
      : "Not configured";

  const handleOpenRgbSettings = async () => {
    if (!experimentalRgbEnabled) {
      await setExperimentalRgbEnabled(true);
    }
    setCurrentView("settings-account-rgb");
  };

  return (
    <div className="h-screen bg-background text-white font-display flex flex-col overflow-hidden">
      <PageHeader title="Experimental Features" onBack={() => goBack("settings")} />

      <ScrollArea
        className="flex-1"
        viewportAs="main"
        viewportClassName="space-y-6 px-5 pb-28 pt-5"
      >
        <div className="rounded-2xl bg-warning/10 p-4">
          <div className="flex items-start gap-3">
            <Icon name="science" className="text-warning shrink-0" />
            <div>
              <p className="text-sm font-bold text-warning">Beta features</p>
              <p className="mt-1 text-xs text-warning/80 leading-relaxed">
                These features are still under active development. Behavior may change and they may
                only work on test networks.
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
            Available
          </h2>

          <button
            type="button"
            onClick={handleOpenRgbSettings}
            className={cn(
              "w-full rounded-3xl border border-white/[0.08] bg-white/[0.03] p-4 text-left shadow-inner transition-colors hover:bg-white/[0.05]",
            )}
          >
            <div className="flex items-start gap-3">
              <div className="flex -space-x-1">
                <span className="flex size-9 items-center justify-center rounded-full bg-network-bitcoin/15 shadow-inner">
                  <LightningNetworkIcon className="size-4" alt="Lightning" />
                </span>
                <span className="flex size-9 items-center justify-center rounded-full bg-primary/15 shadow-inner">
                  <RgbNetworkIcon className="size-4" />
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-bold text-white">RGB Lightning Node</p>
                  <Icon name="chevron_right" className="text-icon-lg text-white/40" />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  RGB assets and Lightning channels via your own RLN node.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1 text-xxs font-bold uppercase tracking-wider text-white/55">
                    {rlnStatus}
                  </span>
                  <span className="rounded-full bg-warning/10 px-2.5 py-1 text-xxs font-bold uppercase tracking-wider text-warning">
                    Test network
                  </span>
                </div>
              </div>
            </div>
          </button>
        </div>

        {/* The venue's connection only. Its swaps — Bitcoin ⇄ Lightning —
            live on the swap screen. */}
        <MakerV2Settings />
      </ScrollArea>
    </div>
  );
}
