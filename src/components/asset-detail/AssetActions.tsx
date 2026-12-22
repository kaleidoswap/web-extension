import { useTranslation } from "react-i18next";
import { ActionTile, Icon } from "kaleido-ui";

interface AssetActionsProps {
  canSwap: boolean;
  onDeposit: () => void;
  onSwap: () => void;
  onWithdraw: () => void;
}

/** Receive / Swap / Send action tiles for the asset detail screen. */
export function AssetActions({ canSwap, onDeposit, onSwap, onWithdraw }: AssetActionsProps) {
  const { t } = useTranslation();
  return (
    <div className={`grid ${canSwap ? "grid-cols-3" : "grid-cols-2"} gap-2.5 mt-4`}>
      <ActionTile
        icon={<Icon name="call_received" className="text-icon-xl" />}
        label={t("walletUx.receive")}
        onClick={onDeposit}
      />
      {canSwap && (
        <ActionTile
          icon={<Icon name="swap_horiz" className="text-icon-xl" />}
          label="Swap"
          onClick={onSwap}
        />
      )}
      <ActionTile
        icon={<Icon name="arrow_outward" className="text-icon-xl" />}
        label={t("walletUx.send")}
        onClick={onWithdraw}
      />
    </div>
  );
}
