import { RgbUtxoManagement } from "@/components/rgb/RgbUtxoManagement";
import { useWalletStore } from "@/store/wallet-store";
import { useTranslation } from "react-i18next";
import { SettingsShell } from "./SettingsShell";

export function RgbUtxosPage() {
  const { t } = useTranslation();
  const goBack = useWalletStore((state) => state.goBack);

  return (
    <SettingsShell
      accountId="RGB"
      title={t("rgbUx.utxoTitle")}
      subtitle={t("rgbUx.utxoSubtitle")}
      onBack={() => goBack("settings-account-rgb")}
    >
      <section className="space-y-3">
        <RgbUtxoManagement />
      </section>
    </SettingsShell>
  );
}
