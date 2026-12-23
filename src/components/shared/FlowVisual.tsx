import { useId, type CSSProperties } from "react";
import { Icon, cn } from "kaleido-ui";

export type FlowVisualKind = "spark" | "rgb" | "swap" | "bridge" | "arkade" | "liquid" | "onchain";

export type FlowVisualState = "active" | "done";

export interface FlowVisualProps {
  kind: FlowVisualKind;
  state?: FlowVisualState;
  /** Source protocol/chain for swap or bridge (e.g. 'btc', 'spark', 'ethereum'). */
  fromNetwork?: string;
  /** Destination protocol/chain for swap or bridge (e.g. 'rgb', 'spark'). */
  toNetwork?: string;
  /** Optional explicit image URL for source icon (overrides fromNetwork lookup). */
  fromIconUrl?: string;
  /** Optional explicit image URL for destination icon (overrides toNetwork lookup). */
  toIconUrl?: string;
  /** Stage size in px (default 116). */
  size?: number;
  className?: string;
}

const PROTOCOL_ICON_MAP: Record<string, string> = {
  rgb: "/icons/rgb/rgb-protocol.webp",
  "rgb-ln": "/icons/rgb/rgb-protocol.webp",
  rgb_l1: "/icons/rgb/rgb-protocol.webp",
  spark: "/icons/spark/Asterisk/Spark Asterisk White.svg",
  lightning: "/icons/lightning/lightning.svg",
  ln: "/icons/lightning/lightning.svg",
  arkade: "/icons/arkade/arkade-icon.svg",
  liquid: "/icons/liquid/logo-liquid.svg",
  "l-btc": "/icons/bitcoin/bitcoin-logo.svg",
  bitcoin: "/icons/bitcoin/bitcoin-logo.svg",
  btc: "/icons/bitcoin/bitcoin-logo.svg",
  onchain: "/icons/bitcoin/bitcoin-logo.svg",
  nostr: "/icons/nostr-icon.svg",
};

const CRYPTO_PNG_NAMES = new Set([
  "arbitrum",
  "avalanche",
  "base",
  "bitcoin",
  "bnb",
  "btc",
  "dai",
  "eth",
  "ethereum",
  "hypercore",
  "hyperevm",
  "lightning",
  "litecoin",
  "monad",
  "optimism",
  "plasma",
  "polygon",
  "sol",
  "solana",
  "spark",
  "tempo",
  "ton",
  "tron",
  "trx",
  "usdb",
  "usdc",
  "usdce",
  "usde",
  "usdt",
  "wbtc",
  "xrp",
  "zcash",
]);

function resolveNetworkIcon(network?: string, explicitUrl?: string): string {
  if (explicitUrl) return explicitUrl;
  const key = (network ?? "btc").trim().toLowerCase();
  if (PROTOCOL_ICON_MAP[key]) return PROTOCOL_ICON_MAP[key];
  if (CRYPTO_PNG_NAMES.has(key)) return `/icons/crypto/${key}.png`;
  return "/icons/bitcoin/bitcoin-logo.svg";
}

function ProtocolImg({
  network,
  explicitUrl,
  alt,
  className,
  size,
}: {
  network?: string;
  explicitUrl?: string;
  alt: string;
  className?: string;
  size?: number;
}) {
  const src = resolveNetworkIcon(network, explicitUrl);
  return (
    <img
      src={src}
      alt={alt}
      style={size ? { width: size, height: size } : undefined}
      className={cn("select-none object-contain", className)}
      draggable={false}
    />
  );
}

type RingKind = Exclude<FlowVisualKind, "swap" | "bridge">;

interface RingSpec {
  radius: number;
  color: string;
  dash: string;
  dot: string;
  /** Seconds per turn; a negative value turns counter-clockwise. */
  turn: number;
  width?: number;
}

interface RingVisual {
  noun: string;
  activeLabel?: string;
  protocol: string;
  iconClassName: string;
  chipBorder: string;
  ripples: string[];
  rings: RingSpec[];
  badge?: string;
}

const RING_VISUALS: Record<RingKind, RingVisual> = {
  spark: {
    noun: "Payment",
    protocol: "spark",
    iconClassName: "size-8",
    chipBorder: "border-info/45",
    ripples: ["border-warning/65"],
    rings: [
      {
        radius: 56,
        color: "var(--fv-spark-amber)",
        dash: "26 16 8 16",
        dot: "var(--fv-spark-gold)",
        turn: 4.2,
      },
    ],
    badge: "lightning",
  },
  rgb: {
    noun: "RGB transfer",
    protocol: "rgb",
    iconClassName: "size-9",
    chipBorder: "border-secondary/45",
    ripples: [],
    rings: [
      {
        radius: 62,
        color: "var(--fv-rgb-magenta)",
        dash: "30 56",
        dot: "var(--fv-rgb-magenta)",
        turn: 4.2,
      },
      {
        radius: 51,
        color: "var(--fv-rgb-emerald)",
        dash: "26 48",
        dot: "var(--fv-rgb-emerald)",
        turn: -5.8,
      },
      {
        radius: 41,
        color: "var(--fv-rgb-cyan)",
        dash: "20 38",
        dot: "var(--fv-rgb-cyan)",
        turn: 9,
        width: 1.8,
      },
    ],
  },
  arkade: {
    noun: "Arkade transfer",
    activeLabel: "Arkade round in progress",
    protocol: "arkade",
    iconClassName: "size-8 rounded-full",
    chipBorder: "border-secondary/50",
    ripples: ["border-secondary/60", "border-primary/50"],
    rings: [
      {
        radius: 56,
        color: "var(--fv-arkade-violet)",
        dash: "34 14 10 14",
        dot: "var(--fv-prism-mint)",
        turn: 4.2,
      },
    ],
  },
  liquid: {
    noun: "Liquid transfer",
    protocol: "liquid",
    iconClassName: "size-8 rounded-full",
    chipBorder: "border-info/45",
    ripples: ["border-info/55"],
    rings: [
      {
        radius: 54,
        color: "var(--fv-liquid-teal)",
        dash: "40 24",
        dot: "var(--fv-rgb-cyan)",
        turn: -5.8,
        width: 2.2,
      },
    ],
  },
  onchain: {
    noun: "Bitcoin transfer",
    protocol: "bitcoin",
    iconClassName: "size-9",
    chipBorder: "border-warning/50",
    ripples: [],
    rings: [
      {
        radius: 56,
        color: "var(--fv-btc-orange)",
        dash: "16 10",
        dot: "var(--fv-btc-orange)",
        turn: 4.2,
      },
    ],
  },
};

const BRIDGE_ARC = "M 36 72 Q 100 14 164 72";
const BRIDGE_PARTICLES = [
  { radius: 5, color: "var(--fv-rgb-cyan)", delay: "0s", opacity: 1 },
  { radius: 3.4, color: "var(--fv-rgb-emerald)", delay: "0.14s", opacity: 0.75 },
  { radius: 2.2, color: "var(--fv-rgb-emerald)", delay: "0.28s", opacity: 0.5 },
];

function cssVars(vars: Record<string, string | number>): CSSProperties {
  return vars as CSSProperties;
}

function DoneCheck({ className, delay }: { className?: string; delay?: string }) {
  return (
    <div
      className={cn(
        "fv-check-pop flex items-center justify-center rounded-full border-2 border-background bg-primary text-primary-foreground shadow-sm",
        className,
      )}
      style={delay ? cssVars({ "--fv-delay": delay }) : undefined}
    >
      <Icon name="check" className="text-icon-sm font-bold" />
    </div>
  );
}

function RingStage({
  kind,
  isDone,
  size,
  className,
}: {
  kind: RingKind;
  isDone: boolean;
  size: number;
  className?: string;
}) {
  const visual = RING_VISUALS[kind];
  const rippleSize = size * 0.58;

  return (
    <div
      role="img"
      aria-label={
        isDone ? `${visual.noun} completed` : (visual.activeLabel ?? `${visual.noun} in progress`)
      }
      data-fv-state={isDone ? "done" : "active"}
      style={{ width: size, height: size }}
      className={cn("relative mx-auto flex items-center justify-center", className)}
    >
      {!isDone &&
        visual.ripples.map((border, index) => (
          <span
            key={border}
            className={cn("fv-ripple pointer-events-none absolute rounded-full border-2", border)}
            style={{
              width: rippleSize,
              height: rippleSize,
              ...cssVars({ "--fv-delay": `${index}s` }),
            }}
          />
        ))}

      {visual.rings.map((ring) => (
        <svg
          key={ring.radius}
          viewBox="0 0 140 140"
          fill="none"
          className="fv-ring pointer-events-none absolute inset-0 size-full"
          style={{
            animationDirection: ring.turn < 0 ? "reverse" : undefined,
            ...cssVars({ "--fv-spin": `${Math.abs(ring.turn)}s` }),
          }}
          aria-hidden
        >
          <circle
            cx="70"
            cy="70"
            r={ring.radius}
            stroke={ring.color}
            strokeOpacity="0.6"
            strokeWidth={ring.width ?? 2}
            strokeDasharray={ring.dash}
            strokeLinecap="round"
          />
          <circle cx="70" cy={70 - ring.radius} r="3.2" fill={ring.dot} />
        </svg>
      ))}

      {isDone && (
        <span className="fv-burst pointer-events-none absolute size-16 rounded-full border-2 border-primary" />
      )}

      <div
        className={cn(
          "relative flex size-16 items-center justify-center rounded-full border bg-card shadow-sm",
          !isDone && "fv-float",
          visual.chipBorder,
        )}
      >
        <ProtocolImg network={visual.protocol} alt={visual.noun} className={visual.iconClassName} />
        {visual.badge && (
          <div className="absolute -bottom-0.5 -right-0.5 flex size-6 items-center justify-center rounded-full border border-warning bg-background">
            <ProtocolImg network={visual.badge} alt={visual.badge} className="size-3.5" />
          </div>
        )}
        {isDone && <DoneCheck className="absolute -right-1 -top-1 size-6" />}
      </div>
    </div>
  );
}

function SwapToken({
  phase,
  isDone,
  size,
  borderClassName,
  children,
}: {
  phase: 0 | -1;
  isDone: boolean;
  size: number;
  borderClassName: string;
  children: React.ReactNode;
}) {
  const token = (
    <div
      style={{ width: size, height: size }}
      className={cn(
        "flex items-center justify-center rounded-full border bg-card shadow-sm",
        borderClassName,
      )}
    >
      {children}
    </div>
  );

  if (isDone) {
    const side = phase === 0 ? -1 : 1;
    return (
      <div
        className="fv-settle absolute"
        style={{
          transform: `translateX(calc(var(--fv-rx) * ${side * 0.8}))`,
          ...cssVars({ "--fv-from": `calc(var(--fv-rx) * ${side * 1.5})` }),
        }}
      >
        {token}
      </div>
    );
  }

  return (
    <div className="fv-orbit-z absolute" style={cssVars({ "--fv-phase": phase })}>
      <div className="fv-orbit-x">
        <div className="fv-orbit-y">{token}</div>
      </div>
    </div>
  );
}

/**
 * Reusable on-topic motion visual using the extension's official protocol icons
 * (RGB, Spark, Lightning, Arkade, Liquid, Bitcoin, and external bridge chains).
 * Pure SVG + CSS keyframes for zero JS animation overhead and strict bundle budgets.
 */
export function FlowVisual({
  kind,
  state = "active",
  fromNetwork,
  toNetwork,
  fromIconUrl,
  toIconUrl,
  size = 116,
  className,
}: FlowVisualProps) {
  const uid = useId().replace(/:/g, "");
  const isDone = state === "done";

  if (kind === "swap") {
    const fromKey = fromNetwork || "btc";
    const toKey = toNetwork || "rgb";
    const gradId = `swapTrackGrad-${uid}`;
    const width = size * 1.3;
    const height = size * 0.92;
    const tokenSize = Math.round(size * 0.42);
    const iconSize = Math.round(tokenSize * 0.64);

    return (
      <div
        role="img"
        aria-label={isDone ? "Swap completed" : "Swap in progress"}
        style={{
          width,
          height,
          ...cssVars({
            "--fv-rx": `${(width * 54) / 160}px`,
            "--fv-ry": `${(height * 24) / 112}px`,
            "--fv-orbit": "1.7s",
          }),
        }}
        className={cn("relative mx-auto flex items-center justify-center", className)}
      >
        <svg
          viewBox="0 0 160 112"
          className="pointer-events-none absolute inset-0 size-full"
          aria-hidden
        >
          <defs>
            <linearGradient
              id={gradId}
              x1="20"
              y1="56"
              x2="140"
              y2="56"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0" stopColor="var(--fv-spark-amber)" />
              <stop offset="1" stopColor="var(--fv-rgb-emerald)" />
            </linearGradient>
          </defs>
          <path
            d="M 26 56 A 54 24 0 1 0 134 56 A 54 24 0 1 0 26 56"
            stroke={`url(#${gradId})`}
            strokeWidth="2"
            strokeDasharray="7 6"
            fill="none"
            opacity={isDone ? 0.45 : 0.78}
          />
        </svg>

        <SwapToken phase={0} isDone={isDone} size={tokenSize} borderClassName="border-warning/50">
          <ProtocolImg
            network={fromKey}
            explicitUrl={fromIconUrl}
            alt={fromKey}
            className="rounded-full"
            size={iconSize}
          />
        </SwapToken>
        <SwapToken phase={-1} isDone={isDone} size={tokenSize} borderClassName="border-primary/50">
          <ProtocolImg
            network={toKey}
            explicitUrl={toIconUrl}
            alt={toKey}
            className="rounded-full"
            size={iconSize}
          />
        </SwapToken>

        {isDone && (
          <>
            <span
              className="fv-burst pointer-events-none absolute size-8 rounded-full border-2 border-primary"
              style={cssVars({ "--fv-delay": "0.3s" })}
            />
            <DoneCheck className="relative z-10 size-8" delay="0.3s" />
          </>
        )}
      </div>
    );
  }

  if (kind === "bridge") {
    const src = fromNetwork || "ethereum";
    const dst = toNetwork || "spark";
    const gradId = `bridgeArcGrad-${uid}`;

    return (
      <div
        role="img"
        aria-label={isDone ? "Bridge completed" : "Bridge in progress"}
        style={{ width: Math.round(size * 1.65), height: Math.round(size * 0.92) }}
        className={cn("relative mx-auto", className)}
      >
        <svg
          viewBox="0 0 200 112"
          fill="none"
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
          aria-hidden
        >
          <defs>
            <linearGradient
              id={gradId}
              x1="36"
              y1="72"
              x2="164"
              y2="72"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0" stopColor="var(--fv-rgb-cyan)" />
              <stop offset="1" stopColor="var(--fv-rgb-emerald)" />
            </linearGradient>
          </defs>
          {isDone ? (
            <path
              d={BRIDGE_ARC}
              pathLength="1"
              stroke={`url(#${gradId})`}
              strokeWidth="2.5"
              strokeLinecap="round"
              className="fv-draw"
            />
          ) : (
            <>
              <path
                d={BRIDGE_ARC}
                stroke={`url(#${gradId})`}
                strokeWidth="2.5"
                strokeDasharray="6 6"
                strokeLinecap="round"
                opacity="0.9"
                className="fv-dash-flow"
              />
              {BRIDGE_PARTICLES.map((particle) => (
                <circle
                  key={particle.delay}
                  r={particle.radius}
                  fill={particle.color}
                  fillOpacity={particle.opacity}
                  className="fv-bridge-particle"
                  style={cssVars({ "--fv-delay": particle.delay })}
                />
              ))}
            </>
          )}
        </svg>

        <BridgeEndpoint left="18%" borderClassName="border-info/45">
          <ProtocolImg
            network={src}
            explicitUrl={fromIconUrl}
            alt={src}
            className="size-7 rounded-full"
          />
        </BridgeEndpoint>
        <BridgeEndpoint left="82%" borderClassName="border-primary/45" delay="-1.6s">
          <ProtocolImg
            network={dst}
            explicitUrl={toIconUrl}
            alt={dst}
            className="size-7 rounded-full"
          />
        </BridgeEndpoint>

        {isDone && (
          <DoneCheck
            className="absolute left-1/2 top-[38%] z-20 size-8 -translate-x-1/2 -translate-y-1/2"
            delay="0.45s"
          />
        )}
      </div>
    );
  }

  return <RingStage kind={kind} isDone={isDone} size={size} className={className} />;
}

function BridgeEndpoint({
  left,
  borderClassName,
  delay,
  children,
}: {
  left: string;
  borderClassName: string;
  delay?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="absolute top-[64%] -translate-x-1/2 -translate-y-1/2" style={{ left }}>
      <div
        className={cn(
          "fv-float flex size-12 items-center justify-center rounded-2xl border bg-card shadow-sm",
          borderClassName,
        )}
        style={delay ? cssVars({ "--fv-delay": delay }) : undefined}
      >
        {children}
      </div>
    </div>
  );
}
