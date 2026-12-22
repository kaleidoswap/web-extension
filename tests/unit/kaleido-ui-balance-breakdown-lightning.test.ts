// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BalanceBreakdown } from "kaleido-ui";

const LIGHTNING_SATS = 66_666;
let root: Root | null = null;

async function renderExpandedBalanceBreakdown(externalLightningAvailable: boolean) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() => {
    root?.render(
      createElement(BalanceBreakdown, {
        btcOnchain: 11_111,
        btcLightning: LIGHTNING_SATS,
        externalLightningAvailable,
        btcSpark: 33_333,
        btcArkade: 44_444,
        btcLiquid: 55_555,
        totalBTC: 211_109,
        rgbAssets: [],
        accounts: {
          RGB: { connected: true, configured: true },
          RGB_L1: { connected: false, configured: false },
        },
        balanceVisible: true,
        format: (sats) => `${sats.toLocaleString("en-US")} sats`,
        formatFiatValue: () => "",
        unit: "sats",
        label: "sats",
        cycle: vi.fn(),
      }),
    );
  });
  const expandButton = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Expand balance breakdown"]',
  );
  await act(() => expandButton?.click());
}

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

describe("patched kaleido-ui external Lightning source", () => {
  it("renders exactly one generic source inside the Total Balance Bitcoin section", async () => {
    await renderExpandedBalanceBreakdown(true);

    const card = document.querySelector('[data-testid="balance-breakdown-card"]');
    const bitcoinSection = document.querySelector('[aria-label="Bitcoin balance breakdown"]');
    const rows = document.querySelectorAll('[data-testid="balance-breakdown-lightning-source"]');

    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("BTC on Lightning");
    expect(rows[0].textContent).toContain("External channel balance");
    expect(rows[0].textContent).toContain(`${LIGHTNING_SATS.toLocaleString("en-US")} sats`);
    expect(card?.contains(rows[0])).toBe(true);
    expect(bitcoinSection?.contains(rows[0])).toBe(true);
    expect(document.body.textContent).not.toContain("NWC");
    expect(document.body.textContent).not.toContain("Vanilla");
  });

  it("omits the source when no selected node has a fresh balance", async () => {
    await renderExpandedBalanceBreakdown(false);

    expect(document.querySelector('[data-testid="balance-breakdown-lightning-source"]')).toBeNull();
  });
});
