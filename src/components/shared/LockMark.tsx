import type { Ref } from "react";
import { KaleidoPrism } from "./KaleidoPrism";

export interface LockMarkProps {
  /** Runs the orbiting border while a password or passkey is being checked. */
  busy?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/**
 * The lock screen's logo tile. Everything that moves while `busy` is a
 * transform or opacity on an HTML element, so it keeps running on the
 * compositor while Argon2 holds the popup's main thread.
 */
export function LockMark({ busy = false, ref }: LockMarkProps) {
  return (
    <div className="relative">
      <div
        className="lock-glow pointer-events-none absolute left-1/2 top-1/2 size-32 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/30 blur-3xl"
        data-busy={busy || undefined}
      />
      <div
        ref={ref}
        className="lock-tile relative size-20 rounded-3xl"
        data-busy={busy || undefined}
      >
        <span className="lock-tile-orbit" aria-hidden />
        <div className="relative flex size-full items-center justify-center overflow-hidden rounded-3xl bg-card shadow-sm">
          <KaleidoPrism className="size-12" state={busy ? "busy" : "idle"} />
        </div>
      </div>
    </div>
  );
}
