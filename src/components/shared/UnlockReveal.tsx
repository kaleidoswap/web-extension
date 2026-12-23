import { useState } from "react";
import { KaleidoswapMark } from "kaleido-ui";
import { armedUnlockRevealOrigin } from "./motion";

/**
 * Carries the lock tile over the first frames of the unlocked view: the tile
 * opens up and a veil lifts off the wallet underneath. Purely visual, so the
 * unlock itself never waits on it.
 */
export function UnlockReveal() {
  const [origin, setOrigin] = useState(armedUnlockRevealOrigin);
  if (!origin) return null;

  return (
    <div
      aria-hidden
      className="unlock-reveal pointer-events-none fixed inset-0 z-50"
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setOrigin(null);
      }}
    >
      <div className="unlock-reveal-veil absolute inset-0 bg-background">
        <div className="absolute inset-0 bg-page-radial" />
      </div>
      <div
        className="absolute"
        style={{ top: origin.top, left: origin.left, width: origin.size, height: origin.size }}
      >
        <span className="unlock-reveal-ring absolute inset-0 rounded-3xl border-2 border-primary" />
        <div className="unlock-reveal-tile flex size-full items-center justify-center rounded-3xl bg-card shadow-sm">
          <KaleidoswapMark title="" className="size-3/5" />
        </div>
      </div>
    </div>
  );
}
