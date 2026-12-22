import { type ReactNode, useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Icon,
} from "kaleido-ui";
import { useTranslation } from "react-i18next";
import { useNodeQuery } from "@/hooks/use-node-query";
import { rgbNodeBackupTarget } from "@/lib/runtime/rgb-node-backup-target";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { RgbNodeBackupSection as NodeArchiveForm } from "./BackupWallet";
import { useRgbNodeBackup } from "./backup/useBackupController";
import { formatBackupTimestamp } from "./backup-wallet-helpers";

const targetKeys = [
  STORAGE_KEYS.SAVED_NODE_URL,
  STORAGE_KEYS.SAVED_RGB_TRANSPORT,
  STORAGE_KEYS.PROTOCOLS,
];

type NodeBackupPanelProps = {
  renderPanel: (status: ReactNode, actions: ReactNode) => ReactNode;
};

async function readBackupTarget() {
  const stored = await chrome.storage.local.get(targetKeys);
  if (stored[STORAGE_KEYS.SAVED_RGB_TRANSPORT] === "nwc") return null;
  return rgbNodeBackupTarget(
    stored[STORAGE_KEYS.SAVED_NODE_URL] || stored[STORAGE_KEYS.PROTOCOLS]?.rgb?.nodeUrl,
  );
}

function ConnectedNodeBackup({ renderPanel }: NodeBackupPanelProps) {
  const { t } = useTranslation();
  const { data: target, isLoading, refetch } = useNodeQuery(readBackupTarget);
  useEffect(() => {
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && targetKeys.some((key) => key in changes)) void refetch();
    };
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, [refetch]);
  if (isLoading) return renderPanel(t("rgbUx.backupChecking"), null);
  if (!target) {
    return renderPanel(
      t("rgbUx.backupUnknown"),
      <p className="text-xs text-muted-foreground">Manage backups on your RGB Lightning Node.</p>,
    );
  }
  return <NodeArchive key={target} target={target} renderPanel={renderPanel} />;
}

function NodeArchive({ target, renderPanel }: { target: string } & NodeBackupPanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const controller = useRgbNodeBackup(target);
  const close = () => {
    if (controller.isCreatingNodeBackup) return;
    setOpen(false);
    controller.setNodePassword("");
  };
  return renderPanel(
    <>
      <span>Last RGB backup</span> ·{" "}
      {controller.lastBackupAt
        ? formatBackupTimestamp(controller.lastBackupAt)
        : t("rgbUx.backupUnknown")}
    </>,
    <div className="space-y-2">
      {controller.lastBackupPath && (
        <p className="break-all text-xs text-muted-foreground">{controller.lastBackupPath}</p>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) setOpen(true);
          else close();
        }}
      >
        <DialogTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="h-auto min-h-8 w-full rounded-lg px-2 py-1 text-xs pointer-coarse:min-h-11"
          >
            <Icon name="folder_zip" size="sm" />
            Create Backup File
          </Button>
        </DialogTrigger>
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-sm overflow-y-auto"
        >
          <DialogHeader>
            <DialogTitle>Create Backup File</DialogTitle>
          </DialogHeader>
          <NodeArchiveForm controller={controller} inSheet onCreated={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>,
  );
}

export function RgbNodeBackupSection({
  connected,
  renderPanel,
}: { connected: boolean } & NodeBackupPanelProps) {
  if (!connected) {
    return renderPanel(
      "Offline",
      <p className="text-xs text-muted-foreground">
        Connect an RGB Lightning node before creating a node backup file.
      </p>,
    );
  }
  return <ConnectedNodeBackup renderPanel={renderPanel} />;
}
