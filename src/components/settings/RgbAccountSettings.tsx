import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ActionTile, Button, Icon, cn, useToast, type IconName } from "kaleido-ui";
import { NetworkBadgeWrapper } from "@/components/shared/NetworkBadgeWrapper";
import { confirmAction } from "@/lib/confirm-action";
import { log } from "@/lib/log";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { getAccountNetworkLabel } from "@/lib/wallet/networks";
import { getRgbStatus } from "@/lib/wallet/rgb-status";
import { useWalletStore } from "@/store/wallet-store";
import { RgbWalletAssets } from "./RgbWalletAssets";
import { RgbLocalBackupControls } from "./RgbBackupSettings";
import { RgbNodeBackupSection } from "./RgbNodeBackupSection";
import { RgbNetworkSection } from "./RgbNetworkSection";
import { SettingsShell } from "./SettingsShell";

type SectionId = "connection" | "assets";

function SettingsSection({
  id,
  title,
  icon,
  children,
}: {
  id: SectionId;
  title: string;
  icon: IconName;
  children: ReactNode;
}) {
  const headingId = `rgb-${id}-heading`;
  return (
    <section aria-labelledby={headingId} className="space-y-1.5" data-testid={`rgb-${id}-section`}>
      <h2
        id={headingId}
        className="flex items-center gap-1.5 px-1 text-xxs font-bold uppercase tracking-wider text-muted-foreground"
      >
        <Icon name={icon} size="xs" aria-hidden="true" className="text-primary" />
        {title}
      </h2>
      <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-card/80 p-2.5">
        {children}
      </div>
    </section>
  );
}

function ConnectionRow({
  network,
  title,
  description,
  state,
  onClick,
}: {
  network: "RGB-L1" | "RGB-LN";
  title: string;
  description: string;
  state?: "Active" | "Offline";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-9 w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-primary pointer-coarse:min-h-11"
    >
      <span aria-hidden="true">
        <NetworkBadgeWrapper network={network} size="sm" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-caption font-semibold leading-tight">{title}</span>
        <span className="block text-xs leading-tight text-muted-foreground">{description}</span>
      </span>
      {state && (
        <span
          className={cn(
            "text-xs font-medium",
            state === "Active" ? "text-success" : "text-warning",
          )}
        >
          {state}
        </span>
      )}
      <span aria-hidden="true">
        <Icon name="chevron_right" size="sm" className="text-muted-foreground" />
      </span>
    </button>
  );
}

// Allow tool names to wrap in a narrow popup.
const toolClass =
  "h-auto min-h-8 min-w-0 gap-1.5 rounded-xl px-2 py-1.5 pointer-coarse:min-h-11 [&>span:last-child]:whitespace-normal";

export function RgbAccountSettings() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { accounts, setCurrentView, closeNetworkSettings, handleWalletStateChanged } =
    useWalletStore();
  const [inventoryRevision, setInventoryRevision] = useState(0);
  const [backupExpanded, setBackupExpanded] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const nodeless = accounts.RGB_L1;
  const rln = accounts.RGB;
  const status = getRgbStatus(accounts);
  const local = status.mode === "node-less";
  const showLocal = local || (!status.mode && (nodeless.configured || !rln.configured));

  const activeNetworkLabel = getAccountNetworkLabel(
    showLocal ? nodeless.network : rln.network,
    showLocal ? "RGB_L1" : "RGB",
  );
  const headerSubtitle = status.mode
    ? `${t("settings.accountConnected", { network: activeNetworkLabel })}`
    : status.state === "offline"
      ? `${t("settings.accountOffline", { network: activeNetworkLabel })}`
      : "";

  const handleDisconnectRgbL1 = async () => {
    if (
      !(await confirmAction("Disconnect RGB? Your funds stay safe — you can reconnect anytime."))
    ) {
      return;
    }
    setDisconnecting(true);
    try {
      const result = await backgroundApi.disconnectProtocol("RGB_L1");
      if (result.state) handleWalletStateChanged(result.state);
      toast({ title: "Disconnected", description: "RGB on-chain account disconnected." });
    } catch (error) {
      log.error("[RGB-L1] disconnect failed:", error);
      toast({
        title: "Disconnect failed",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const renderPanel = (backupStatus: ReactNode, backupActions: ReactNode) => (
    <SettingsShell
      accountId="RGB"
      title="RGB"
      subtitle={headerSubtitle}
      onBack={() => closeNetworkSettings("settings")}
    >
      <div className="space-y-3.5">
        {/* 1. Collapsible 1-level Network selector with inline editable endpoints */}
        <RgbNetworkSection />

        {/* 2. Assets & UTXOs immediately above-the-fold */}
        <SettingsSection id="assets" title="Assets and UTXOs" icon="token">
          {status.mode ? (
            <>
              <div className="grid auto-cols-fr grid-flow-col gap-1.5">
                <ActionTile
                  label="UTXOs"
                  icon={<Icon name="account_balance_wallet" size="sm" />}
                  className={toolClass}
                  onClick={() => setCurrentView("settings-rgb-utxos")}
                />
                {local && (
                  <ActionTile
                    label={t("instantOffers.tile")}
                    icon={<Icon name="payments" size="sm" />}
                    className={toolClass}
                    onClick={() => setCurrentView("settings-rgb-offers")}
                  />
                )}
                {local && (
                  <ActionTile
                    label="Issue asset"
                    icon={<Icon name="token" size="sm" />}
                    className={toolClass}
                    onClick={() => setCurrentView("settings-rgb-issue")}
                  />
                )}
              </div>
              <RgbWalletAssets key={inventoryRevision} protocol={local ? "RGB_L1" : "RGB"} />
            </>
          ) : (
            <p className="rounded-xl bg-background/40 px-2.5 py-2 text-xs text-muted-foreground">
              Connect RGB to view wallet assets.
            </p>
          )}
        </SettingsSection>

        {/* 3. Collapsible Backup & Recovery */}
        <section
          aria-labelledby="rgb-backup-heading"
          data-testid="rgb-backup-section"
          className="overflow-hidden rounded-2xl border border-white/[0.08] bg-card/80"
        >
          <button
            type="button"
            aria-expanded={backupExpanded}
            aria-controls="rgb-backup-panel"
            onClick={() => setBackupExpanded((open) => !open)}
            className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/50 focus-visible:outline-primary"
          >
            <h2
              id="rgb-backup-heading"
              className="flex items-center gap-2 text-xs font-semibold text-foreground"
            >
              <Icon name="cloud_upload" size="xs" aria-hidden="true" className="text-primary" />
              Backup and recovery
            </h2>
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                role="status"
                data-testid="rgb-backup-status"
                className="truncate text-xxs font-medium text-muted-foreground"
              >
                {backupStatus}
              </span>
              <Icon
                name="expand_more"
                size="xs"
                aria-hidden="true"
                className={cn(
                  "shrink-0 text-muted-foreground transition-transform",
                  backupExpanded && "rotate-180",
                )}
              />
            </span>
          </button>
          <div
            id="rgb-backup-panel"
            hidden={!backupExpanded}
            className="space-y-1.5 border-t border-white/[0.06] p-2.5"
          >
            {backupExpanded && backupActions}
          </div>
        </section>

        {/* 4. Self-hosted RLN node (test networks only) */}
        {!(showLocal && nodeless.network === "mainnet") && (
          <SettingsSection id="connection" title="Lightning" icon="bolt">
            <ConnectionRow
              network="RGB-LN"
              title="RLN node"
              description="Your own node, adds Lightning"
              state={rln.connected ? "Active" : rln.configured ? "Offline" : undefined}
              onClick={() => setCurrentView("settings-rgb-node")}
            />
          </SettingsSection>
        )}

        {/* 5. Explicit Disconnect */}
        {showLocal && nodeless.connected && (
          <Button
            variant="danger-subtle"
            onClick={() => void handleDisconnectRgbL1()}
            disabled={disconnecting}
            className="flex w-full items-center justify-center gap-2"
          >
            <Icon name="power_settings_new" className="text-icon-lg" />
            {disconnecting ? "Disconnecting…" : "Disconnect"}
          </Button>
        )}
      </div>
    </SettingsShell>
  );

  if (showLocal) {
    return (
      <RgbLocalBackupControls
        key={`${nodeless.network}:${nodeless.networkChangedAt}:${nodeless.connected}`}
        onRestored={() => setInventoryRevision((value) => value + 1)}
        renderPanel={renderPanel}
      />
    );
  }
  return <RgbNodeBackupSection connected={rln.connected} renderPanel={renderPanel} />;
}
