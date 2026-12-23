import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Spinner } from "@/components/shared/spinner";
import { useTranslation } from "react-i18next";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Icon,
  Input,
  Label,
  Switch,
  cn,
  useToast,
  type IconName,
} from "kaleido-ui";
import { log } from "@/lib/log";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { VssBackupInfo } from "@/lib/runtime/background-api-protocol";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";
import { DEFAULT_VSS_SERVER_URL } from "@/lib/config";
import { ensureOriginsPermission } from "@/lib/runtime/host-permissions";
import { normalizeVssServerUrl } from "@/lib/runtime/vss-server";
import { restoreOrAsk } from "@/lib/restore-or-ask";
import { useRgbL1Outdated } from "@/hooks/use-rgb-l1-outdated";
import { confirmAction } from "@/lib/confirm-action";
import { formatAgo, useRgbBackupHistory } from "@/hooks/use-rgb-backup-history";
import { useRgbL1BackupHealth } from "@/hooks/use-rgb-l1-backup-health";
import { isFileBackupDue, type RgbBackupEntry } from "@/lib/wallet/rgb-backup-history";
import { RgbBackupHistory, RgbStateCounts } from "./RgbBackupHistory";
import { SettingsShell } from "./SettingsShell";

const PIVSS_URL = "https://github.com/kaleidoswap/pivss";

function DestinationIcon({ name, active = false }: { name: IconName; active?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-lg",
        active ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground",
      )}
    >
      <Icon name={name} size="sm" />
    </span>
  );
}

/**
 * RGB-L1 wallet-state backup. RGB is stateful — allocations/consignments can't
 * be rebuilt from the seed — so state is backed up automatically to VSS after
 * every settled transfer. This screen surfaces that status and adds manual
 * controls: back up / restore from cloud, disable, and a local encrypted file
 * export/import as an independent escape hatch.
 */
export function RgbLocalBackupControls({
  renderPanel,
  onRestored,
  allowOfflinePreferences = false,
}: {
  renderPanel: (status: ReactNode, actions: ReactNode) => ReactNode;
  onRestored?: () => void;
  allowOfflinePreferences?: boolean;
}) {
  const { toast } = useToast();
  const { t, i18n } = useTranslation();
  const translateError = useTranslateCaughtError();
  const { connected, configured, network: rgbNetwork } = useWalletStore((s) => s.accounts.RGB_L1);

  const history = useRgbBackupHistory(rgbNetwork);
  const health = useRgbL1BackupHealth();
  // Offline because the saved state is older than the chain: restoring is the way out.
  const paused = useRgbL1Outdated() && !connected;
  const canRestore = connected || paused;

  const [vssEnabled, setVssEnabled] = useState<boolean | null>(null);
  const [info, setInfo] = useState<VssBackupInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [busy, setBusy] = useState<
    null | "toggle" | "server" | "backup" | "restore" | "export" | "import"
  >(null);

  const [fileAction, setFileAction] = useState<"export" | "import" | null>(null);
  const [password, setPassword] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileTrigger = useRef<HTMLButtonElement | null>(null);
  const activeScope = useRef(true);

  // Custom VSS server. Empty input = our default.
  const [showServer, setShowServer] = useState(false);
  const [serverUrl, setServerUrl] = useState("");
  const [savedServer, setSavedServer] = useState("");
  const infoRequest = useRef(0);

  // The service worker broadcasts while an automatic (post-transfer) backup
  // uploads, so the UI can animate even though the user didn't press anything.
  const [autoBackingUp, setAutoBackingUp] = useState(false);
  useEffect(() => {
    activeScope.current = true;
    const listener = (msg: unknown) => {
      if (
        msg &&
        typeof msg === "object" &&
        (msg as { type?: string }).type === "RGB_VSS_BACKUP_STATUS"
      ) {
        setAutoBackingUp(Boolean((msg as { inProgress?: boolean }).inProgress));
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      activeScope.current = false;
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, []);

  // True whenever a backup upload is happening — manual button or background auto.
  const backingUp = autoBackingUp || busy === "backup";

  // Persisted config (enabled flag + any custom server) — read from the blob.
  useEffect(() => {
    void chrome.storage.local
      .get(STORAGE_KEYS.PROTOCOLS)
      .then((stored) => {
        const cfg = stored[STORAGE_KEYS.PROTOCOLS]?.rgbL1;
        setVssEnabled(cfg?.vssEnabled !== false);
        if (typeof cfg?.vssServerUrl === "string") {
          setServerUrl(cfg.vssServerUrl);
          setSavedServer(cfg.vssServerUrl);
        }
      })
      .catch((error) => log.warn("[Backup] Could not read VSS preferences:", error));
  }, []);

  const usingCustomServer = Boolean(savedServer && savedServer !== DEFAULT_VSS_SERVER_URL);

  const invalidateInfo = useCallback(() => {
    infoRequest.current += 1;
  }, []);

  const refreshInfo = useCallback(async () => {
    const request = ++infoRequest.current;
    if (!connected || !vssEnabled) {
      setInfo(null);
      if (vssEnabled !== null) setLoadingInfo(false);
      return;
    }
    setLoadingInfo(true);
    try {
      const latest = await backgroundApi.vssBackupInfo();
      if (request === infoRequest.current) setInfo(latest);
    } catch (err) {
      log.warn("[Backup] vssBackupInfo failed:", err);
      if (request === infoRequest.current) setInfo(null);
    } finally {
      if (request === infoRequest.current) setLoadingInfo(false);
    }
  }, [connected, vssEnabled]);

  useEffect(() => {
    if (!autoBackingUp) void refreshInfo();
    return invalidateInfo;
  }, [refreshInfo, invalidateInfo, savedServer, autoBackingUp]);

  const saveServer = async (input: string) => {
    setBusy("server");
    try {
      const url = normalizeVssServerUrl(input);
      if (url && url !== DEFAULT_VSS_SERVER_URL) await ensureOriginsPermission([url]);
      const { serverUrl: saved } = await backgroundApi.setRgbL1VssServer(url || null);
      if ((saved || "") !== savedServer) {
        invalidateInfo();
        setInfo(null);
        setLoadingInfo(true);
      }
      setSavedServer(saved || "");
      setServerUrl(saved || "");
      toast({
        title: saved ? "VSS server updated" : "Reset to default server",
        description: "Existing backups stay on the previous server.",
      });
    } catch (err) {
      toast({
        title: "Couldn't update server",
        description: translateError(err, "Check the URL and that you granted permission."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const handleToggle = async (next: boolean) => {
    setBusy("toggle");
    try {
      await backgroundApi.setRgbL1VssEnabled(next);
      setVssEnabled(next);
      if (next) setLoadingInfo(true);
      toast({
        title: next ? "Cloud backup enabled" : "Cloud backup disabled",
        description: next
          ? "The wallet can now back up RGB changes to the selected server."
          : "Existing cloud backups stay on the server. Your local wallet still works.",
      });
    } catch (err) {
      toast({
        title: "Couldn't update backup",
        description: translateError(err, "Please try again."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const handleBackupNow = async (force = false) => {
    const shownVersion = info?.serverVersion ?? 0;
    if (
      force &&
      (!(await confirmAction(t("rgbUx.keepWalletWarn"), {
        title: t("rgbUx.keepWallet"),
        confirmLabel: t("rgbUx.keepWallet"),
      })) ||
        !activeScope.current)
    ) {
      return;
    }
    setBusy("backup");
    try {
      const { serverVersion } = force
        ? await backgroundApi.replaceRgbCloudBackup(shownVersion)
        : await backgroundApi.vssBackup();
      toast({
        title: "Backed up",
        description:
          serverVersion != null
            ? t("toasts.walletStateUploadedVersion", { version: serverVersion })
            : t("toasts.walletStateUploaded"),
      });
      await refreshInfo();
    } catch (err) {
      toast({
        title: "Backup failed",
        description: translateError(err, "Could not reach the backup server."),
        variant: "destructive",
      });
      await refreshInfo();
    } finally {
      setBusy(null);
    }
  };

  function refreshRestoredWallet() {
    if (activeScope.current) onRestored?.();
    void backgroundApi
      .refreshBalances()
      .catch((error) => log.warn("[Backup] Balance refresh failed:", error));
  }

  const handleRestoreFromCloud = async () => {
    const version =
      info?.serverVersion != null ? `version ${info.serverVersion}` : "latest version";
    if (
      !(await confirmAction(`${t("rgbUx.restoreWarn")}\n\n${rgbNetwork} · ${version}`, {
        title: t("rgbUx.restoreTitle"),
        confirmLabel: t("rgbUx.restoreConfirm"),
      })) ||
      !activeScope.current
    ) {
      return;
    }
    setBusy("restore");
    try {
      const restoredState = await restoreOrAsk(t, backgroundApi.vssRestoreBackup);
      if (!restoredState) return;
      const { serverVersion, rgbAssetCount } = restoredState.result;
      refreshRestoredWallet();
      const restored = `Version ${serverVersion ?? "?"} on ${rgbNetwork}`;
      if (rgbAssetCount === 0) {
        toast({
          title: "Backup has no RGB assets",
          description: `${restored} holds no RGB assets. If you expected some, the wallet may be on the wrong network.`,
          variant: "destructive",
        });
      } else {
        toast({
          title: t("rgbUx.restoredToast", { count: rgbAssetCount }),
          description: restored,
        });
      }
      await refreshInfo();
    } catch (err) {
      toast({
        title: "Restore failed",
        description: translateError(err, "Could not restore from the backup server."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const handleRestoreCopy = async (entry: RgbBackupEntry) => {
    const when = new Date(entry.at).toLocaleString(i18n.language);
    if (
      !(await confirmAction(`${t("rgbUx.restoreCopyWarn")}\n\n${when}`, {
        title: t("rgbUx.restoreTitle"),
        confirmLabel: t("rgbUx.restoreConfirm"),
      })) ||
      !activeScope.current
    ) {
      return;
    }
    setBusy("restore");
    try {
      const restored = await restoreOrAsk(t, (options) =>
        backgroundApi.restoreRgbCopy(entry.id, options),
      );
      if (!restored) return;
      const { rgbAssetCount } = restored.result;
      toast({ title: t("rgbUx.restoredToast", { count: rgbAssetCount }), description: when });
      refreshRestoredWallet();
      await refreshInfo();
    } catch (err) {
      toast({
        title: "Restore failed",
        description: translateError(err, "Please try again."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const handleContinue = async () => {
    const confirmed = await confirmAction(t("rgbUx.outdatedWarn"), {
      title: t("rgbUx.pausedContinue"),
      confirmLabel: t("rgbUx.pausedContinue"),
      keepLabel: t("common.cancel"),
    });
    if (!confirmed || !activeScope.current) return;
    setBusy("restore");
    try {
      await backgroundApi.continueWithOutdatedRgb();
      refreshRestoredWallet();
    } catch (err) {
      toast({
        title: "Restore failed",
        description: translateError(err, "Please try again."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const handleExport = async () => {
    if (!password) {
      toast({
        title: "Password required",
        description: "Set a password to encrypt the backup file.",
        variant: "destructive",
      });
      return;
    }
    setBusy("export");
    try {
      const bytes = await backgroundApi.rgbBackup(password);
      const blob = new Blob([bytes.slice()], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `kaleidoswap-rgb-backup-${Date.now()}.rgb`;
      anchor.click();
      // Revoking in the same task can cancel the download before it starts.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      closeFileDialog();
      toast({
        title: "Backup exported",
        description: "Keep this encrypted file and its password safe.",
      });
    } catch (err) {
      toast({
        title: "Export failed",
        description: translateError(err, "Could not create the backup file."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const handleImportFile = async (file: File) => {
    if (!password) {
      toast({
        title: "Password required",
        description: "Enter the password used to encrypt this backup file.",
        variant: "destructive",
      });
      // Otherwise choosing the same file again fires no change event.
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    setBusy("import");
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!activeScope.current) return;
      const restored = await restoreOrAsk(t, (options) =>
        backgroundApi.rgbRestoreBackup(bytes, password, options),
      );
      if (!restored) return;
      refreshRestoredWallet();
      closeFileDialog();
      toast({ title: "Restored", description: "Wallet state restored from the backup file." });
      await refreshInfo();
    } catch (err) {
      toast({
        title: "Import failed",
        description: translateError(err, "Wrong password or corrupted file."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  function openFileDialog(action: "export" | "import", trigger: HTMLButtonElement) {
    fileTrigger.current = trigger;
    setFileAction(action);
  }

  function closeFileDialog() {
    setFileAction(null);
    setPassword("");
  }

  const offlineNotice = paused ? (
    <div role="alert" className="space-y-2 rounded-lg bg-warning/10 p-2 text-xs text-warning">
      <p>{t("rgbUx.pausedHint")}</p>
      <Button
        variant="ghost"
        size="sm"
        className="h-auto min-h-8 w-full whitespace-normal rounded-lg px-2 py-1 text-xs"
        disabled={busy !== null}
        onClick={() => void handleContinue()}
      >
        {busy === "restore" ? t("common.processing") : t("rgbUx.pausedContinue")}
      </Button>
    </div>
  ) : (
    !connected && (
      <p className="rounded-xl bg-card/70 px-2.5 py-2 text-xs text-muted-foreground">
        Connect RGB in node-less mode to manage its backup.
      </p>
    )
  );
  if (!connected && !configured && !allowOfflinePreferences) {
    return renderPanel(t("rgbUx.backupUnknown"), offlineNotice);
  }

  const buttonClass =
    "h-auto min-h-8 min-w-0 whitespace-normal rounded-lg px-1.5 py-1 text-xs leading-tight pointer-coarse:min-h-11";
  const exporting = fileAction === "export";
  const fileTitle = exporting ? t("rgbUx.exportFile") : "Restore from file";

  const cloudStatus = paused ? (
    t("rgbUx.backupPaused")
  ) : !connected ? (
    t("rgbUx.backupUnknown")
  ) : vssEnabled === false ? (
    <span>Off</span>
  ) : backingUp ? (
    t("common.processing")
  ) : vssEnabled === null || loadingInfo ? (
    t("rgbUx.backupChecking")
  ) : info?.conflict ? (
    t("rgbUx.backupConflict")
  ) : health && !health.ok && !health.pending ? (
    t("rgbUx.backupFailed")
  ) : !info ? (
    t("rgbUx.backupUnknown")
  ) : info.backupRequired ? (
    t("rgbUx.backupPending")
  ) : info.backupExists ? (
    t("rgbUx.backupUpToDate")
  ) : (
    t("rgbUx.backupNone")
  );
  const status =
    connected && vssEnabled === false ? (
      <>
        <span>Automatic cloud backup</span> · {cloudStatus}
      </>
    ) : (
      cloudStatus
    );
  const statusDot = paused
    ? "bg-warning"
    : !connected || !vssEnabled || !info
      ? "bg-muted-foreground/50"
      : info.backupExists && !info.backupRequired && !info.conflict && !backingUp
        ? "bg-success"
        : "bg-warning";
  const summary = (
    <>
      <span className="font-semibold">{status}</span>
      {connected && vssEnabled && info?.serverVersion != null && (
        <span className="block text-xs font-normal text-muted-foreground">
          {t("rgbUx.lastBackup", { version: info.serverVersion, network: rgbNetwork })}
        </span>
      )}
    </>
  );
  const conflict = Boolean(connected && vssEnabled && info?.conflict);
  const onServer = history.find((e) => e.kind === "cloud" && e.version === info?.serverVersion);
  const lastFile = history.find((e) => e.kind === "file");
  const fileDue = Boolean(info?.local?.assets) && isFileBackupDue(history, rgbNetwork ?? "");
  const comparison = connected && vssEnabled && info?.local && (
    <dl className="space-y-0.5 text-xs" data-testid="rgb-backup-comparison">
      <div className="flex justify-between gap-2">
        <dt className="text-muted-foreground">{t("rgbUx.stateHere")}</dt>
        <dd className="text-right">
          <RgbStateCounts {...info.local} />
        </dd>
      </div>
      {info.backupExists && (
        <div className="flex justify-between gap-2">
          <dt className="text-muted-foreground">{t("rgbUx.stateServer")}</dt>
          <dd className="text-right">
            {onServer && !info.conflict ? (
              <RgbStateCounts {...onServer} />
            ) : info.conflict ? (
              t("rgbUx.stateOther")
            ) : (
              `v${info.serverVersion}`
            )}
          </dd>
        </div>
      )}
    </dl>
  );
  const server = (
    <div className="rounded-lg bg-background/40 px-2">
      <button
        type="button"
        aria-label="VSS backup server"
        aria-expanded={showServer}
        aria-controls="rgb-vss-settings"
        onClick={() => setShowServer((v) => !v)}
        className="flex min-h-9 w-full items-center justify-between gap-2 rounded-lg text-left text-xs hover:text-primary focus-visible:outline-primary pointer-coarse:min-h-11"
      >
        <span className="shrink-0">VSS backup server</span>
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="truncate" data-testid="rgb-backup-server">
            {vssEnabled !== null && (savedServer || DEFAULT_VSS_SERVER_URL)}
          </span>
          <span aria-hidden="true">
            <Icon name={showServer ? "expand_less" : "expand_more"} size="sm" />
          </span>
        </span>
      </button>
      {showServer && (
        <div id="rgb-vss-settings" className="space-y-3 pb-3">
          <div className="space-y-2">
            <Label htmlFor="vss-server" className="text-xs">
              VSS backup server
            </Label>
            <Input
              id="vss-server"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder={DEFAULT_VSS_SERVER_URL}
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-xxs text-muted-foreground">
              Defaults to KaleidoSwap&apos;s server. Point this at your own VSS server for full
              self-custody of the (already client-side-encrypted) backup.
            </p>
            <p className="text-xxs text-warning/90">
              When backup is on, the wallet checks the selected server and automatically backs up
              changes there. Copies on the previous server stay there.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => void saveServer(serverUrl)}
              disabled={vssEnabled === null || busy !== null || backingUp}
            >
              {busy === "server" ? "Saving…" : "Save server"}
            </Button>
            {usingCustomServer && (
              <Button
                variant="ghost"
                className="flex-1"
                onClick={() => void saveServer("")}
                disabled={busy !== null || backingUp}
              >
                Reset to default
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
  const actions = (
    <div className="space-y-1.5">
      {offlineNotice}
      <div
        role="group"
        aria-label={t("rgbUx.cloudBackup")}
        data-testid="rgb-backup-cloud"
        className="space-y-2 rounded-lg border border-primary/25 bg-primary/[0.06] p-2"
      >
        <div className="flex items-center gap-2">
          <DestinationIcon name="cloud_upload" active />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold leading-tight">{t("rgbUx.cloudBackup")}</p>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span
                aria-hidden="true"
                className={cn("size-1.5 shrink-0 rounded-full", statusDot)}
              />
              <span className="min-w-0">{cloudStatus}</span>
              {connected && vssEnabled && info?.serverVersion != null && (
                <span
                  data-testid="rgb-backup-version"
                  className="rounded-full bg-primary/15 px-1.5 text-xxs font-semibold text-primary"
                >
                  v{info.serverVersion}
                </span>
              )}
            </p>
          </div>
          <Switch
            id="rgb-auto-backup"
            checked={vssEnabled === true}
            onCheckedChange={handleToggle}
            disabled={vssEnabled === null || busy !== null}
            aria-label="Automatic cloud backup"
          />
        </div>
        {comparison}
        {conflict && (
          <p role="alert" className="rounded-lg bg-warning/10 px-2 py-1.5 text-xs text-warning">
            {t("rgbUx.conflictHint")}
          </p>
        )}
        {server}
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            variant={conflict ? "outline" : "secondary"}
            size="sm"
            className={buttonClass}
            onClick={() => void handleBackupNow(conflict)}
            disabled={!connected || !vssEnabled || busy !== null || backingUp}
          >
            {busy === "backup" ? (
              <>
                <Spinner size="sm" tone="current" />
                Backing up…
              </>
            ) : (
              t(conflict ? "rgbUx.keepWallet" : "rgbUx.runNow")
            )}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className={buttonClass}
            onClick={handleRestoreFromCloud}
            disabled={
              !canRestore ||
              !vssEnabled ||
              busy !== null ||
              backingUp ||
              (connected && loadingInfo) ||
              (info != null && !info.backupExists)
            }
          >
            {busy === "restore"
              ? "Restoring…"
              : conflict
                ? t("rgbUx.useServer")
                : "Restore from cloud"}
          </Button>
        </div>
      </div>
      <div
        role="group"
        aria-label={t("rgbUx.fileBackup")}
        className="space-y-2 rounded-lg border border-border/60 p-2"
      >
        <div className="flex items-center gap-2">
          <DestinationIcon name="folder_zip" />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold leading-tight">{t("rgbUx.fileBackup")}</p>
            <p className={cn("text-xs", fileDue ? "text-warning" : "text-muted-foreground")}>
              {lastFile ? formatAgo(lastFile.at, i18n.language) : t("rgbUx.noFile")}
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className={buttonClass}
            disabled={!connected || busy !== null}
            onClick={(event) => openFileDialog("export", event.currentTarget)}
          >
            {t("rgbUx.exportFile")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className={buttonClass}
            disabled={!canRestore || busy !== null}
            onClick={(event) => openFileDialog("import", event.currentTarget)}
          >
            Restore from file
          </Button>
        </div>
      </div>
      <RgbBackupHistory
        entries={history}
        disabled={!canRestore || busy !== null || backingUp}
        onRestore={(entry) => void handleRestoreCopy(entry)}
      />
      <a
        href={PIVSS_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="rgb-backup-p2p"
        className="flex items-center gap-2 rounded-lg border border-dashed border-border/60 p-2 hover:bg-accent focus-visible:outline-primary"
      >
        <DestinationIcon name="hub" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5 text-caption font-semibold leading-tight">
            {t("rgbUx.p2pBackup")}
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-xxs font-medium text-muted-foreground">
              {t("rgbUx.p2pBackupTag")}
            </span>
          </span>
          <span className="block text-xs text-muted-foreground">{t("rgbUx.p2pBackupHint")}</span>
        </span>
        <Icon
          name="open_in_new"
          size="xs"
          aria-hidden="true"
          className="shrink-0 text-muted-foreground"
        />
      </a>
      <Dialog
        open={fileAction !== null}
        onOpenChange={(open) => {
          if (!open && !busy) closeFileDialog();
        }}
      >
        <DialogContent
          className="w-[calc(100%-2rem)] max-w-sm"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            fileTrigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{fileTitle}</DialogTitle>
            <DialogDescription>
              {exporting ? t("rgbUx.exportPasswordHint") : t("rgbUx.restoreWarn")}
            </DialogDescription>
          </DialogHeader>
          <Label htmlFor={exporting ? "rgb-export-pw" : "rgb-import-pw"}>
            {exporting ? "Export password" : "Import password"}
          </Label>
          <Input
            id={exporting ? "rgb-export-pw" : "rgb-import-pw"}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={exporting ? "new-password" : "off"}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept=".rgb,application/octet-stream"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleImportFile(file);
            }}
          />
          <Button
            disabled={!password || busy !== null}
            onClick={exporting ? handleExport : () => fileInputRef.current?.click()}
          >
            {busy ? t("common.processing") : fileTitle}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
  return renderPanel(summary, actions);
}

// Keep the existing backup route usable for a popup restored directly to this view.
export function RgbBackupSettings() {
  const { t } = useTranslation();
  const goBack = useWalletStore((s) => s.goBack);
  const account = useWalletStore((s) => s.accounts.RGB_L1);
  return (
    <SettingsShell
      accountId="RGB"
      title={t("rgbUx.backupTitle")}
      subtitle={t("rgbUx.backupSubtitle")}
      onBack={() => goBack("settings-account-rgb")}
    >
      <RgbLocalBackupControls
        key={`${account.network}:${account.networkChangedAt}:${account.connected}`}
        allowOfflinePreferences
        renderPanel={(status, actions) => (
          <>
            <div
              role="status"
              data-testid="rgb-backup-status"
              className="rounded-xl bg-card/70 p-3 text-sm"
            >
              <h2 className="mb-1 text-xs text-muted-foreground">{t("rgbUx.backupStatus")}</h2>
              {status}
            </div>
            <div className="rounded-xl border border-border/50 bg-card/70 p-2.5">{actions}</div>
          </>
        )}
      />
    </SettingsShell>
  );
}

export default RgbBackupSettings;
