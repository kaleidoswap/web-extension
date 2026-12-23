import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useWalletStore } from "@/store/wallet-store";
import { AccountOverview } from "./settings/AccountOverview";
import { AtSignIcon } from "@/components/shared/AtSignIcon";
import { LANGUAGE_OPTIONS, normalizeLanguage } from "@/i18n";
import type { BitcoinUnit } from "@/lib/assets/bitcoin-units";
import { FIAT_CURRENCIES } from "@/lib/assets/fiat-currencies";
import {
  SWAP_NETWORK_CHOICES,
  SWAP_ENVIRONMENT_LABELS,
  accountSwapEnvironment,
  isSwapNetworkChoice,
  type SwapEnvironment,
} from "@/lib/swap/environments";
import { connectedSwapEnvironments } from "@/lib/swap/connected-environments";
import { useMakerNetworkState } from "@/hooks/use-maker-network-state";
import { useLightningAddressHandle } from "@/hooks/use-lightning-address-handle";
import { lightningAddressRowDescription } from "@/lib/lightning-address-display";
import {
  AppIcon,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Icon,
  InfoPanel,
  OptionSelector,
  PageHeader,
  ScrollArea,
  SettingsTile,
  BottomNav,
} from "kaleido-ui";
import { bottomNavItems } from "./shared/bottom-nav-items";
import { canOpenInTab, openInTab } from "@/lib/runtime/view-context";
import { getVersionLabel } from "@/lib/diagnostics";
import { Skeleton } from "@/components/shared/skeleton";

// Flat flag SVGs vendored from flag-icons (MIT) — see public/icons/flags/LICENSE.
const LANGUAGE_FLAGS: Record<string, string> = {
  en: "gb",
  es: "es",
  fr: "fr",
  de: "de",
  pt: "pt",
  ja: "jp",
  it: "it",
  ko: "kr",
  zh: "cn",
};

// Bitcoin display unit options for the inline picker in the App section,
// mirroring the Fiat Currency selector. Labels match the (removed) dedicated
// BitcoinUnits page so the displayed value is unchanged.
const BITCOIN_UNIT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "sats", label: "Sats" },
  { value: "BTC", label: "BTC" },
  { value: "btcOnly", label: "₿ only" },
];

export function Settings() {
  const { t } = useTranslation();
  const lightningAddressHandle = useLightningAddressHandle();
  const accounts = useWalletStore((state) => state.accounts);
  const { state: makerNetworkState, failed: makerNetworkFailed } = useMakerNetworkState(accounts);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const setLocked = useWalletStore((state) => state.setLocked);
  const resetWallet = useWalletStore((state) => state.resetWallet);
  const passkeyWallet = useWalletStore((state) => state.passkeyWallet);
  const bitcoinUnit = useWalletStore((state) => state.bitcoinUnit);
  const setBitcoinUnit = useWalletStore((state) => state.setBitcoinUnit);
  const currentCurrency = useWalletStore((state) => state.currentCurrency);
  const setCurrency = useWalletStore((state) => state.setCurrency);
  const appLanguage = useWalletStore((state) => state.appLanguage);
  const setAppLanguage = useWalletStore((state) => state.setAppLanguage);
  const swapEnvironment = useWalletStore((state) => state.swapEnvironment);
  const setSwapEnvironment = useWalletStore((state) => state.setSwapEnvironment);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false);
  const [selectorPanelHeights, setSelectorPanelHeights] = useState({
    bitcoinUnit: 0,
    fiat: 0,
    language: 0,
    swapNetwork: 0,
  });
  const selectorBottomSpacer = Math.max(
    selectorPanelHeights.bitcoinUnit,
    selectorPanelHeights.fiat,
    selectorPanelHeights.language,
    selectorPanelHeights.swapNetwork,
  );

  const showSwapNetwork = connectedSwapEnvironments(accounts, makerNetworkState).some(
    (env) => env !== "mainnet",
  );
  // The maker's answer can take over a second; hold the row's place when the
  // account networks already point to a test network.
  const swapNetworkExpected =
    makerNetworkState === null &&
    !makerNetworkFailed &&
    Object.entries(accounts).some(([id, account]) => {
      const env = account.connected ? accountSwapEnvironment(id, account.network) : null;
      return env !== null && env !== "mainnet";
    });

  const handleDisconnectWallet = async () => {
    setIsDisconnecting(true);
    try {
      await resetWallet();
      setShowDisconnectConfirm(false);
    } finally {
      setIsDisconnecting(false);
    }
  };

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Settings" />
      <ScrollArea
        className="flex-1"
        viewportAs="main"
        viewportClassName="space-y-4 px-4 pb-28 pt-3"
      >
        <AccountOverview />

        {/* Payments — the Lightning address is a payments feature (receive
            from any Lightning wallet), not a Nostr one, so it lives here on
            the main page rather than inside the Nostr hub. */}
        <div className="settings-tile-list settings-tile-list--truncate space-y-1.5">
          <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
            Payments
          </h2>
          <SettingsTile
            icon={
              <SettingsMainIcon>
                <AtSignIcon />
              </SettingsMainIcon>
            }
            title="Lightning Address"
            description={lightningAddressRowDescription(
              lightningAddressHandle,
              t("settings.accounts.lightningAddressDescription"),
            )}
            onClick={() => setCurrentView("settings-kaleidoswap-handle")}
          />
        </div>

        {/* Security — Change Password, Passkey Login, Backup Wallet and the
            lock-timeout picker now live inside the Security sub-page; this
            row just links there. Connected Apps stays here since it is about
            third-party app permissions rather than wallet security. */}
        <div className="settings-tile-list space-y-1.5">
          <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
            Security
          </h2>

          <SettingsTile
            icon={
              <SettingsMainIcon>
                <Icon name="link" />
              </SettingsMainIcon>
            }
            title="Connected Apps"
            onClick={() => setCurrentView("settings-connected-sites")}
          />

          <SettingsTile
            icon={
              <SettingsMainIcon>
                <Icon name="shield" />
              </SettingsMainIcon>
            }
            title="Security"
            description="Backup and recovery"
            onClick={() => setCurrentView("settings-security")}
          />
        </div>

        {/* App — Bitcoin Unit and Fiat Currency use inline one-line
            dropdowns (OptionSelector). */}
        <div className="settings-tile-list space-y-1.5">
          <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
            App
          </h2>

          <div className="flex items-center justify-between gap-2 rounded-xl bg-card px-3 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                <SettingsMainIcon>
                  <AppIcon name="bitcoin" />
                </SettingsMainIcon>
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-semibold text-foreground">Bitcoin Unit</span>
              </div>
            </div>
            <OptionSelector
              compact
              triggerAlign="center"
              label="Bitcoin Unit"
              value={bitcoinUnit}
              onChange={(v) => setBitcoinUnit(v as BitcoinUnit)}
              onOpenPanelHeightChange={(height) =>
                setSelectorPanelHeights((current) => ({ ...current, bitcoinUnit: height }))
              }
              options={BITCOIN_UNIT_OPTIONS.map((option) => ({
                id: option.value,
                label: option.label,
              }))}
            />
          </div>

          <div className="flex items-center justify-between gap-2 rounded-xl bg-card px-3 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                <SettingsMainIcon>
                  <Icon name="payments" />
                </SettingsMainIcon>
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-semibold text-foreground">Fiat Currency</span>
              </div>
            </div>
            <OptionSelector
              compact
              triggerAlign="center"
              label="Fiat Currency"
              value={currentCurrency}
              onChange={setCurrency}
              onOpenPanelHeightChange={(height) =>
                setSelectorPanelHeights((current) => ({ ...current, fiat: height }))
              }
              options={FIAT_CURRENCIES.map(({ code, symbol }) => ({
                id: code,
                label: code,
                icon: <span className="text-sm font-semibold text-muted-foreground">{symbol}</span>,
              }))}
            />
          </div>

          <div className="flex items-center justify-between gap-2 rounded-xl bg-card px-3 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                <Icon name="apps" className="size-5 shrink-0 text-primary" />
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-semibold text-foreground">Language</span>
              </div>
            </div>
            <OptionSelector
              compact
              triggerAlign="center"
              label="Language"
              value={appLanguage}
              onChange={(value) => void setAppLanguage(normalizeLanguage(value))}
              onOpenPanelHeightChange={(height) =>
                setSelectorPanelHeights((current) => ({ ...current, language: height }))
              }
              options={LANGUAGE_OPTIONS.map((option) => ({
                id: option.value,
                label: t(option.labelKey),
                icon: (
                  // 20×15 keeps the SVG's native 4:3 aspect — no object-cover
                  // crop, so no antialiased fringe reading as an outline.
                  <img
                    src={`/icons/flags/${LANGUAGE_FLAGS[option.value]}.svg`}
                    alt=""
                    className="h-[15px] w-5 rounded-[3px]"
                  />
                ),
              }))}
            />
          </div>

          {swapNetworkExpected && <Skeleton className="h-13 rounded-xl" tone="card" />}
          {showSwapNetwork && (
            <div
              className="flex items-center justify-between gap-2 rounded-xl bg-card px-3 py-2"
              data-testid="settings-swap-network"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                  <Icon name="swap_horiz" className="size-5 shrink-0 text-primary" />
                </div>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm font-semibold text-foreground">Swap Network</span>
                </div>
              </div>
              <OptionSelector
                compact
                triggerAlign="center"
                label="Swap Network"
                value={isSwapNetworkChoice(swapEnvironment) ? swapEnvironment : ""}
                onChange={(value) => setSwapEnvironment(value as SwapEnvironment)}
                onOpenPanelHeightChange={(height) =>
                  setSelectorPanelHeights((current) => ({ ...current, swapNetwork: height }))
                }
                options={SWAP_NETWORK_CHOICES.map((value) => ({
                  id: value,
                  label: SWAP_ENVIRONMENT_LABELS[value],
                }))}
              />
            </div>
          )}

          {canOpenInTab() && (
            <SettingsTile
              icon={<Icon name="open_in_new" className="size-5 shrink-0 text-primary" />}
              title="Open in Full Tab"
              onClick={() => void openInTab()}
            />
          )}

          <SettingsTile
            icon={
              <SettingsMainIcon>
                <Icon name="bug_report" />
              </SettingsMainIcon>
            }
            title="Send Feedback"
            onClick={() => setCurrentView("settings-send-feedback")}
          />

          <SettingsTile
            icon={
              <SettingsMainIcon>
                <AppIcon name="info" />
              </SettingsMainIcon>
            }
            title="About"
            description={`Version ${getVersionLabel()}`}
            onClick={() => setCurrentView("settings-about")}
          />
        </div>

        {/* Wallet session actions: lock keeps wallet stored; disconnect removes
            this wallet from the extension (after a backup warning) and returns
            to the initial Create / Import screen. */}
        <div className="space-y-2 pt-1">
          <Button
            variant="h2"
            size="default"
            onClick={() => setLocked(true)}
            className="flex min-h-11 w-full items-center justify-center gap-2 text-sm"
          >
            <AppIcon name="lock" className="size-5" />
            Lock Wallet
          </Button>
          <Button
            variant="danger-subtle"
            size="default"
            onClick={() => setShowDisconnectConfirm(true)}
            disabled={isDisconnecting}
            className="flex min-h-11 w-full items-center justify-center gap-2 text-sm"
          >
            <Icon
              name={isDisconnecting ? "autorenew" : "power_settings_new"}
              className={cn("text-icon-lg", isDisconnecting && "animate-spin")}
            />
            {isDisconnecting ? "Resetting..." : "Reset Wallet"}
          </Button>
        </div>
        {selectorBottomSpacer > 0 && <div aria-hidden style={{ height: selectorBottomSpacer }} />}
      </ScrollArea>

      <Dialog
        open={showDisconnectConfirm}
        onOpenChange={(open) => {
          if (!isDisconnecting) setShowDisconnectConfirm(open);
        }}
      >
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm">
          <DialogHeader className="text-center">
            <DialogTitle>Reset Wallet?</DialogTitle>
            <DialogDescription>
              This removes the current wallet from this extension and returns to the start screen to
              create or import a wallet.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <InfoPanel tone="warning" icon="warning">
              {passkeyWallet
                ? "Restore with the SAME passkey or your recovery phrase — creating a new passkey creates a different wallet. Back up your recovery phrase (and RGB backup if you hold RGB assets) before resetting."
                : "Back up your recovery phrase before resetting. If you hold RGB assets, make sure your RGB backup is also saved — without a backup, you will lose access to your funds."}
            </InfoPanel>

            <Button
              type="button"
              variant="h2"
              size="default"
              className="w-full"
              disabled={isDisconnecting}
              onClick={() => {
                setShowDisconnectConfirm(false);
                setCurrentView("settings-backup");
              }}
            >
              <Icon name="shield" className="text-icon-lg" />
              Back up wallet first
            </Button>

            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                className="flex-1"
                disabled={isDisconnecting}
                onClick={() => setShowDisconnectConfirm(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger-subtle"
                className="flex-1"
                disabled={isDisconnecting}
                onClick={() => void handleDisconnectWallet()}
              >
                {isDisconnecting ? "Resetting..." : "Reset Wallet"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <BottomNav
        activeView="settings"
        items={bottomNavItems}
        onChange={setCurrentView}
        className="[&>div]:justify-between [&>div]:px-2"
      />
      <div className="pointer-events-none fixed bottom-0 left-0 right-1 z-20 h-20 bg-gradient-to-t from-background to-transparent" />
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
