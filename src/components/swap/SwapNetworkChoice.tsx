import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, cn } from "kaleido-ui";
import { useTranslation } from "react-i18next";

import {
  SWAP_ENVIRONMENT_LABELS,
  SWAP_NETWORK_CHOICES,
  isSwapNetworkChoice,
  type SwapEnvironment,
  type SwapNetworkChoice,
} from "@/lib/swap/environments";

const ENVIRONMENT_DOT: Record<SwapEnvironment, string> = {
  mainnet: "bg-success",
  signet: "bg-warning",
  mutinynet: "bg-warning",
};

/** The swap network in the header: shows the current one and switches it in place. */
export function SwapNetworkSelect({
  environment,
  disabled = false,
  onChange,
}: {
  environment: SwapEnvironment;
  disabled?: boolean;
  onChange: (environment: SwapNetworkChoice) => void;
}) {
  const { t } = useTranslation();
  return (
    <Select
      value={environment}
      disabled={disabled}
      onValueChange={(value) => {
        if (isSwapNetworkChoice(value)) onChange(value);
      }}
    >
      <SelectTrigger
        compact
        aria-label={t("swapState.networkLabel", {
          network: SWAP_ENVIRONMENT_LABELS[environment],
        })}
        data-testid="swap-network-badge"
        className="h-7 rounded-full bg-white/[0.08] px-2.5 py-0 text-xxs font-bold uppercase tracking-widest text-white/60 hover:bg-white/[0.12] hover:text-white/85"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end" className="w-auto">
        {SWAP_NETWORK_CHOICES.map((choice) => (
          <SelectItem key={choice} value={choice}>
            <span className="flex items-center gap-1.5">
              <span aria-hidden className={cn("size-1.5 rounded-full", ENVIRONMENT_DOT[choice])} />
              {SWAP_ENVIRONMENT_LABELS[choice]}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
