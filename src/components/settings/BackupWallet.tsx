import {
  AlertBanner,
  Button,
  Icon,
  InfoPanel,
  Input,
  Label,
  PageHeader,
  RgbNetworkIcon,
  ScrollArea,
  SecretRevealCard,
  type IconName,
} from "kaleido-ui";

import { useTranslation } from "react-i18next";
import { usePasswordBackoff } from "@/hooks/use-password-backoff";
import { useWalletStore } from "@/store/wallet-store";

import { formatBackupTimestamp } from "./backup-wallet-helpers";
import {
  useBackupController,
  type BackupController,
  type useRgbNodeBackup,
} from "./backup/useBackupController";

export function BackupWallet() {
  const goBack = useWalletStore((state) => state.goBack);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const controller = useBackupController();

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Backup Wallet" onBack={() => goBack("settings-security")} />

      <ScrollArea className="flex-1" viewportClassName="px-5 py-5 pb-28">
        {/* Reviewed order: recovery phrase (+ its warning) → what the phrase
            covers (+ RGB backup shortcut) → the RGB node archive it cannot cover → closing note. */}
        <main className="space-y-6">
          <RecoveryPhraseSection controller={controller} />
          <BackupCoverageSection onOpenRgbBackup={() => setCurrentView("settings-rgb-backup")} />
          {controller.rgbNodeConfigured && <RgbNodeBackupSection controller={controller} />}
          <BackupFooterNote />
        </main>
      </ScrollArea>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Recovery phrase — the only backup of the wallet secret
// ---------------------------------------------------------------------------
function RecoveryPhraseSection({ controller }: { controller: BackupController }) {
  return (
    <div className="space-y-4">
      <SectionHeading
        title="Recovery phrase"
        subtitle={
          controller.passkeyWallet
            ? "Save these words offline to recover your wallet if you lose your passkey. Your passkey can also restore the same wallet on a compatible device."
            : "Write these words down and store them offline. They are the only backup of your wallet — Spark, Arkade, and Nostr all derive from them."
        }
      />

      <SeedRevealOrUnlock controller={controller} />

      <AlertBanner
        variant="warning"
        icon="warning"
        className="items-start bg-warning/10 p-4 text-warning"
      >
        <p className="text-sm text-warning">
          Anyone with your recovery phrase controls your wallet. Never share it, and never store it
          in a screenshot, note, or cloud drive.
        </p>
      </AlertBanner>
    </div>
  );
}

function SeedRevealOrUnlock({ controller }: { controller: BackupController }) {
  const { t } = useTranslation();
  const { isLockedOut: passwordLockedOut, remainingSeconds: passwordBackoffSeconds } =
    usePasswordBackoff();

  if (controller.recoverySecret) {
    return (
      <SecretRevealCard
        value={controller.recoverySecret}
        revealed
        onRevealChange={controller.hideRecoveryPhrase}
        onCopy={controller.copyPhrase}
        valueClassName="break-all font-mono text-sm"
      />
    );
  }

  return (
    <form
      className="rounded-2xl border border-white/[0.06] bg-card p-5 shadow-inner"
      onSubmit={(event) => {
        event.preventDefault();
        if (!controller.passkeyWallet && passwordLockedOut) return;
        void controller.unlockRecoveryPhrase();
      }}
    >
      <div className="flex items-center gap-3">
        {/* Same square muted tile + green glyph as the Settings cards. */}
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-primary">
          <Icon name="lock" className="size-5" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">
            {controller.isLocked
              ? "Unlock your wallet to view your recovery phrase."
              : controller.passkeyWallet
                ? "Verify your passkey to view your recovery phrase"
                : "Re-enter your password for backup viewing"}
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-3">
        {!controller.passkeyWallet && (
          <>
            <Label htmlFor="recovery-password" className="sr-only">
              Wallet password
            </Label>
            <Input
              id="recovery-password"
              type="password"
              value={controller.recoveryPassword}
              onChange={(event) => controller.setRecoveryPassword(event.target.value)}
              placeholder="Your Wallet Password"
              className="border-border bg-black/20 text-sm"
            />
          </>
        )}
        {!controller.passkeyWallet && passwordLockedOut && (
          <p className="text-xs text-danger" data-testid="password-backoff-countdown">
            {t("common.tryAgainIn", { seconds: passwordBackoffSeconds })}
          </p>
        )}
        <Button
          type="submit"
          variant="h1"
          size="lg"
          className="flex w-full items-center justify-center gap-2"
          disabled={
            controller.isLocked ||
            controller.isDecryptingRecoveryPhrase ||
            (!controller.passkeyWallet && (!controller.recoveryPassword || passwordLockedOut))
          }
        >
          <Icon
            name={
              controller.isDecryptingRecoveryPhrase
                ? "sync"
                : !controller.passkeyWallet && passwordLockedOut
                  ? "hourglass_top"
                  : "lock_open"
            }
            className="text-icon-lg"
          />
          {controller.isDecryptingRecoveryPhrase
            ? "Verifying..."
            : controller.passkeyWallet
              ? "Verify Passkey"
              : passwordLockedOut
                ? t("common.tryAgainIn", { seconds: passwordBackoffSeconds })
                : "Decrypt Recovery Phrase"}
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// What the recovery phrase does — and does not — restore
// ---------------------------------------------------------------------------
/**
 * Everything derived from the seed comes back from the 12 words alone; RGB
 * state and an imported Nostr key do not. Spelling that out here is what makes
 * the node-archive section below it make sense.
 */
const BACKUP_COVERAGE: ReadonlyArray<{
  icon: IconName;
  covered: boolean;
  title: string;
  detail: string;
}> = [
  {
    icon: "check_circle",
    covered: true,
    title: "Spark, Arkade and Liquid balances",
    detail: "Derived from your recovery phrase — restoring the phrase restores them.",
  },
  {
    icon: "check_circle",
    covered: true,
    title: "Your derived Nostr identity",
    detail: "Also derived from the phrase, so it follows the wallet automatically.",
  },
  {
    icon: "cancel",
    covered: false,
    title: "RGB asset state",
    detail: "Not covered by the phrase — back it up in Settings → RGB → Backup.",
  },
  {
    icon: "cancel",
    covered: false,
    title: "An imported Nostr key",
    detail: "Only the derived identity is covered. Store an imported key separately.",
  },
];

function BackupCoverageSection({ onOpenRgbBackup }: { onOpenRgbBackup: () => void }) {
  return (
    <div className="space-y-4">
      {/* Direct entry point to RGB cloud & file backup */}
      <div className="space-y-2.5">
        <SectionHeading
          title="RGB Backup"
          subtitle="RGB assets cannot be rebuilt from your recovery phrase alone."
        />
        <button
          type="button"
          data-testid="backup-open-rgb-backup"
          onClick={onOpenRgbBackup}
          className="flex w-full items-center gap-3.5 rounded-2xl border border-primary/25 bg-primary/[0.06] p-4 text-left transition-colors hover:bg-primary/[0.11]"
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/15">
            <RgbNetworkIcon className="size-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-white">Back up RGB assets</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              Cloud backup (VSS) and local encrypted backup file
            </span>
          </span>
          <Icon name="chevron_right" className="shrink-0 text-primary" />
        </button>
      </div>

      <div className="space-y-3">
        <SectionHeading
          title="What Backup Covers"
          subtitle="Your recovery phrase restores everything derived from it. Stateful data needs its own backup."
        />

        <ul
          data-testid="backup-coverage"
          className="divide-y divide-white/[0.06] overflow-hidden rounded-2xl border border-white/[0.06] bg-card"
        >
          {BACKUP_COVERAGE.map((item) => (
            <li key={item.title} className="flex items-start gap-3 p-3.5">
              <Icon
                name={item.icon}
                className={`mt-0.5 text-icon-lg shrink-0 ${item.covered ? "text-primary" : "text-warning"}`}
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-white">{item.title}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{item.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// RGB node data — encrypted archive written by the RGB Lightning node itself
// ---------------------------------------------------------------------------
export function RgbNodeBackupSection({
  controller,
  inSheet = false,
  onCreated,
}: {
  controller: ReturnType<typeof useRgbNodeBackup>;
  inSheet?: boolean;
  onCreated?: () => void;
}) {
  return (
    <div className={inSheet ? "space-y-4" : "space-y-4 pt-6"}>
      {!inSheet && (
        <SectionHeading
          title="RGB node data"
          subtitle="RGB assets are stateful and cannot be rebuilt from your recovery phrase — back up the node archive after transfers."
        />
      )}

      <InfoPanel tone="default" icon="folder_zip">
        Calls the RGB Lightning node&apos;s <code>/backup</code> endpoint to write an encrypted
        archive on the node host. The node must be locked first.
      </InfoPanel>

      <div className="space-y-2">
        <Label
          htmlFor="rgb-backup-path"
          className="text-xs uppercase tracking-wider text-muted-foreground"
        >
          Backup path
        </Label>
        <Input
          id="rgb-backup-path"
          value={controller.backupPath}
          onChange={(event) => controller.setBackupPath(event.target.value)}
          placeholder="/tmp/kaleidoswap-rln-backup.zip"
          className="bg-black/20 border-border text-sm"
        />
        <p className="text-icon-xxs text-muted-foreground">
          Resolved on the RGB node host. For remote nodes, the file is created on the remote
          machine.
        </p>
      </div>

      <div className="space-y-2">
        <Label
          htmlFor="rgb-backup-password"
          className="text-xs uppercase tracking-wider text-muted-foreground"
        >
          RGB node password
        </Label>
        <Input
          id="rgb-backup-password"
          type="password"
          value={controller.nodePassword}
          onChange={(event) => controller.setNodePassword(event.target.value)}
          placeholder="Node password"
          className="bg-black/20 border-border text-sm"
        />
      </div>

      <label className="flex items-start gap-3 rounded-xl bg-white/[0.05] px-3 py-3 cursor-pointer">
        <input
          type="checkbox"
          checked={controller.lockNodeFirst}
          onChange={(event) => controller.setLockNodeFirst(event.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-white/20 bg-transparent text-primary focus:ring-primary/25"
        />
        <span className="text-xs text-muted-foreground">
          Lock the RGB node first if needed. This can interrupt active RGB actions, but RLN requires
          the node to be locked before it will create a backup archive.
        </span>
      </label>

      {!inSheet && <RgbNodeBackupStatus controller={controller} />}

      <Button
        variant="surface"
        className="w-full"
        onClick={async () => {
          if (await controller.createRgbNodeBackupFile()) onCreated?.();
        }}
        disabled={controller.isCreatingNodeBackup || !controller.rgbNodeConfigured}
      >
        <Icon
          name={controller.isCreatingNodeBackup ? "sync" : "folder_zip"}
          className="text-icon-lg"
        />
        {controller.isCreatingNodeBackup ? "Creating Backup File…" : "Create Backup File"}
      </Button>
    </div>
  );
}

function RgbNodeBackupStatus({
  controller,
}: {
  controller: Pick<BackupController, "lastBackupPath" | "lastBackupAt">;
}) {
  return (
    <div className="rounded-xl bg-white/[0.05] p-3 text-xs">
      <p className="text-muted-foreground mb-1">Last RGB backup</p>
      <p className="text-white font-semibold break-all">
        {controller.lastBackupPath || "No backup file created yet"}
      </p>
      <p className="text-muted-foreground mt-1">{formatBackupTimestamp(controller.lastBackupAt)}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Closing note — last thing on the page, after every backup action
// ---------------------------------------------------------------------------
function BackupFooterNote() {
  return (
    <InfoPanel tone="default" icon="info">
      Backups are only as good as where you keep them. Store your recovery phrase offline and any
      archive somewhere you control — KaleidoSwap cannot recover either for you.
    </InfoPanel>
  );
}

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------
function SectionHeading({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="space-y-1 px-1">
      <h2 className="text-base font-bold text-white">{title}</h2>
      <p className="text-xs text-muted-foreground">{subtitle}</p>
    </div>
  );
}
