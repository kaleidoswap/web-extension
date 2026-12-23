import { useId } from "react";
import { KaleidoswapMark, cn, kaleidoswapMarkArtwork } from "kaleido-ui";

export interface KaleidoPrismProps {
  /** `busy` pulses the mark while the wallet works on something. */
  state?: "idle" | "busy";
  className?: string;
}

/**
 * The official `KaleidoswapMark` with motion layered on top: its five facets
 * assemble on mount, then a glint clipped to the mark crosses it now and then.
 * The geometry comes from kaleido-ui untouched.
 */
export function KaleidoPrism({ state = "idle", className }: KaleidoPrismProps) {
  const uid = useId().replace(/:/g, "");
  const clipId = `kp-clip-${uid}`;
  const sheenId = `kp-sheen-${uid}`;

  return (
    <div
      className={cn("kp relative inline-flex items-center justify-center", className)}
      data-state={state}
      aria-hidden
    >
      <KaleidoswapMark title="" className="kp-mark size-full" />
      <svg
        viewBox={kaleidoswapMarkArtwork.viewBox}
        fill="none"
        className="pointer-events-none absolute inset-0 size-full text-white"
      >
        <defs>
          <clipPath id={clipId}>
            {kaleidoswapMarkArtwork.paths.map((path) => (
              <path key={path.d} d={path.d} />
            ))}
          </clipPath>
          <linearGradient id={sheenId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="currentColor" stopOpacity="0" />
            <stop offset="0.5" stopColor="currentColor" stopOpacity="0.6" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          <rect
            className="kp-glint"
            x="-170"
            y="-60"
            width="150"
            height="540"
            fill={`url(#${sheenId})`}
          />
        </g>
      </svg>
    </div>
  );
}
