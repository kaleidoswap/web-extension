import { useRef, useState, type CSSProperties } from "react";
import { Icon } from "kaleido-ui";
import "./proposals.css";

const SHARDS = [
  { dx: "-46px", dy: "-30px", rot: "-140deg", color: "var(--fv-prism-purple)" },
  { dx: "44px", dy: "-34px", rot: "120deg", color: "var(--fv-prism-mint)" },
  { dx: "-52px", dy: "14px", rot: "-80deg", color: "var(--fv-prism-mint)" },
  { dx: "54px", dy: "10px", rot: "160deg", color: "var(--fv-prism-purple)" },
  { dx: "-22px", dy: "48px", rot: "-200deg", color: "var(--color-primary)" },
  { dx: "24px", dy: "46px", rot: "90deg", color: "var(--color-primary)" },
  { dx: "0px", dy: "-54px", rot: "60deg", color: "var(--color-primary)" },
];

/** "Received!" on the QR: the check draws itself and the mark's colours scatter. */
export function ReceivedProposal() {
  return (
    <div className="relative flex size-40 items-center justify-center rounded-2xl bg-background/80">
      <div className="flex flex-col items-center gap-2">
        <div className="relative flex size-14 items-center justify-center">
          <span className="fv-burst absolute inset-0 rounded-full border-2 border-primary" />
          {SHARDS.map((shard) => (
            <span
              key={shard.rot}
              className="proto-shard"
              style={
                {
                  background: shard.color,
                  "--dx": shard.dx,
                  "--dy": shard.dy,
                  "--rot": shard.rot,
                } as CSSProperties
              }
            />
          ))}
          <div className="fv-check-pop relative flex size-14 items-center justify-center rounded-full bg-primary text-background">
            <svg viewBox="0 0 24 24" fill="none" className="size-8" aria-hidden>
              <path
                d="M5 12.5 10 17.5 19 7.5"
                pathLength="1"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="proto-check"
              />
            </svg>
          </div>
        </div>
        <span className="text-sm font-bold text-primary">Received!</span>
      </div>
    </div>
  );
}

/** Press and hold to send: the ring fills while held and springs back on an early release. */
export function HoldToConfirmProposal() {
  const [holding, setHolding] = useState(false);
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const start = () => {
    setDone(false);
    setHolding(true);
    timer.current = window.setTimeout(() => {
      setHolding(false);
      setDone(true);
    }, 1100);
  };
  const cancel = () => {
    window.clearTimeout(timer.current);
    setHolding(false);
  };

  return (
    <button
      type="button"
      className="proto-hold relative flex size-24 items-center justify-center"
      data-holding={holding || undefined}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
    >
      <svg viewBox="0 0 100 100" fill="none" className="absolute inset-0 size-full -rotate-90">
        <circle cx="50" cy="50" r="46" stroke="currentColor" strokeOpacity="0.12" strokeWidth="4" />
        <circle
          cx="50"
          cy="50"
          r="46"
          pathLength="1"
          strokeWidth="4"
          strokeLinecap="round"
          className="proto-hold-ring stroke-primary"
        />
      </svg>
      <span className="proto-hold-core flex size-16 items-center justify-center rounded-full bg-primary text-primary-foreground">
        {done ? (
          <Icon name="check" className="fv-check-pop text-icon-xl" />
        ) : (
          <Icon name="arrow_upward" className="text-icon-xl" />
        )}
      </span>
    </button>
  );
}
