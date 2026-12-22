import { cn } from "kaleido-ui";

interface BarkIconProps {
  className?: string;
}

/**
 * Bark's mark, as published by Second (second.tech/images/ark-logo.svg).
 * Inlined rather than packaged as an `<img>` like LiquidIcon: the mark is a
 * single black glyph on Second's white site, so it only reads on the wallet's
 * dark surfaces if it can take the caller's accent — which an `<img>` cannot
 * do. The path is verbatim; only the fill is `currentColor`.
 */
export function BarkIcon({ className }: BarkIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 364 321"
      fill="none"
      aria-hidden="true"
      className={cn("inline-block shrink-0", className)}
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M200.456 10.875c-8.4-14.5-29.4-14.5-37.7 0l-159.8 276.7c-8.4 14.5 2.1 32.7 18.9 32.7h319.5c16.8 0 27.3-18.2 18.9-32.7zm-144.5 254.6c-5.1 9.1 3.7 19.7 13.5 16.4l134.8-45.3c6.8-2.3 9.8-10.2 6.2-16.5l-55.3-95.8c-4.4-7.6-15.4-7.6-19.7.1z"
      />
    </svg>
  );
}
