import {
  getAccountNetworkLabel,
  wasNetworkRecentlyChanged,
  SUPPORTED_ACCOUNT_NETWORKS,
} from "@/lib/wallet/networks";
import { useState } from "react";
import { useWalletStore } from "@/store/wallet-store";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { AccountNotice, Button, Icon, InlineAction, SectionTitle, useToast } from "kaleido-ui";
import { confirmAction } from "@/lib/confirm-action";
import { useTranslation } from "react-i18next";
import { TurnOnAccountButton } from "./TurnOnAccountButton";
import { useLightningAddressHandle } from "@/hooks/use-lightning-address-handle";
import { NetworkPicker } from "./NetworkSlider";
import { SettingsShell } from "./SettingsShell";

export function SparkAccountSettings() {
  const { accounts, updateAccountNetwork, closeNetworkSettings, disconnect, setCurrentView } =
    useWalletStore();
  const { handle } = useLightningAddressHandle();
  const { toast } = useToast();
  const { t } = useTranslation();

  const subtitle = t(
    accounts.SPARK.connected ? "settings.accountConnected" : "settings.accountOffline",
    {
      network: getAccountNetworkLabel(accounts.SPARK.network),
    },
  );

  const [checkingDeposits, setCheckingDeposits] = useState(false);
  // Claims Bitcoin sent to the Spark deposit addresses that Spark has not
  // picked up on its own.
  const checkDeposits = async () => {
    setCheckingDeposits(true);
    try {
      const result = await backgroundApi.sparkSweepL1Deposits();
      toast({
        title:
          result.claimedTxids.length > 0
            ? t("networkDashboard.spark.depositsClaimed", { count: result.claimedTxids.length })
            : t("networkDashboard.spark.depositsChecked", { count: result.addressesChecked }),
        description: result.errors[0],
      });
    } catch (err) {
      toast({
        title: t("networkDashboard.loadFailed"),
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setCheckingDeposits(false);
    }
  };

  const handleDisconnect = async () => {
    if (
      await confirmAction("Disconnect Spark? Your funds stay safe — you can reconnect anytime.")
    ) {
      await disconnect("SPARK");
      toast({ title: "Disconnected", description: "Spark account disconnected." });
    }
  };

  return (
    <SettingsShell
      accountId="SPARK"
      title="Spark Settings"
      subtitle={subtitle}
      onBack={() => closeNetworkSettings("settings")}
    >
      <section className="space-y-3">
        <SectionTitle>Network</SectionTitle>
        <div data-testid="spark-network-picker">
          <NetworkPicker
            account="SPARK"
            networks={SUPPORTED_ACCOUNT_NETWORKS.SPARK}
            current={accounts.SPARK.network}
            onSave={(network) => updateAccountNetwork("SPARK", network)}
          />
        </div>
        {wasNetworkRecentlyChanged(accounts.SPARK.networkChangedAt) && (
          <AccountNotice tone="warning">
            Network changed recently. Check that your Spark assets match it.
          </AccountNotice>
        )}
      </section>

      <section className="space-y-3">
        <SectionTitle>Account Actions</SectionTitle>
        {/* The Lightning address pays into this account's Spark address. */}
        <InlineAction
          title="Lightning Address"
          description={handle ? handle.lightningAddress : "Claim name@kaleidoswap.me"}
          accent="blue"
          onClick={() => setCurrentView("settings-kaleidoswap-handle")}
        />
        {accounts.SPARK.connected && (
          <Button
            type="button"
            variant="outline"
            data-testid="spark-settings-check-deposits"
            disabled={checkingDeposits}
            onClick={() => void checkDeposits()}
            className="flex w-full items-center justify-center gap-2"
          >
            <Icon name="download" size="sm" />
            {checkingDeposits ? t("common.processing") : t("networkDashboard.spark.checkDeposits")}
          </Button>
        )}
        {!accounts.SPARK.connected && <TurnOnAccountButton protocol="SPARK" name="Spark" />}
        {accounts.SPARK.connected && (
          <Button
            variant="danger-subtle"
            onClick={handleDisconnect}
            className="flex w-full items-center justify-center gap-2"
          >
            <Icon name="power_settings_new" className="text-icon-lg" />
            Disconnect Spark
          </Button>
        )}
      </section>
    </SettingsShell>
  );
}
