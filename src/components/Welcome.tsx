import { Trans } from "react-i18next";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { KaleidoPrism } from "@/components/shared/KaleidoPrism";
import {
  HeadlineGradient,
  LightningNetworkIcon,
  PageShell,
  Icon,
  RgbNetworkIcon,
} from "kaleido-ui";
import { getVersionLabel } from "@/lib/diagnostics";

export function Welcome() {
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const setOnboardingStep = useWalletStore((state) => state.setOnboardingStep);
  const setNodeUrl = useWalletStore((state) => state.setNodeUrl);
  const setJwt = useWalletStore((state) => state.setJwt);
  const handleWalletStateChanged = useWalletStore((state) => state.handleWalletStateChanged);

  const prepareFreshWallet = async () => {
    try {
      const result = await backgroundApi.clearRlnConfig().catch(() => null);
      setNodeUrl("");
      setJwt("");
      if (result?.state) {
        handleWalletStateChanged(result.state);
      }
    } catch (error) {
      log.warn("Failed to clear inherited RLN config before onboarding:", error);
    }
  };

  const handleGetStarted = async () => {
    await prepareFreshWallet();
    setCurrentView("onboarding");
    setOnboardingStep("password");
  };

  return (
    <PageShell>
      <div className="mx-auto max-w-md flex flex-col items-center gap-8">
        {/* Logo */}
        <div className="flex flex-col items-center animate-in fade-in zoom-in duration-700">
          <div className="relative mb-6">
            <div className="relative size-24 rounded-3xl bg-card shadow-sm flex items-center justify-center overflow-hidden">
              <KaleidoPrism className="size-14" />
            </div>
          </div>
          <HeadlineGradient className="text-4xl mb-2">Welcome to KaleidoSwap</HeadlineGradient>
          <p className="text-muted-foreground text-center text-sm max-w-xs leading-relaxed">
            Multi-L2 self custodial wallet
          </p>
        </div>

        {/* Network Cards */}
        <div className="w-full space-y-2.5 animate-in fade-in slide-in-from-bottom-8 duration-700 delay-200 fill-mode-both">
          {/* Bitcoin + Lightning row */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex items-center gap-3 p-4 rounded-2xl bg-card/70 shadow-inner hover:bg-accent transition-colors">
              <div className="size-10 rounded-xl bg-network-bitcoin/10 flex items-center justify-center flex-shrink-0">
                <img
                  src="/icons/bitcoin/bitcoin-logo.svg"
                  alt="Bitcoin"
                  className="size-5 object-contain"
                />
              </div>
              <div>
                <p className="font-bold text-sm text-white leading-tight">Bitcoin</p>
                <p className="text-xxs text-muted-foreground font-medium">On-chain</p>
              </div>
            </div>

            <div className="flex items-center gap-3 p-4 rounded-2xl bg-card/70 shadow-inner hover:bg-accent transition-colors">
              <div className="size-10 rounded-xl bg-network-lightning/10 flex items-center justify-center flex-shrink-0">
                <LightningNetworkIcon className="size-icon-nav" alt="" />
              </div>
              <div>
                <p className="font-bold text-sm text-white leading-tight">Lightning</p>
                <p className="text-xxs text-muted-foreground font-medium">Instant</p>
              </div>
            </div>
          </div>

          {/* RGB */}
          <div className="flex items-center gap-4 p-4 rounded-2xl bg-card/70 shadow-inner hover:bg-accent transition-colors">
            <div className="size-10 rounded-xl bg-primary/10 flex items-center justify-center flex-shrink-0">
              <RgbNetworkIcon className="size-5" />
            </div>
            <div>
              <p className="font-bold text-body text-white leading-tight">RGB Protocol</p>
              <p className="text-xs text-muted-foreground font-medium">
                Smart assets on Bitcoin &amp; Lightning
              </p>
            </div>
          </div>

          {/* Spark + Arkade row */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex items-center gap-3 p-4 rounded-2xl bg-card/70 shadow-inner hover:bg-accent transition-colors">
              <div className="size-10 rounded-xl bg-info/10 flex items-center justify-center flex-shrink-0">
                <img
                  src="/icons/spark/Asterisk/Spark Asterisk White.svg"
                  alt="Spark"
                  className="size-5 object-contain"
                />
              </div>
              <div>
                <p className="font-bold text-sm text-white leading-tight">Spark</p>
                <p className="text-xxs text-muted-foreground font-medium">Off-chain</p>
              </div>
            </div>

            <div className="flex items-center gap-3 p-4 rounded-2xl bg-card/70 shadow-inner hover:bg-accent transition-colors">
              <div className="size-10 rounded-xl bg-network-arkade/10 flex items-center justify-center flex-shrink-0">
                <img
                  src="/icons/arkade/arkade-icon.svg"
                  alt="Arkade"
                  className="size-5 object-contain rounded-sm"
                />
              </div>
              <div>
                <p className="font-bold text-sm text-white leading-tight">Arkade</p>
                <p className="text-xxs text-muted-foreground font-medium">VTXOs</p>
              </div>
            </div>
          </div>
        </div>

        {/* CTA */}
        <div className="w-full space-y-3 animate-in fade-in slide-in-from-bottom-12 duration-700 delay-500 fill-mode-both">
          <button
            onClick={handleGetStarted}
            className="w-full py-4 rounded-2xl bg-primary text-primary-foreground font-bold text-lg hover:bg-primary/80 transition-all hover:shadow-glow-primary-soft flex items-center justify-center gap-2.5 active:scale-[0.98]"
          >
            <Icon name="rocket_launch" className="font-bold text-icon-xl" />
            Get Started
          </button>
        </div>

        {/* Version + Footer */}
        <div className="flex flex-col items-center gap-1">
          <p className="text-xs text-muted-foreground">Version {getVersionLabel()}</p>
          <p className="text-xs text-muted-foreground">
            <Trans
              i18nKey="common.madeWithLoveBy"
              components={{
                heart: <span className="text-danger/70" />,
                brandLink: (
                  <a
                    href="https://kaleidoswap.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary/60 hover:text-primary transition-colors underline underline-offset-2"
                  />
                ),
              }}
            />
          </p>
        </div>
      </div>
    </PageShell>
  );
}
