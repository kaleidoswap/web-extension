// @vitest-environment jsdom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useBackupAcknowledgement } from "@/hooks/use-backup-acknowledgement";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Ack = ReturnType<typeof useBackupAcknowledgement>;

let root: Root | null = null;
let latest: Ack;

function Probe({ mnemonic }: { mnemonic: string | null }) {
  const ack = useBackupAcknowledgement(mnemonic);
  useEffect(() => {
    latest = ack;
  });
  return null;
}

function render(mnemonic: string | null) {
  act(() => root!.render(createElement(Probe, { mnemonic })));
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe("recovery-phrase backup acknowledgement", () => {
  it("keeps the acknowledgement on Back with the same phrase", () => {
    root = createRoot(document.createElement("div"));
    render("phrase a");
    act(() => {
      latest.setPhraseRevealed(true);
      latest.setConfirmed(true);
    });
    render("phrase a");
    expect(latest.confirmed).toBe(true);
    expect(latest.phraseRevealed).toBe(true);
  });

  it("requires a fresh reveal and confirm after the phrase is regenerated", () => {
    root = createRoot(document.createElement("div"));
    render("phrase a");
    act(() => {
      latest.setPhraseRevealed(true);
      latest.setConfirmed(true);
    });
    render(null);
    render("phrase b");
    expect(latest.confirmed).toBe(false);
    expect(latest.phraseRevealed).toBe(false);
  });
});
