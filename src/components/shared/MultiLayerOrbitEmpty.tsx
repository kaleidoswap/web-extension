import type { CSSProperties } from "react";
import { cn } from "kaleido-ui";
import { KaleidoPrism } from "./KaleidoPrism";

const LAYERS = [
  {
    src: "/icons/bitcoin/bitcoin-logo.svg",
    alt: "Bitcoin",
    pos: "-left-1 top-1",
    delay: "0s",
  },
  {
    src: "/icons/lightning/lightning.svg",
    alt: "Lightning",
    pos: "-right-1 top-1",
    delay: "0.4s",
  },
  {
    src: "/icons/spark/Asterisk/Spark Asterisk White.svg",
    alt: "Spark",
    pos: "-left-4 bottom-2",
    delay: "0.8s",
  },
  {
    src: "/icons/rgb/rgb-protocol.webp",
    alt: "RGB",
    pos: "-right-4 bottom-2",
    delay: "1.2s",
  },
  {
    src: "/icons/arkade/arkade-icon.svg",
    alt: "Arkade",
    pos: "left-1/2 -top-3 -translate-x-1/2",
    delay: "1.6s",
    round: true,
  },
] as const;

/**
 * On-brand empty-state visual composed strictly from the official KaleidoSwap
 * 14-facet K-mark and official protocol icons floating gently around it.
 */
export function MultiLayerOrbitEmpty({ className }: { className?: string }) {
  return (
    <div
      className={cn("relative mx-auto flex size-24 items-center justify-center", className)}
      aria-hidden
    >
      <div className="flex size-12 items-center justify-center rounded-2xl border border-white/10 bg-card shadow-sm">
        <KaleidoPrism className="size-7" />
      </div>

      {LAYERS.map((layer) => (
        <div
          key={layer.alt}
          className={cn(
            "fv-float absolute flex size-7 items-center justify-center rounded-full border border-white/10 bg-background/90 shadow-sm",
            layer.pos,
          )}
          style={{ "--fv-delay": layer.delay } as CSSProperties}
        >
          <img
            src={layer.src}
            alt={layer.alt}
            className={cn(
              "size-4 object-contain",
              "round" in layer && layer.round && "rounded-full",
            )}
            draggable={false}
          />
        </div>
      ))}
    </div>
  );
}
