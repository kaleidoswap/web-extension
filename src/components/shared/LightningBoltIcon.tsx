import { cn } from "kaleido-ui";

interface LightningBoltIconProps {
  className?: string;
}

/**
 * The bolt alone, in currentColor.
 *
 * kaleido-ui's `LightningNetworkIcon` points at `/icons/lightning/lightning.svg`,
 * which draws its own filled circle behind the bolt. That made it a complete
 * badge rather than a glyph, so the extension had to render it full-bleed with
 * the surrounding chip switched off — leaving Lightning as the one network whose
 * artwork filled the whole 24px while every other badge sat a ~14px glyph inside
 * a chip. Same bounding box, visibly heavier mark.
 *
 * This is the glyph on its own, so Lightning goes through the same chip as the
 * rest (compare Spark, whose asset is likewise a bare white asterisk).
 */
export function LightningBoltIcon({ className }: LightningBoltIconProps) {
  return (
    <svg
      viewBox="0 0 180 180"
      fill="currentColor"
      aria-hidden
      width="1em"
      height="1em"
      className={cn("inline-block shrink-0", className)}
    >
      <path d="M103.5 23L42 97H81L69.5 157L138 74H96L103.5 23Z" />
    </svg>
  );
}
