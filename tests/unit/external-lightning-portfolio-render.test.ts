import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { formatFiat } from "@/lib/assets/bitcoin-units";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const portfolioHarness = vi.hoisted(() => ({ override: null as Record<string, unknown> | null }));

vi.mock("@/hooks/use-lightning-nwc-portfolio", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-lightning-nwc-portfolio")>();
  return {
    ...actual,
    useLightningNwcPortfolio: (options: Parameters<typeof actual.useLightningNwcPortfolio>[0]) =>
      portfolioHarness.override ?? actual.useLightningNwcPortfolio(options),
  };
});

vi.mock("@/store/wallet-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/wallet-store")>();
  const source = actual.useWalletStore;
  const renderedStore = Object.assign(
    <T>(selector: (state: ReturnType<typeof source.getState>) => T) => selector(source.getState()),
    source,
  );
  return { ...actual, useWalletStore: renderedStore };
});

vi.mock("kaleido-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("kaleido-ui")>();
  const React = await import("react");
  type Props = React.ComponentProps<typeof actual.BalanceBreakdown>;

  function RenderedBalanceBreakdown(props: Props) {
    const bitcoinTotal =
      props.btcOnchain +
      props.btcLightning +
      props.btcSpark +
      props.btcArkade +
      (props.btcLiquid ?? 0);

    return React.createElement(
      "div",
      { "data-testid": "balance-breakdown-card" },
      React.createElement("p", null, "Total Balance"),
      React.createElement(
        "span",
        { "data-testid": "balance-breakdown-headline" },
        props.format(props.totalBTC),
      ),
      React.createElement(
        "span",
        { "data-testid": "balance-breakdown-fiat-hint" },
        props.formatFiatValue(props.totalBTC),
      ),
      props.isPartial
        ? React.createElement("span", { "data-testid": "balance-partial" }, "Partial balance")
        : null,
      React.createElement(
        "section",
        { "aria-label": "Bitcoin balance breakdown" },
        React.createElement("p", null, "Bitcoin"),
        React.createElement(
          "span",
          { "data-testid": "balance-breakdown-bitcoin-total" },
          props.format(bitcoinTotal),
        ),
        props.externalLightningAvailable
          ? React.createElement(
              "div",
              { "data-testid": "balance-breakdown-lightning-source" },
              React.createElement("span", null, "BTC on Lightning"),
              React.createElement("span", null, "External channel balance"),
              React.createElement("span", null, props.format(props.btcLightning)),
            )
          : null,
      ),
    );
  }

  return { ...actual, BalanceBreakdown: RenderedBalanceBreakdown };
});

import { AssetDetail } from "@/components/AssetDetail";
import { Dashboard } from "@/components/Dashboard";
import { deriveWalletAccounts } from "@/lib/wallet/accounts";
import { DEFAULT_ACCOUNT_NETWORKS } from "@/lib/wallet/networks";
import { __resetForTests, fetchAndCache, invalidate } from "@/lib/runtime/query-cache";
import {
  LIGHTNING_NWC_PORTFOLIO_CACHE_KEY,
  type LightningNwcPortfolioSnapshot,
} from "@/lib/portfolio/external-lightning";
import { useWalletStore } from "@/store/wallet-store";

const BALANCES = {
  onchain: 11_111,
  rln: 22_222,
  spark: 33_333,
  arkade: 44_444,
  liquid: 55_555,
  nwc: 66_666,
} as const;
const BASE_TOTAL = BALANCES.onchain + BALANCES.spark + BALANCES.arkade + BALANCES.liquid;
const RLN_TOTAL = BASE_TOTAL + BALANCES.rln;
const NWC_TOTAL = BASE_TOTAL + BALANCES.nwc;

const initialStore = useWalletStore.getState();

function nwcSnapshot(overrides: Partial<LightningNwcPortfolioSnapshot> = {}) {
  return {
    status: {
      configured: true,
      connected: true,
      selectedConnected: true,
      selectedNode: "nwc" as const,
      selectionIssue: null,
      rlnConfigured: true,
      nwcConfigured: true,
      lndConfigured: false,
      network: "signet",
      capabilities: ["getBalance"],
    },
    balance: {
      balanceMsat: `${BALANCES.nwc}000`,
      balanceSats: String(BALANCES.nwc),
    },
    balanceUnavailable: false,
    ...overrides,
  } satisfies LightningNwcPortfolioSnapshot;
}

async function seedPortfolio() {
  const accounts = deriveWalletAccounts({
    protocols: {
      rgb: "connected",
      rgbL1: "unconfigured",
      spark: "connected",
      arkade: "connected",
      liquid: "connected",
    },
    rgbConfigured: true,
    liquidConfigured: true,
    // Every source on a test network: the headline only adds up sats from
    // one side of the mainnet/test split.
    accountNetworks: {
      ...DEFAULT_ACCOUNT_NETWORKS,
      SPARK: { network: "regtest", networkChangedAt: null },
      ARKADE: { network: "signet", networkChangedAt: null },
      LIQUID: { network: "testnet", networkChangedAt: null },
    },
  });

  useWalletStore.setState({
    accounts,
    walletStatus: "connected",
    isConnecting: false,
    masterMnemonic: null,
    bitcoinUnit: "sats",
    btcPrices: {},
    balanceVisible: true,
    assetInventory: [],
    assetInventoryLoading: false,
    selectedAsset: null,
  });

  await Promise.all([
    fetchAndCache("node-info:RGB", async () => ({
      local_balance_sat: BALANCES.rln,
      num_channels: 1,
      num_peers: 1,
      network: "regtest",
    })),
    fetchAndCache("balance:onchain:RGB_LN", async () => ({
      confirmed: BALANCES.onchain,
      unconfirmed: 0,
      total: BALANCES.onchain,
    })),
    fetchAndCache("channels:RGB", async () => []),
    fetchAndCache("node-info:SPARK", async () => ({})),
    fetchAndCache("balance:onchain:SPARK", async () => ({
      confirmed: BALANCES.spark,
      unconfirmed: 0,
      total: BALANCES.spark,
    })),
    fetchAndCache("node-info:ARKADE", async () => ({})),
    fetchAndCache("balance:onchain:ARKADE", async () => ({
      confirmed: BALANCES.arkade,
      unconfirmed: 0,
      total: BALANCES.arkade,
    })),
    fetchAndCache("balance:onchain:LIQUID", async () => ({
      confirmed: BALANCES.liquid,
      unconfirmed: 0,
      total: BALANCES.liquid,
    })),
    fetchAndCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY, async () => nwcSnapshot()),
  ]);
}

async function replaceSnapshot(snapshot: LightningNwcPortfolioSnapshot) {
  invalidate(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY);
  await fetchAndCache(LIGHTNING_NWC_PORTFOLIO_CACHE_KEY, async () => snapshot);
}

beforeEach(async () => {
  __resetForTests();
  await seedPortfolio();
});

afterEach(() => {
  portfolioHarness.override = null;
  __resetForTests();
  useWalletStore.setState(initialStore, true);
});

describe("selected external Lightning portfolio rendering", () => {
  it("contains one generic NWC-backed source under Bitcoin and counts it once", () => {
    const markup = renderToStaticMarkup(createElement(Dashboard));
    const document = new JSDOM(markup).window.document;
    const card = document.querySelector('[data-testid="balance-breakdown-card"]');
    const bitcoinSection = document.querySelector('[aria-label="Bitcoin balance breakdown"]');
    const rows = document.querySelectorAll('[data-testid="balance-breakdown-lightning-source"]');

    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("BTC on Lightning");
    expect(rows[0].textContent).toContain("External channel balance");
    expect(rows[0].textContent).toContain(`${BALANCES.nwc.toLocaleString("en-US")} sats`);
    expect(card?.contains(rows[0])).toBe(true);
    expect(bitcoinSection?.contains(rows[0])).toBe(true);
    expect(document.querySelector('[data-testid="dashboard-lightning-source"]')).toBeNull();
    expect(document.querySelector('[data-testid="balance-breakdown-headline"]')?.textContent).toBe(
      `${NWC_TOTAL.toLocaleString("en-US")} sats`,
    );
    expect(
      document.querySelector('[data-testid="balance-breakdown-bitcoin-total"]')?.textContent,
    ).toBe(`${NWC_TOTAL.toLocaleString("en-US")} sats`);
    expect(markup).not.toContain((NWC_TOTAL + BALANCES.nwc).toLocaleString("en-US"));
    expect(markup).not.toContain("Lightning (NWC)");
  });

  it("renders the selected source once in Bitcoin AssetDetail and never as an asset card", () => {
    const markup = renderToStaticMarkup(createElement(AssetDetail));

    expect(markup.match(/BTC on Lightning/g)).toHaveLength(1);
    expect(markup).toContain(`${BALANCES.nwc.toLocaleString("en-US")} sats`);
    expect(markup).toContain(NWC_TOTAL.toLocaleString("en-US"));
    expect(markup).not.toContain(`${BALANCES.rln.toLocaleString("en-US")} sats`);
    expect(markup).not.toContain("Lightning (RLN)");
  });

  it("uses RLN instead of a stale NWC balance after switching", async () => {
    await replaceSnapshot(
      nwcSnapshot({
        status: {
          configured: true,
          connected: false,
          selectedConnected: true,
          selectedNode: "rln",
          selectionIssue: null,
          rlnConfigured: true,
          nwcConfigured: true,
          lndConfigured: false,
        },
      }),
    );

    const markup = renderToStaticMarkup(createElement(Dashboard));

    expect(markup).toContain(`${BALANCES.rln.toLocaleString("en-US")} sats`);
    expect(markup).toContain(`${RLN_TOTAL.toLocaleString("en-US")} sats`);
    expect(markup).not.toContain(`${BALANCES.nwc.toLocaleString("en-US")} sats`);
    expect(markup.match(/BTC on Lightning/g)).toHaveLength(1);
  });

  it("fails closed for conflicting legacy state and excludes both sources", async () => {
    await replaceSnapshot(
      nwcSnapshot({
        status: {
          configured: true,
          connected: false,
          selectedConnected: false,
          selectedNode: null,
          selectionIssue: "conflict",
          rlnConfigured: true,
          nwcConfigured: true,
          lndConfigured: false,
        },
      }),
    );

    const markup = renderToStaticMarkup(createElement(Dashboard));

    expect(markup).not.toContain('data-testid="balance-breakdown-lightning-source"');
    expect(markup).toContain(`${BASE_TOTAL.toLocaleString("en-US")} sats`);
    expect(markup).not.toContain(`${BALANCES.rln.toLocaleString("en-US")} sats`);
    expect(markup).not.toContain(`${BALANCES.nwc.toLocaleString("en-US")} sats`);
    expect(markup).toContain("Choose node");
  });

  it("omits an offline selected node and excludes its stale balance", async () => {
    await replaceSnapshot(
      nwcSnapshot({
        status: {
          configured: true,
          connected: false,
          selectedConnected: false,
          selectedNode: "nwc",
          selectionIssue: null,
          rlnConfigured: true,
          nwcConfigured: true,
          lndConfigured: false,
        },
      }),
    );

    const markup = renderToStaticMarkup(createElement(Dashboard));

    expect(markup).not.toContain('data-testid="balance-breakdown-lightning-source"');
    expect(markup).toContain(`${BASE_TOTAL.toLocaleString("en-US")} sats`);
    expect(markup).not.toContain(`${BALANCES.nwc.toLocaleString("en-US")} sats`);
  });

  it("omits Lightning after a status failure and marks Dashboard and detail totals partial", () => {
    portfolioHarness.override = {
      status: null,
      balanceSats: 0,
      hasBalance: false,
      balanceUnavailable: true,
      statusUnavailable: true,
      isConfigured: false,
      isConnected: false,
      isLoading: false,
      isRefreshing: false,
      error: new Error("status unavailable"),
      refetch: vi.fn().mockResolvedValue(undefined),
    };

    const dashboard = renderToStaticMarkup(createElement(Dashboard));
    const detail = renderToStaticMarkup(createElement(AssetDetail));

    expect(dashboard).toContain('data-testid="balance-partial"');
    expect(dashboard).not.toContain('data-testid="balance-breakdown-lightning-source"');
    expect(detail).toContain(
      "Lightning status is temporarily unavailable. Open it to retry or reconnect.",
    );
    expect(detail).not.toContain("BTC on Lightning");
  });

  it("replaces a refreshed balance rather than accumulating it", async () => {
    const refreshed = 77_777;
    await replaceSnapshot(
      nwcSnapshot({
        balance: { balanceMsat: `${refreshed}000`, balanceSats: String(refreshed) },
      }),
    );

    const markup = renderToStaticMarkup(createElement(Dashboard));

    expect(markup).toContain(`${refreshed.toLocaleString("en-US")} sats`);
    expect(markup).toContain(`${(BASE_TOTAL + refreshed).toLocaleString("en-US")} sats`);
    expect(markup).not.toContain(
      `${(BASE_TOTAL + BALANCES.nwc + refreshed).toLocaleString("en-US")}`,
    );
  });

  it("adds test-network sats to a mainnet headline but values only the mainnet part", () => {
    const { accounts } = useWalletStore.getState();
    useWalletStore.setState({
      accounts: { ...accounts, SPARK: { ...accounts.SPARK, network: "mainnet" } },
      btcPrices: { USD: 100_000 },
    });

    const markup = renderToStaticMarkup(createElement(Dashboard));
    const document = new JSDOM(markup).window.document;
    const text = (testId: string) =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent;

    expect(text("balance-breakdown-headline")).toBe(`${NWC_TOTAL.toLocaleString("en-US")} sats`);
    expect(text("balance-breakdown-fiat-hint")).toBe(formatFiat(BALANCES.spark, 100_000));
    expect(text("balance-breakdown-lightning-source")).toContain(
      `${BALANCES.nwc.toLocaleString("en-US")} sats`,
    );
  });

  it("shows the mainnet value alone in a fiat headline, test rows in sats", () => {
    const { accounts } = useWalletStore.getState();
    useWalletStore.setState({
      accounts: { ...accounts, SPARK: { ...accounts.SPARK, network: "mainnet" } },
      btcPrices: { USD: 100_000 },
      bitcoinUnit: "fiat",
    });

    const markup = renderToStaticMarkup(createElement(Dashboard));
    const document = new JSDOM(markup).window.document;
    const text = (testId: string) =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent;

    expect(text("balance-breakdown-headline")).toBe(formatFiat(BALANCES.spark, 100_000));
    expect(text("balance-breakdown-lightning-source")).toContain(
      `${BALANCES.nwc.toLocaleString("en-US")} sats`,
    );
  });
});
