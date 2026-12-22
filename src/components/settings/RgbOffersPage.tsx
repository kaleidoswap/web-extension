import { RgbInstantOffers } from "@/components/rgb/RgbInstantOffers";
import { useWalletStore } from "@/store/wallet-store";
import { useTranslation } from "react-i18next";
import { SettingsShell } from "./SettingsShell";

export function RgbOffersPage() {
  const { t } = useTranslation();
  const goBack = useWalletStore((state) => state.goBack);

  return (
    <SettingsShell
      accountId="RGB"
      title={t("instantOffers.title")}
      subtitle={t("instantOffers.subtitle")}
      onBack={() => goBack("settings-account-rgb")}
    >
      <section className="space-y-3">
        <RgbInstantOffers />
      </section>
    </SettingsShell>
  );
}
