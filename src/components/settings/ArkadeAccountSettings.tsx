import { useEffect, useState } from "react";
import { chromeStorage } from "@/lib/runtime/chrome-storage";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  ARKADE_DELEGATOR_URLS,
  getDefaultArkadeServerUrl,
  resolveArkadeServerUrl,
} from "@/lib/config";
import {
  getAccountNetworkLabel,
  SUPPORTED_ACCOUNT_NETWORKS,
  wasNetworkRecentlyChanged,
} from "@/lib/wallet/networks";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import {
  AccountInfoGrid,
  AccountNotice,
  Button,
  Icon,
  InlineAction,
  SectionTitle,
  SwitchRow,
  ToneBadge,
  useToast,
} from "kaleido-ui";
import { confirmAction } from "@/lib/confirm-action";
import { useTranslation } from "react-i18next";
import { TurnOnAccountButton } from "./TurnOnAccountButton";
import { IssueAssetForm } from "./IssueAssetForm";
import { NetworkPicker } from "./NetworkSlider";
import { SettingsShell } from "./SettingsShell";

export function ArkadeAccountSettings() {
  const { accounts, updateAccountNetwork, setCurrentView, closeNetworkSettings, disconnect } =
    useWalletStore();
  const { t } = useTranslation();
  const { toast } = useToast();

  const handleDisconnect = async () => {
    if (
      await confirmAction("Disconnect Arkade? Your funds stay safe — you can reconnect anytime.")
    ) {
      await disconnect("ARKADE");
      toast({ title: "Disconnected", description: t("arkadeLive.reconnectsAtUnlock") });
    }
  };
  const [arkadeServerUrl, setArkadeServerUrl] = useState<string>(
    getDefaultArkadeServerUrl(accounts.ARKADE.network as "signet" | "mainnet"),
  );

  useEffect(() => {
    let cancelled = false;

    const loadArkadeServer = async () => {
      try {
        const stored = await chromeStorage.get<Record<string, unknown>>(
          STORAGE_KEYS.ARKADE_SERVER_URL,
        );
        const rawUrl = stored[STORAGE_KEYS.ARKADE_SERVER_URL];
        const fallback = getDefaultArkadeServerUrl(accounts.ARKADE.network as "signet" | "mainnet");
        const resolved = resolveArkadeServerUrl(
          accounts.ARKADE.network as "signet" | "mainnet",
          typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : fallback,
        );
        if (!cancelled) setArkadeServerUrl(resolved);
      } catch {
        if (!cancelled)
          setArkadeServerUrl(
            getDefaultArkadeServerUrl(accounts.ARKADE.network as "signet" | "mainnet"),
          );
      }
    };

    void loadArkadeServer();

    return () => {
      cancelled = true;
    };
  }, [accounts.ARKADE.network]);

  const [walletMode, setWalletMode] = useState<"static" | "hd" | null>(null);
  const [isSavingMode, setIsSavingMode] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const stored = await chromeStorage.get<Record<string, unknown>>(STORAGE_KEYS.PROTOCOLS);
        const protocols = stored[STORAGE_KEYS.PROTOCOLS] as
          Record<string, Record<string, unknown>> | undefined;
        const mode = protocols?.arkade?.walletMode === "hd" ? "hd" : "static";
        if (!cancelled) setWalletMode(mode);
      } catch {
        if (!cancelled) setWalletMode("static");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggleHd = async (enabled: boolean) => {
    const next = enabled ? "hd" : "static";
    const previous = walletMode;
    setWalletMode(next); // optimistic
    setIsSavingMode(true);
    try {
      const result = await backgroundApi.updateArkadeWalletMode(next);
      if (result.state) useWalletStore.getState().handleWalletStateChanged(result.state);
      toast({
        title: enabled ? t("arkadeLive.hdEnabled") : t("arkadeLive.staticRestored"),
        description: result.reconnected
          ? enabled
            ? t("arkadeLive.hdScanning")
            : t("arkadeLive.staticReconnected")
          : t("arkadeLive.savedNextConnect"),
      });
    } catch (err) {
      setWalletMode(previous); // revert on failure
      toast({
        title: t("arkadeLive.addressModeFailed"),
        description: err instanceof Error ? err.message : t("arkadeLive.pleaseTryAgain"),
        variant: "destructive",
      });
    } finally {
      setIsSavingMode(false);
    }
  };

  const arkadeNetwork = accounts.ARKADE.network === "mainnet" ? "mainnet" : "signet";
  const subtitle = t(
    accounts.ARKADE.connected ? "settings.accountConnected" : "settings.accountOffline",
    {
      network: getAccountNetworkLabel(accounts.ARKADE.network),
    },
  );

  return (
    <SettingsShell
      accountId="ARKADE"
      title="Arkade Settings"
      subtitle={subtitle}
      onBack={() => closeNetworkSettings("settings")}
    >
      <section className="space-y-3">
        <SectionTitle>Network</SectionTitle>
        <div data-testid="arkade-network-picker">
          <NetworkPicker
            account="ARKADE"
            networks={SUPPORTED_ACCOUNT_NETWORKS.ARKADE as readonly ("signet" | "mainnet")[]}
            current={arkadeNetwork}
            onSave={(network) => updateAccountNetwork("ARKADE", network)}
            details={(network) => (
              <AccountInfoGrid
                items={[
                  {
                    label: "Server",
                    value:
                      network === arkadeNetwork
                        ? arkadeServerUrl
                        : getDefaultArkadeServerUrl(network),
                  },
                  { label: "Delegator", value: ARKADE_DELEGATOR_URLS[network] },
                ]}
              />
            )}
          />
        </div>
        {wasNetworkRecentlyChanged(accounts.ARKADE.networkChangedAt) && (
          <AccountNotice tone="warning">{t("arkadeLive.networkChangedNotice")}</AccountNotice>
        )}
      </section>

      <section className="space-y-3">
        <SectionTitle>Addresses</SectionTitle>
        <SwitchRow
          label="Rotating addresses"
          description="A new address for every payment. Turn on to recover a wallet that used them."
          checked={walletMode === "hd"}
          disabled={isSavingMode || walletMode === null}
          onCheckedChange={handleToggleHd}
        />
      </section>

      {accounts.ARKADE.connected && (
        <section className="space-y-3">
          <SectionTitle>Assets</SectionTitle>
          <IssueAssetForm
            network="arkade"
            testId="arkade-settings-issue-asset"
            note={t("networkDashboard.issue.arkadeNote")}
            onIssue={async (params) => {
              const result = await backgroundApi.issueArkAsset(params);
              return { assetId: result.assetId };
            }}
          />
        </section>
      )}

      <section className="space-y-3">
        <SectionTitle>Account Actions</SectionTitle>
        <InlineAction
          title="VTXO management"
          description="Renewal and delegation"
          accent="purple"
          onClick={() => setCurrentView("settings-arkade")}
        />
        <InlineAction
          title="Arkade Intents"
          description="Lightning to and from Arkade"
          accent="purple"
          onClick={() => setCurrentView("settings-arkade-intents")}
        />
        {/* Leaving Arkade without the server's cooperation. Not built yet; listed
            so the escape hatch is visible where the other account actions are. */}
        <div
          aria-disabled="true"
          data-testid="arkade-unilateral-exit"
          className="flex w-full items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-3 py-3 opacity-70"
        >
          <div>
            <p className="text-sm font-semibold text-white">Unilateral exit</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Move your funds to Bitcoin without the Arkade server
            </p>
          </div>
          <span className="shrink-0 whitespace-nowrap">
            <ToneBadge tone="muted">Coming soon</ToneBadge>
          </span>
        </div>
        {!accounts.ARKADE.connected && <TurnOnAccountButton protocol="ARKADE" name="Arkade" />}
        {accounts.ARKADE.connected && (
          <Button
            variant="danger-subtle"
            onClick={handleDisconnect}
            className="flex w-full items-center justify-center gap-2"
          >
            <Icon name="power_settings_new" className="text-icon-lg" />
            Disconnect Arkade
          </Button>
        )}
      </section>
    </SettingsShell>
  );
}
