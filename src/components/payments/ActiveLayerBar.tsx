/**
 * Active layer pill. Names the layer a payment actually uses (header, review,
 * dApp approval). There is no upfront picker: the destination chooses it.
 */

import { useTranslation } from "react-i18next";
import {
  ArkadeNetworkIcon,
  cn,
  LightningNetworkIcon,
  SparkNetworkIcon,
  ToneBadge,
} from "kaleido-ui";

export type SendLayer = "SPARK" | "ARKADE" | "LIGHTNING";

const LAYER_META: Record<SendLayer, { labelKey: string; Icon: typeof SparkNetworkIcon }> = {
  SPARK: { labelKey: "paymentsUx.layerSpark", Icon: SparkNetworkIcon },
  ARKADE: { labelKey: "paymentsUx.layerArkade", Icon: ArkadeNetworkIcon },
  LIGHTNING: { labelKey: "paymentsUx.layerLightning", Icon: LightningNetworkIcon },
};

export function ActiveLayerPill({
  layer,
  networkLabel,
  className,
}: {
  layer: SendLayer;
  networkLabel?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const meta = LAYER_META[layer];
  const Icon = meta.Icon;
  const label = networkLabel ? `${t(meta.labelKey)} · ${networkLabel}` : t(meta.labelKey);
  return (
    <span data-testid="active-layer-pill" className={cn("inline-flex", className)}>
      <ToneBadge tone={layer === "LIGHTNING" ? "warning" : layer === "ARKADE" ? "info" : "muted"}>
        <span className="inline-flex items-center gap-1">
          <Icon className="h-3 w-3" />
          {label}
        </span>
      </ToneBadge>
    </span>
  );
}
