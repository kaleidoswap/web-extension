import { useEffect, useState } from "react";
import { Spinner } from "@/components/shared/spinner";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Icon,
  InfoPanel,
  useToast,
} from "kaleido-ui";
import { useTranslation } from "react-i18next";
import { restoreOrAsk } from "@/lib/restore-or-ask";
import { log } from "@/lib/log";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { DEFAULT_RGB_L1_NETWORK, DEFAULT_VSS_SERVER_URL } from "@/lib/config";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";

/**
 * Shown only on the restore-from-seed path after the node-less RGB-L1 wallet
 * connects. This screen is the SOLE consent point for restore — there is no
 * silent auto-restore anywhere in the connect paths, so an empty wallet is
 * never overwritten from the cloud unless the user asks here (or via
 * Settings → RGB backup). Checks the VSS server for an encrypted RGB backup
 * belonging to this seed and, when one exists, presents its details and asks
 * the user whether to restore it — RGB state can't be rebuilt from the seed
 * alone, so this is how a restored wallet gets its assets back.
 * `onDone` finishes onboarding (→ dashboard); it's called automatically when
 * there's no backup or on error, so the check never blocks onboarding.
 */
export function RgbCloudRestoreStep({ onDone }: { onDone: () => void }) {
  const { toast } = useToast();
  const { t } = useTranslation();
  const translateError = useTranslateCaughtError();
  const [phase, setPhase] = useState<"checking" | "found" | "restoring">("checking");
  const [showSkipConfirm, setShowSkipConfirm] = useState(false);
  const [backupVersion, setBackupVersion] = useState<number | null>(null);
  const [serverHost, setServerHost] = useState<string>("");
  const [network, setNetwork] = useState<string>(DEFAULT_RGB_L1_NETWORK);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // The unlock that precedes this step kicks off the RGB-L1 connect + VSS
        // configuration asynchronously (it isn't awaited), so for a moment after
        // mount `vssBackupInfo()` throws — either RGB-L1 isn't registered yet
        // (the request falls back to the RGB_LN adapter, which lacks the
        // capability) or its VSS client isn't configured. Poll until it returns
        // a DEFINITIVE answer instead of treating that transient throw as "no
        // backup": doing so silently skipped the consent prompt, and the
        // empty-state path then restored the backup unattended.
        const deadline = Date.now() + 45_000;
        let info: Awaited<ReturnType<typeof backgroundApi.vssBackupInfo>> | null = null;
        while (!cancelled) {
          try {
            info = await backgroundApi.vssBackupInfo();
            break;
          } catch (err) {
            if (Date.now() >= deadline) {
              log.warn("[Onboarding] VSS backup check never became ready:", err);
              break;
            }
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
        if (cancelled) return;
        if (!info || !info.backupExists) {
          onDone();
          return;
        }

        const stored = await chromeStorage.get<Record<string, unknown>>([STORAGE_KEYS.PROTOCOLS]);
        const rgbL1 = (stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>>)
          ?.rgbL1;
        const serverUrl = (rgbL1?.vssServerUrl as string) || DEFAULT_VSS_SERVER_URL;
        if (cancelled) return;
        try {
          setServerHost(new URL(serverUrl).host);
        } catch {
          setServerHost(serverUrl);
        }
        setNetwork((rgbL1?.network as string) || DEFAULT_RGB_L1_NETWORK);
        setBackupVersion(info.serverVersion);
        setPhase("found");
      } catch (err) {
        log.warn("[Onboarding] VSS backup check failed:", err);
        if (!cancelled) onDone();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [onDone]);

  const handleRestore = async () => {
    setPhase("restoring");
    try {
      const restored = await restoreOrAsk(t, backgroundApi.vssRestoreBackup);
      if (!restored) return;
      const { rgbAssetCount } = restored.result;
      await backgroundApi.refreshBalances();
      toast(
        rgbAssetCount === 0
          ? {
              title: "Backup has no RGB assets",
              description: `The ${network} backup holds no RGB assets. If you expected some, check the wallet network.`,
              variant: "destructive",
            }
          : {
              title: "Wallet restored",
              description: `${rgbAssetCount} RGB asset${rgbAssetCount === 1 ? "" : "s"} restored from cloud backup.`,
            },
      );
    } catch (err) {
      toast({
        title: "Restore failed",
        description: translateError(
          err,
          "Could not restore from the backup server. You can retry later in Settings → RGB → Backup.",
        ),
        variant: "destructive",
      });
    } finally {
      onDone();
    }
  };

  if (phase === "checking" || phase === "restoring") {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-background px-8 text-center">
        <Spinner size="md" />
        <p className="text-sm text-muted-foreground">
          {phase === "checking"
            ? "Checking for a cloud backup…"
            : "Restoring your RGB wallet from cloud backup…"}
        </p>
      </div>
    );
  }

  // phase === "found"
  const detailRows = [
    { label: "Server", value: serverHost },
    { label: "Network", value: network },
    ...(backupVersion !== null ? [{ label: "Backup version", value: String(backupVersion) }] : []),
  ].filter((row) => row.value);

  return (
    <div className="flex h-screen flex-col bg-background">
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-primary/10">
          <Icon name="restore" className="text-primary text-icon-xl" />
        </span>
        <h2 className="text-lg font-bold text-white">Cloud backup found</h2>
        <p className="text-sm text-muted-foreground">
          {
            "We found an encrypted RGB backup for this wallet on the backup server. Restore it to recover your RGB assets — their state can't be rebuilt from your recovery phrase alone."
          }
        </p>
        <dl className="w-full rounded-2xl bg-card/70 px-4 py-3 text-left">
          {detailRows.map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-3 py-1">
              <dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                {row.label}
              </dt>
              <dd className="truncate font-mono text-xs text-foreground">{row.value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">
          {"If you skip, you can restore anytime from Settings → RGB backup."}
        </p>
      </div>
      <div className="flex flex-col gap-2.5 px-6 pb-6 pt-4">
        <Button
          variant="cta"
          size="cta-lg"
          onClick={handleRestore}
          className="shadow-glow-primary-soft"
        >
          <Icon name="restore" className="font-bold text-icon-xl" />
          Restore backup
        </Button>
        <Button variant="link" size="cta-lg" onClick={() => setShowSkipConfirm(true)}>
          Skip for now
        </Button>
      </div>

      <Dialog open={showSkipConfirm} onOpenChange={setShowSkipConfirm}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm">
          <DialogHeader className="text-center">
            <DialogTitle>Skip RGB backup restore?</DialogTitle>
            <DialogDescription>
              A cloud backup was found for this wallet on {network}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <InfoPanel tone="warning" icon="warning">
              Your RGB assets will not appear until you restore this backup. Avoid making RGB
              transfers before restoring, or you may overwrite the cloud backup.
            </InfoPanel>
            <div className="flex flex-col gap-2">
              <Button
                type="button"
                variant="cta"
                size="default"
                className="w-full"
                onClick={() => {
                  setShowSkipConfirm(false);
                  void handleRestore();
                }}
              >
                <Icon name="restore" className="text-icon-lg" />
                Restore backup
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="default"
                className="w-full"
                onClick={() => {
                  setShowSkipConfirm(false);
                  onDone();
                }}
              >
                Skip anyway
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default RgbCloudRestoreStep;
