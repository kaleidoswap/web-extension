import { cn } from "kaleido-ui";

interface LiquidIconProps {
  className?: string;
}

/**
 * Liquid Network mark — the official logo, served from the extension's packaged
 * icons (public/icons/liquid/logo-liquid.svg). Matches kaleido-ui's
 * LiquidNetworkIcon so every Liquid surface shows the same canonical mark.
 * Callers control size via `className` (e.g. `size-5`); the logo carries its own
 * brand colors, so an accent text color passed in is a harmless no-op.
 */
export function LiquidIcon({ className }: LiquidIconProps) {
  return (
    <img
      src="/icons/liquid/logo-liquid.svg"
      alt="Liquid"
      className={cn("inline-block shrink-0 object-contain", className)}
    />
  );
}
