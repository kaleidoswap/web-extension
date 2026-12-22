import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon } from "kaleido-ui";
import { formatAgo } from "@/hooks/use-rgb-backup-history";
import type { RgbBackupEntry, RgbStateSummary } from "@/lib/wallet/rgb-backup-history";

export function RgbStateCounts({ assets, transfers }: RgbStateSummary) {
  const { t } = useTranslation();
  return <>{t("rgbUx.stateCounts", { assets: assets ?? "—", transfers: transfers ?? "—" })}</>;
}

const KIND_LABEL = {
  cloud: "rgbUx.historyCloud",
  local: "rgbUx.historyLocal",
  file: "rgbUx.historyFile",
  beforeRestore: "rgbUx.historyBeforeRestore",
} as const;

export function RgbBackupHistory({
  entries,
  disabled,
  onRestore,
}: {
  entries: RgbBackupEntry[];
  disabled: boolean;
  onRestore: (entry: RgbBackupEntry) => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  if (entries.length === 0) return null;
  return (
    <div className="rounded-lg border border-border/60 px-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="rgb-backup-history"
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-9 w-full items-center justify-between gap-2 text-left text-xs font-medium hover:text-primary focus-visible:outline-primary pointer-coarse:min-h-11"
      >
        {t("rgbUx.history")}
        <span className="flex items-center gap-1.5 text-muted-foreground">
          {entries.length}
          <Icon name={open ? "expand_less" : "expand_more"} size="sm" aria-hidden="true" />
        </span>
      </button>
      {open && (
        <ul id="rgb-backup-history" className="divide-y divide-border/60 pb-1">
          {entries.map((entry) => (
            <li key={entry.id} className="flex min-h-11 items-center justify-between gap-2 py-1">
              <div className="min-w-0 text-xs">
                <p className="font-medium">
                  {t(KIND_LABEL[entry.kind])}
                  {entry.version !== undefined && ` · v${entry.version}`}
                </p>
                <p className="text-xxs text-muted-foreground">
                  <time
                    dateTime={new Date(entry.at).toISOString()}
                    title={new Date(entry.at).toLocaleString(i18n.language)}
                  >
                    {formatAgo(entry.at, i18n.language)}
                  </time>
                  {" · "}
                  <RgbStateCounts assets={entry.assets} transfers={entry.transfers} />
                </p>
              </div>
              {entry.hasCopy && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 shrink-0 rounded-lg px-2 text-xs"
                  disabled={disabled}
                  onClick={() => onRestore(entry)}
                >
                  {t("rgbUx.restoreConfirm")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
