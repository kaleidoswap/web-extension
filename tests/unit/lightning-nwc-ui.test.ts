import type { LightningNwcStatusView } from "@/lib/runtime/background-api-protocol";
// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  lndConnect: vi.fn(),
  lndDisconnect: vi.fn(),
  getStatus: vi.fn(),
  selectNode: vi.fn(),
  ensureOriginPermission: vi.fn(),
}));

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  lightningNwcConnect: harness.connect,
  lightningNwcDisconnect: harness.disconnect,
  lightningLndConnect: harness.lndConnect,
  lightningLndDisconnect: harness.lndDisconnect,
  lightningNwcGetStatus: harness.getStatus,
  selectExternalLightningNode: harness.selectNode,
}));

vi.mock("@/lib/runtime/host-permissions", () => ({
  ensureOriginPermission: harness.ensureOriginPermission,
}));

vi.mock("@/lib/confirm-action", () => ({ confirmAction: vi.fn() }));

import { LightningNwc } from "@/components/settings/LightningNwc";
import { confirmAction } from "@/lib/confirm-action";
import { ensureStaticTranslations } from "@/i18n/static/runtime";
import { confirmRlnExternalNodeSwitch } from "@/lib/external-lightning-confirmation";

const rootPath = resolve(import.meta.dirname, "../..");
let root: Root | null = null;

const emptyStatus = {
  configured: false,
  connected: false,
  selectedConnected: false,
  selectedNode: null,
  selectionIssue: null,
  rlnConfigured: false,
  nwcConfigured: false,
  lndConfigured: false,
} as const;

async function renderSettings(status: LightningNwcStatusView = emptyStatus) {
  harness.getStatus.mockResolvedValue(status);
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(LightningNwc));
    await Promise.resolve();
  });
}

function button(label: string): HTMLButtonElement {
  const match = [...document.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!(match instanceof HTMLButtonElement)) throw new Error(`Missing button: ${label}`);
  return match;
}

async function revealNodeForm(label: "Nostr Wallet Connect" | "LND") {
  const addButton = [...document.querySelectorAll("button")].find((candidate) =>
    candidate.textContent?.includes("Connect new Lightning node"),
  );
  if (!addButton) throw new Error("Missing new-node button");
  await act(() => addButton.click());
  const typeButton = [...document.querySelectorAll("button")].find(
    (candidate) => candidate.firstElementChild?.textContent === label,
  );
  if (!typeButton) throw new Error(`Missing node type: ${label}`);
  await act(() => typeButton.click());
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  vi.mocked(confirmAction).mockResolvedValue(true);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("Lightning settings UI", () => {
  it("renders a generic product name while keeping the technical credential field masked", async () => {
    await renderSettings();

    await revealNodeForm("Nostr Wallet Connect");
    const input = document.querySelector<HTMLInputElement>("#lightning-nwc-uri");
    expect(input).not.toBeNull();
    expect(document.body.textContent).toContain("Lightning");
    expect(document.body.textContent).not.toContain("Lightning (NWC)");
    expect(document.body.textContent).not.toContain("Vanilla");
    expect(document.querySelector('input[type="password"]')).toBe(input);
    expect(input?.getAttribute("autocomplete")).toBe("off");
    expect(document.body.textContent).toContain("NWC connection URI");
  });

  it("fails closed for legacy conflicts and requires confirmation before switching", async () => {
    const conflict = {
      ...emptyStatus,
      configured: true,
      selectionIssue: "conflict" as const,
      rlnConfigured: true,
      nwcConfigured: true,
    };
    harness.selectNode.mockResolvedValue({
      ...conflict,
      selectionIssue: null,
      selectedNode: "rln",
      selectedConnected: true,
    });
    await renderSettings(conflict);

    expect(document.body.textContent).toContain("Neither is active or counted");
    expect(document.body.textContent).toContain(
      "disconnects the node-less RGB connection while it is active",
    );
    vi.mocked(confirmAction).mockResolvedValueOnce(false);
    await act(() => button("Use this node").click());
    expect(harness.selectNode).not.toHaveBeenCalled();

    vi.mocked(confirmAction).mockResolvedValueOnce(true);
    await act(async () => {
      button("Use this node").click();
      await Promise.resolve();
    });
    expect(harness.selectNode).toHaveBeenCalledWith("rln");
  });

  it("requires destructive confirmation before removing the saved NWC credential", async () => {
    const connected = {
      ...emptyStatus,
      configured: true,
      connected: true,
      selectedConnected: true,
      selectedNode: "nwc" as const,
      nwcConfigured: true,
    };
    harness.disconnect.mockResolvedValue(emptyStatus);
    await renderSettings(connected);

    vi.mocked(confirmAction).mockResolvedValueOnce(false);
    await act(() => button("Forget Lightning wallet").click());
    expect(harness.disconnect).not.toHaveBeenCalled();

    vi.mocked(confirmAction).mockResolvedValueOnce(true);
    await act(async () => {
      button("Forget Lightning wallet").click();
      await Promise.resolve();
    });
    expect(harness.disconnect).toHaveBeenCalledOnce();
  });

  it("uses URL plus macaroon, explains certificate trust, and requests exact host permission", async () => {
    harness.ensureOriginPermission.mockResolvedValue(undefined);
    harness.lndConnect.mockResolvedValue({
      ...emptyStatus,
      configured: true,
      connected: true,
      selectedConnected: true,
      selectedNode: "lnd" as const,
      lndConfigured: true,
      network: "regtest",
      alias: "regtest-lnd",
      publicKey: "02".repeat(33),
    });
    await renderSettings();

    await revealNodeForm("LND");
    const urlInput = document.querySelector<HTMLInputElement>("#lightning-lnd-url");
    const macaroonInput = document.querySelector<HTMLTextAreaElement>("#lightning-lnd-macaroon");
    if (!urlInput || !macaroonInput) throw new Error("Missing LND form fields");
    expect(document.querySelector("#lightning-lnd-cert")).toBeNull();
    expect(document.body.textContent).toContain(
      "The HTTPS endpoint certificate must already be trusted by your browser or OS.",
    );
    expect(document.body.textContent).toContain(
      "Import a locally self-signed LND certificate outside the extension.",
    );

    await act(async () => {
      urlInput.value = "https://lnd.example:8080";
      urlInput.dispatchEvent(new Event("input", { bubbles: true }));
      macaroonInput.value = "aa".repeat(32);
      macaroonInput.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });

    await act(async () => {
      button("Connect direct LND").click();
      await Promise.resolve();
    });

    expect(harness.ensureOriginPermission).toHaveBeenCalledWith("https://lnd.example:8080");
    expect(harness.lndConnect).toHaveBeenCalledWith({
      baseUrl: "https://lnd.example:8080",
      macaroon: "aa".repeat(32),
    });
    expect(urlInput.value).toBe("");
    expect(macaroonInput.value).toBe("");
  });

  it("registers the generic Lightning surface strings for static localization", () => {
    const keys = readFileSync(resolve(rootPath, "src/i18n/static/keys.ts"), "utf8");
    for (const text of [
      "Lightning",
      "Create a BOLT11 invoice with your connected Lightning wallet.",
      "Amount (whole sats)",
      "Create Lightning invoice",
      "Waiting for payment",
      "Deposit received",
      "Copy BOLT11 invoice",
      "NWC connection URI",
      "Forget Lightning wallet",
    ]) {
      expect(keys).toContain(JSON.stringify(text));
    }
    expect(keys).not.toContain('"Lightning (NWC)"');
  });

  it("localizes the RLN node-switch confirmation outside the unified Settings page", async () => {
    await ensureStaticTranslations("it");
    const confirm = vi.fn((_message: string) => true);

    expect(
      confirmRlnExternalNodeSwitch({ selectedNode: "nwc", selectionIssue: null }, confirm, "it"),
    ).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]?.[0]).not.toBe(
      "Switch to the RGB Lightning node? Your saved NWC connection will be kept, but only the RGB Lightning node will be active.",
    );
  });
});
