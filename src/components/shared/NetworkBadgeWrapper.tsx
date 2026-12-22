import { NetworkBadge, cn, type NetworkBadgeProps } from "kaleido-ui";
import { OnchainIcon } from "./OnchainIcon";
import { LightningBoltIcon } from "./LightningBoltIcon";

/**
 * Networks the extension renders with a local currentColor glyph instead of the
 * kaleido-ui NetworkBadge: "L1", which isn't a kaleido-ui asset, and "LN", whose
 * asset bakes in its own circle and so cannot sit inside a chip.
 * "Liquid" goes through NetworkBadge (it bundles the official logo via
 * protocolIcons + the network-liquid color tokens), so no custom chip is needed.
 */
const CUSTOM_CHIPS = {
  L1: {
    Icon: OnchainIcon,
    chipVar: "--color-network-bitcoin-chip",
    textVar: "--color-network-bitcoin-text",
    label: "L1",
    iconClass: undefined,
  },
  LN: {
    Icon: LightningBoltIcon,
    chipVar: "--color-network-lightning-chip",
    textVar: "--color-network-lightning-text",
    label: "LN",
    // White rather than the network-lightning text token: that token is a pale
    // yellow, and on the dark olive chip it reads as a dimmed glyph beside
    // Spark's and Arkade's solid white ones. The bolt is the mark itself.
    iconClass: "text-white",
  },
} as const;

export function NetworkBadgeWrapper(props: NetworkBadgeProps) {
  const { network, showLabel, children, size = "md", className, iconClassName } = props;

  const custom = CUSTOM_CHIPS[network as keyof typeof CUSTOM_CHIPS];
  if (custom) {
    const { Icon, chipVar, textVar, label, iconClass } = custom;
    const chipSize = size === "sm" ? "size-6" : size === "lg" ? "size-14" : "size-8";
    const iconSize =
      size === "sm" ? "text-icon-xs" : size === "lg" ? "text-icon-2xl" : "text-icon-sm";
    const content = children ?? (showLabel ? label : null);
    const chipStyle = {
      backgroundColor: `var(${chipVar})`,
      color: `var(${textVar})`,
    };

    if (!content) {
      return (
        <span
          className={cn(
            "flex items-center justify-center rounded-full shadow-inner",
            chipSize,
            className,
          )}
          style={chipStyle}
        >
          <Icon className={cn(iconSize, iconClass, iconClassName)} />
        </span>
      );
    }

    return (
      <span
        className={cn(
          "flex w-max items-center justify-center gap-1 rounded-full font-bold shadow-inner",
          size === "sm"
            ? "px-2 py-1 text-xxs"
            : size === "lg"
              ? "gap-2 px-4 py-3 text-sm"
              : "px-2.5 py-1 text-xs",
          className,
        )}
        style={chipStyle}
      >
        <Icon className={cn(iconSize, iconClass, iconClassName)} />
        {content}
      </span>
    );
  }

  return <NetworkBadge {...props} />;
}
