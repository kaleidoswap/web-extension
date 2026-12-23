import { LegalLinks } from "@/components/LegalLinks";
import {
  ArkadeNetworkIcon,
  Icon,
  LightningNetworkIcon,
  PageHeader,
  RgbNetworkIcon,
  ScrollArea,
  SparkNetworkIcon,
  KaleidoswapMark,
} from "kaleido-ui";
import { useWalletStore } from "@/store/wallet-store";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { WhatsNewSheet } from "@/components/WhatsNew";
import { getExtensionVersion, getVersionLabel } from "@/lib/diagnostics";
import { latestRelease } from "@/lib/whats-new";

export function About() {
  const { t } = useTranslation();
  const goBack = useWalletStore((s) => s.goBack);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const release = latestRelease(getExtensionVersion());
  const openLink = (url: string) => {
    window.open(url, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="About" onBack={() => goBack("settings")} />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-6 pb-28">
        <main className="space-y-6">
          {/* App Logo & Info */}
          <div className="flex flex-col items-center py-8">
            <div className="size-20 flex items-center justify-center mb-4">
              <KaleidoswapMark className="size-full" />
            </div>
            <h1 className="text-2xl font-bold mb-1">KaleidoSwap</h1>
            <p className="text-muted-foreground text-sm mb-3">Multi-L2 Bitcoin wallet</p>
            <div className="px-3 py-1 rounded-full bg-card ">
              <p className="text-xs font-mono text-muted-foreground">Version {getVersionLabel()}</p>
            </div>
          </div>

          {/* Features */}
          <div className="space-y-3">
            <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
              Supported Protocols
            </h2>

            <div className="grid grid-cols-3 gap-3">
              <div className="p-4 rounded-xl bg-card text-center">
                <div className="mb-2 flex justify-center">
                  <img
                    src="/icons/bitcoin/bitcoin-logo.svg"
                    alt="Bitcoin"
                    className="size-6 object-contain"
                  />
                </div>
                <p className="text-xs font-medium text-white">Bitcoin</p>
              </div>
              <div className="p-4 rounded-xl bg-card text-center">
                <div className="mb-2 flex justify-center">
                  <LightningNetworkIcon className="size-6" alt="Lightning" />
                </div>
                <p className="text-xs font-medium text-white">Lightning</p>
              </div>
              <div className="p-4 rounded-xl bg-card text-center">
                <div className="mb-2 flex justify-center">
                  <RgbNetworkIcon className="size-6" alt="RGB" />
                </div>
                <p className="text-xs font-medium text-white">RGB</p>
              </div>
              <div className="p-4 rounded-xl bg-card text-center">
                <div className="mb-2 flex justify-center">
                  <SparkNetworkIcon className="size-6" alt="Spark" />
                </div>
                <p className="text-xs font-medium text-white">Spark</p>
              </div>
              <div className="p-4 rounded-xl bg-card text-center">
                <div className="mb-2 flex justify-center">
                  <ArkadeNetworkIcon className="size-6 rounded-sm" alt="Arkade" />
                </div>
                <p className="text-xs font-medium text-white">Arkade</p>
              </div>
              <div className="p-4 rounded-xl bg-card text-center">
                <div className="mb-2 flex justify-center">
                  <img src="/icons/nostr-icon.svg" alt="Nostr" className="size-6 object-contain" />
                </div>
                <p className="text-xs font-medium text-white">Nostr</p>
              </div>
            </div>
          </div>

          {/* Resources */}
          <div className="space-y-3">
            <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
              Resources
            </h2>

            <div className="space-y-2">
              {release && (
                <button
                  onClick={() => setWhatsNewOpen(true)}
                  className="w-full p-4 rounded-xl bg-card  hover:border-primary/20 transition-all flex items-center justify-between group"
                >
                  <div className="flex items-center gap-3">
                    <Icon name="info" className="text-primary" />
                    <div className="text-left">
                      <p className="text-sm font-medium text-white group-hover:text-primary transition-colors">
                        {t("whatsNew.title")}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t("whatsNew.version", { version: release.version })}
                      </p>
                    </div>
                  </div>
                  <Icon
                    name="chevron_right"
                    className="text-muted-foreground group-hover:text-primary"
                  />
                </button>
              )}

              <button
                onClick={() => openLink("https://github.com/kaleidoswap")}
                className="w-full p-4 rounded-xl bg-card  hover:border-primary/20 transition-all flex items-center justify-between group"
              >
                <div className="flex items-center gap-3">
                  <Icon name="code" className="text-primary" />
                  <div className="text-left">
                    <p className="text-sm font-medium text-white group-hover:text-primary transition-colors">
                      GitHub
                    </p>
                    <p className="text-xs text-muted-foreground">View source code</p>
                  </div>
                </div>
                <Icon
                  name="open_in_new"
                  className="text-muted-foreground group-hover:text-primary"
                />
              </button>

              <button
                onClick={() => openLink("https://docs.kaleidoswap.com")}
                className="w-full p-4 rounded-xl bg-card  hover:border-primary/20 transition-all flex items-center justify-between group"
              >
                <div className="flex items-center gap-3">
                  <Icon name="description" className="text-info" />
                  <div className="text-left">
                    <p className="text-sm font-medium text-white group-hover:text-primary transition-colors">
                      Documentation
                    </p>
                    <p className="text-xs text-muted-foreground">Learn how to use KaleidoSwap</p>
                  </div>
                </div>
                <Icon
                  name="open_in_new"
                  className="text-muted-foreground group-hover:text-primary"
                />
              </button>

              <button
                onClick={() =>
                  openLink(
                    "mailto:support@kaleidoswap.com?subject=%5BKaleidoSwap%5D%20Report%20issue",
                  )
                }
                className="w-full p-4 rounded-xl bg-card  hover:border-primary/20 transition-all flex items-center justify-between group"
              >
                <div className="flex items-center gap-3">
                  <Icon name="bug_report" className="text-warning" />
                  <div className="text-left">
                    <p className="text-sm font-medium text-white group-hover:text-primary transition-colors">
                      Report Issue
                    </p>
                    <p className="text-xs text-muted-foreground">Help us improve</p>
                  </div>
                </div>
                <Icon
                  name="open_in_new"
                  className="text-muted-foreground group-hover:text-primary"
                />
              </button>
            </div>
          </div>

          <LegalLinks />

          {/* Legal */}
          <div className="p-4 rounded-xl bg-card/50 ">
            <p className="text-xs text-muted-foreground text-center">
              Built with ❤️ for the Bitcoin and Nostr communities
            </p>
            <p className="text-xs text-muted-foreground text-center mt-2">
              Open Source under MIT License.
            </p>
            <p className="text-xs text-muted-foreground text-center mt-2">© 2026 KaleidoSwap</p>
          </div>
        </main>
      </ScrollArea>

      {release && (
        <WhatsNewSheet
          open={whatsNewOpen}
          releases={[release]}
          onClose={() => setWhatsNewOpen(false)}
        />
      )}
    </div>
  );
}
