import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OptionSelector, useToast } from "kaleido-ui";

import { log } from "@/lib/log";
import type { WalletAccountId } from "@/lib/wallet/accounts";
import { useWalletStore } from "@/store/wallet-store";
import { siteWalletOptions } from "./site-wallet-options";

export function SiteWalletSelector() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const accounts = useWalletStore((state) => state.accounts);
  const activeNetwork = useWalletStore((state) => state.activeNetwork);
  const setActiveNetwork = useWalletStore((state) => state.setActiveNetwork);
  const [saving, setSaving] = useState(false);
  const options = siteWalletOptions(accounts);

  const handleChange = async (id: string) => {
    if (id === activeNetwork || saving) return;
    setSaving(true);
    try {
      await setActiveNetwork(id as WalletAccountId);
      toast({
        title: t("siteWallet.changed", { account: accounts[id as WalletAccountId].label }),
      });
    } catch (err) {
      log.error("Failed to change the wallet used by sites:", err);
      toast({
        title: t("siteWallet.failed"),
        description: (err as Error).message,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3" data-testid="site-wallet-selector">
      <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground px-1">
        {t("siteWallet.title")}
      </h2>
      <div className="rounded-2xl bg-card p-4 space-y-3">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("siteWallet.description")}
        </p>
        {options.length === 0 ? (
          <p className="text-sm text-foreground">{t("siteWallet.none")}</p>
        ) : (
          <OptionSelector
            compact
            label={t("siteWallet.label")}
            value={activeNetwork}
            options={options}
            onChange={(id) => void handleChange(id)}
          />
        )}
      </div>
    </section>
  );
}
