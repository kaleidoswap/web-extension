import { cn } from "kaleido-ui";

/**
 * "@" glyph, for the Lightning-address row.
 *
 * Local rather than `Icon name="alternate_email"` because kaleido-ui's Material
 * Symbols registry is a closed map and has no at-sign — adding one would mean a
 * library release for a single glyph. Same currentColor/1em contract as
 * [[OnchainIcon]] so it drops into an icon slot unchanged.
 */
interface AtSignIconProps {
  className?: string;
}

export function AtSignIcon({ className }: AtSignIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      width="1em"
      height="1em"
      className={cn("inline-block shrink-0", className)}
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94" />
    </svg>
  );
}
