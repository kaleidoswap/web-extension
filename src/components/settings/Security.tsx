import { useState, type ReactNode } from "react";
import { AppIcon, Icon, OptionSelector, PageHeader, ScrollArea, SettingsTile } from "kaleido-ui";
import { useWalletStore } from "@/store/wallet-store";

// Auto-lock dropdown options — duplicated from the (now removed) Preferences
// page so we can render the inline picker on this page.
const LOCK_TIMEOUT_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 60000, label: "1 minute" },
  { value: 300000, label: "5 minutes" },
  { value: 600000, label: "10 minutes" },
  { value: 1800000, label: "30 minutes" },
  { value: 3600000, label: "1 hour" },
  { value: -1, label: "Never" },
];

export function Security() {
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const goBack = useWalletStore((s) => s.goBack);
  const lockTimeout = useWalletStore((s) => s.lockTimeout);
  const setLockTimeout = useWalletStore((s) => s.setLockTimeout);
  const passkeyWallet = useWalletStore((s) => s.passkeyWallet);
  const passkeyEnabled = useWalletStore((s) => s.passkeyEnabled);
  const [lockPanelHeight, setLockPanelHeight] = useState(0);

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Security" onBack={() => goBack("settings")} />

      <ScrollArea className="flex-1" viewportClassName="space-y-3 px-5 pt-2 pb-28">
        {!passkeyWallet && (
          <SettingsTile
            icon={
              <SettingsMainIcon>
                <AppIcon name="vault" />
              </SettingsMainIcon>
            }
            title="Change Password"
            description="Update your wallet password"
            onClick={() => setCurrentView("settings-change-password")}
          />
        )}

        <SettingsTile
          icon={
            <SettingsMainIcon>
              <Icon name="fingerprint" />
            </SettingsMainIcon>
          }
          title="Passkey Login"
          description={
            passkeyEnabled
              ? "Unlock with your passkey"
              : "Use Touch ID, Windows Hello, or a security key"
          }
          onClick={() => setCurrentView("settings-passkey-login")}
        />

        <SettingsTile
          icon={
            <SettingsMainIcon>
              <AppIcon name="lock" />
            </SettingsMainIcon>
          }
          title="Backup Wallet"
          description="Export wallet backup"
          onClick={() => setCurrentView("settings-backup")}
        />

        {/* Match SettingsTile chrome (p-5, size-10 icon container) so the
            inline picker is the same height as the tiles above. */}
        <div className="flex items-start justify-between gap-3 rounded-2xl bg-card p-5">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted">
              <SettingsMainIcon>
                <Icon name="timer" />
              </SettingsMainIcon>
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-body font-bold tracking-wide text-foreground">
                Auto-Lock Timer
              </span>
              <span className="mt-0.5 text-sm font-medium text-muted-foreground">
                Lock the wallet automatically after inactivity
              </span>
            </div>
          </div>
          <OptionSelector
            compact
            triggerAlign="center"
            label="Auto-Lock Timer"
            value={String(lockTimeout)}
            onChange={(v) => setLockTimeout(Number(v))}
            onOpenPanelHeightChange={setLockPanelHeight}
            options={LOCK_TIMEOUT_OPTIONS.map((option) => ({
              id: String(option.value),
              label: option.label,
            }))}
          />
        </div>

        {/* Quick note — kept short on purpose. */}
        <div
          data-testid="security-storage-sync-copy"
          className="space-y-1.5 rounded-2xl bg-card p-5"
        >
          <p className="text-body font-bold tracking-wide text-foreground">
            Wallet data stays on this device
          </p>
          <p className="text-sm font-medium text-muted-foreground leading-relaxed">
            {passkeyWallet
              ? "Your passkey recreates your wallet. No password or encrypted recovery phrase is kept in local storage. Passkey sync is managed by your provider; RGB data and imported identities still need separate backups."
              : "Your recovery phrase is stored encrypted in this browser only. Chrome Sync doesn't copy it, so keep your recovery phrase backed up."}
          </p>
        </div>

        {lockPanelHeight > 0 && <div aria-hidden style={{ height: lockPanelHeight }} />}
      </ScrollArea>
    </div>
  );
}

function SettingsMainIcon({ children }: { children: ReactNode }) {
  return (
    <span
      data-testid="settings-main-icon"
      className="flex size-5 shrink-0 items-center justify-center text-primary [&_svg]:size-5"
    >
      {children}
    </span>
  );
}
