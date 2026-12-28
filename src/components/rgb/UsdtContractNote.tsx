import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CopyIcon } from "kaleido-ui";

/** Says an invoice takes USDT only, with the contract ID to check it against. */
export function UsdtContractNote({ contractId }: { contractId: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div
      data-testid="usdt-contract-note"
      className="space-y-1 rounded-xl bg-white/5 p-3 text-left text-xs"
    >
      <p className="text-white/80">{t("usdtHome.onlyUsdt")}</p>
      <button
        type="button"
        aria-label={t("usdtHome.copyContractId")}
        title={contractId}
        onClick={() =>
          void navigator.clipboard?.writeText(contractId).then(
            () => setCopied(true),
            () => {},
          )
        }
        className="flex w-full items-center gap-2 rounded text-left text-white/60 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
      >
        <span className="shrink-0">{t("usdtHome.expectedContract")}</span>
        <span className="min-w-0 flex-1 truncate font-mono">
          {`${contractId.slice(0, 12)}…${contractId.slice(-8)}`}
        </span>
        <CopyIcon copied={copied} />
      </button>
    </div>
  );
}
