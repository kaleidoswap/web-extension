import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, useToast } from "kaleido-ui";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { useWalletStore } from "@/store/wallet-store";

/** Connects Spark or Arkade now and on every unlock (undoes a turn-off). */
export function TurnOnAccountButton({
  protocol,
  name,
}: {
  protocol: "SPARK" | "ARKADE";
  name: string;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const handleWalletStateChanged = useWalletStore((s) => s.handleWalletStateChanged);
  const [busy, setBusy] = useState(false);

  const turnOn = async () => {
    setBusy(true);
    try {
      const result = await backgroundApi.enableAccount(protocol);
      if (result.state) handleWalletStateChanged(result.state);
    } catch (error) {
      toast({
        title: t("settings.turnOnAccountFailed", { name }),
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      data-testid={`turn-on-${protocol.toLowerCase()}`}
      onClick={() => void turnOn()}
      disabled={busy}
      className="flex w-full items-center justify-center gap-2"
    >
      <Icon name="power_settings_new" className="text-icon-lg" />
      {t("settings.turnOnAccount", { name })}
    </Button>
  );
}
