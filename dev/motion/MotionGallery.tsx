/**
 * Every motion piece of the wallet on one page, in each of its states.
 * Dev only: `pnpm dev`, then open /dev/motion.html. Not part of the build,
 * and outside `src/` so the shipped-code checks leave it alone.
 */
import { useRef, useState, type ReactNode } from "react";
import { Button } from "kaleido-ui";
import {
  FlowVisual,
  type FlowVisualKind,
  type FlowVisualState,
} from "@/components/shared/FlowVisual";
import { KaleidoPrism } from "@/components/shared/KaleidoPrism";
import { LockMark } from "@/components/shared/LockMark";
import { MultiLayerOrbitEmpty } from "@/components/shared/MultiLayerOrbitEmpty";
import { UnlockReveal } from "@/components/shared/UnlockReveal";
import { armUnlockReveal, shake } from "@/components/shared/motion";
import { HoldToConfirmProposal, ReceivedProposal } from "./MotionProposals";

const RING_KINDS: FlowVisualKind[] = ["spark", "rgb", "arkade", "liquid", "onchain"];
const STATES: FlowVisualState[] = ["active", "done"];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-bold uppercase tracking-eyebrow text-muted-foreground">
        {title}
      </h2>
      <div className="flex flex-wrap items-end gap-4">{children}</div>
    </section>
  );
}

function Stage({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure
      data-stage={label}
      className="flex min-h-44 min-w-44 flex-col items-center justify-between gap-3 rounded-2xl bg-card/70 p-4"
    >
      <div className="flex flex-1 items-center justify-center">{children}</div>
      <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
    </figure>
  );
}

function LockDemo() {
  const tileRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [mountKey, setMountKey] = useState(0);
  const [revealKey, setRevealKey] = useState(0);

  return (
    <>
      <Stage label="lock tile">
        <div key={mountKey} className="animate-in fade-in zoom-in-90 duration-300">
          <LockMark ref={tileRef} busy={busy} />
        </div>
      </Stage>
      <div className="flex flex-col gap-2">
        <Button size="sm" variant="surface" onClick={() => setMountKey((key) => key + 1)}>
          Replay entry
        </Button>
        <Button size="sm" variant="surface" onClick={() => setBusy((value) => !value)}>
          {busy ? "Stop unlocking" : "Unlocking"}
        </Button>
        <Button size="sm" variant="surface" onClick={() => shake(tileRef.current)}>
          Wrong password
        </Button>
        <Button
          size="sm"
          variant="surface"
          onClick={() => {
            armUnlockReveal(tileRef.current);
            setRevealKey((key) => key + 1);
          }}
        >
          Unlocked
        </Button>
      </div>
      {revealKey > 0 && <UnlockReveal key={revealKey} />}
    </>
  );
}

function Replay({ label, children }: { label: string; children: ReactNode }) {
  const [key, setKey] = useState(0);
  return (
    <button type="button" onClick={() => setKey((value) => value + 1)} title="Click to replay">
      <Stage label={label}>
        <div key={key}>{children}</div>
      </Stage>
    </button>
  );
}

export function MotionGallery() {
  return (
    <main className="min-h-screen space-y-8 bg-background p-8 text-foreground">
      <h1 className="text-2xl font-extrabold">Motion gallery</h1>

      <Section title="Lock">
        <LockDemo />
        <Replay label="mark, large">
          <KaleidoPrism className="size-28" />
        </Replay>
        <Stage label="empty state">
          <MultiLayerOrbitEmpty />
        </Stage>
      </Section>

      <Section title="Swap and bridge">
        <Stage label="swap active">
          <FlowVisual kind="swap" fromNetwork="btc" toNetwork="rgb" size={104} />
        </Stage>
        <Replay label="swap done">
          <FlowVisual kind="swap" state="done" fromNetwork="btc" toNetwork="rgb" size={104} />
        </Replay>
        <Stage label="swap active, small">
          <FlowVisual kind="swap" fromNetwork="lightning" toNetwork="liquid" size={72} />
        </Stage>
        <Stage label="bridge active">
          <FlowVisual kind="bridge" fromNetwork="ethereum" toNetwork="spark" size={108} />
        </Stage>
        <Replay label="bridge done">
          <FlowVisual
            kind="bridge"
            state="done"
            fromNetwork="ethereum"
            toNetwork="spark"
            size={108}
          />
        </Replay>
      </Section>

      <Section title="Protocols">
        {RING_KINDS.flatMap((kind) =>
          STATES.map((state) =>
            state === "done" ? (
              <Replay key={`${kind}-${state}`} label={`${kind} done`}>
                <FlowVisual kind={kind} state="done" />
              </Replay>
            ) : (
              <Stage key={`${kind}-${state}`} label={`${kind} active`}>
                <FlowVisual kind={kind} />
              </Stage>
            ),
          ),
        )}
      </Section>

      <Section title="Receive">
        <Replay label="QR sweep">
          <div className="relative size-40 overflow-hidden rounded-2xl bg-white">
            <div className="qr-sweep pointer-events-none absolute inset-x-1 top-0 h-14 bg-gradient-to-b from-transparent via-primary/25 to-transparent" />
          </div>
        </Replay>
      </Section>

      <Section title="Proposals, not wired in">
        <Replay label="payment received">
          <ReceivedProposal />
        </Replay>
        <Stage label="hold to send">
          <HoldToConfirmProposal />
        </Stage>
      </Section>
    </main>
  );
}
