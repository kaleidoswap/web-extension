import { Button } from "kaleido-ui";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BottomSheet } from "@/components/shared/BottomSheet";
import { getExtensionVersion } from "@/lib/diagnostics";
import { log } from "@/lib/log";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { hasMainnetAccount } from "@/lib/wallet/accounts";
import { releasesSince, type WhatsNewRelease } from "@/lib/whats-new";
import { useWalletStore } from "@/store/wallet-store";

const CHANGELOG_URL = "https://github.com/kaleidoswap/web-extension/blob/main/CHANGELOG.md";

export function WhatsNewSheet({
  open,
  releases,
  onClose,
}: {
  open: boolean;
  releases: readonly WhatsNewRelease[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <BottomSheet open={open} onClose={onClose} title={t("whatsNew.title")} testId="whats-new-sheet">
      {releases.map(({ version, items }) => (
        <section key={version} className="space-y-2">
          <h2 className="text-xs font-bold text-muted-foreground">
            {t("whatsNew.version", { version })}
          </h2>
          <ul className="list-disc space-y-2 pl-4 text-sm text-white/80">
            {items.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        </section>
      ))}
      <Button variant="cta" size="cta-lg" className="w-full" onClick={onClose}>
        {t("whatsNew.gotIt")}
      </Button>
      <button
        type="button"
        onClick={() => window.open(CHANGELOG_URL, "_blank", "noopener,noreferrer")}
        className="w-full text-center text-xs text-muted-foreground hover:text-white"
      >
        {t("whatsNew.fullChangelog")}
      </button>
    </BottomSheet>
  );
}

/** Shows the notes once after an update, behind the terms and risk notices. */
export function WhatsNewNotice() {
  const betaAckAt = useWalletStore((state) => state.betaAckAt);
  const mainnetRiskAckAt = useWalletStore((state) => state.mainnetRiskAckAt);
  const onMainnet = useWalletStore((state) => hasMainnetAccount(state.accounts));
  const [releases, setReleases] = useState<WhatsNewRelease[]>([]);

  useEffect(() => {
    let active = true;
    chromeStorage
      .get<Record<string, unknown>>(STORAGE_KEYS.WHATS_NEW_FROM)
      .then((stored) => {
        const from = stored[STORAGE_KEYS.WHATS_NEW_FROM];
        if (active && typeof from === "string") {
          setReleases(releasesSince(from, getExtensionVersion()));
        }
      })
      .catch((error) => log.warn("[WhatsNew] Could not read the update notice:", error));
    return () => {
      active = false;
    };
  }, []);

  const dismiss = useCallback(() => {
    setReleases([]);
    chromeStorage
      .remove(STORAGE_KEYS.WHATS_NEW_FROM)
      .catch((error) => log.warn("[WhatsNew] Could not clear the update notice:", error));
  }, []);

  const noticePending = betaAckAt === null || (onMainnet && mainnetRiskAckAt === null);
  return (
    <WhatsNewSheet
      open={releases.length > 0 && !noticePending}
      releases={releases}
      onClose={dismiss}
    />
  );
}
