// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RgbUtxoManagement } from "@/components/rgb/RgbUtxoManagement";
import type { RgbUnspent } from "@/lib/runtime/background-api-protocol";

vi.mock("react-i18next", async () => {
  const { en } = await import("@/i18n/locales/en");
  const t = (key: string, params?: Record<string, unknown>) => {
    const raw = key
      .split(".")
      .reduce<unknown>(
        (node, part) =>
          typeof node === "object" && node !== null
            ? (node as Record<string, unknown>)[part]
            : undefined,
        en,
      );
    if (typeof raw !== "string") return key;
    if (!params) return raw;
    return raw.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
      params[name] !== undefined ? String(params[name]) : `{{${name}}}`,
    );
  };
  const i18n = { language: "en" };
  return {
    initReactI18next: { type: "3rdParty", init: () => {} },
    useTranslation: () => ({ i18n, t }),
  };
});

const mocks = vi.hoisted(() => ({
  listRgbUnspents: vi.fn(),
  estimateRgbFee: vi.fn(),
  getRgbDetailedBalance: vi.fn(),
  createRgbUtxos: vi.fn(),
  listRgbReceiveRequests: vi.fn(),
  toast: vi.fn(),
  store: {
    accounts: {
      RGB_L1: { connected: true, network: "testnet" },
      RGB: { connected: false, network: "testnet" },
    },
    assets: [],
    assetInventory: [
      {
        asset_id: "rgb:usdt-contract-id-1234567890",
        ticker: "USDT",
        name: "Tether USD",
        precision: 6,
      },
    ],
  },
}));

vi.mock("@/lib/runtime/background-api-protocol", () => ({
  listRgbUnspents: mocks.listRgbUnspents,
  estimateRgbFee: mocks.estimateRgbFee,
  getRgbDetailedBalance: mocks.getRgbDetailedBalance,
  createRgbUtxos: mocks.createRgbUtxos,
  listRgbReceiveRequests: mocks.listRgbReceiveRequests,
}));

vi.mock("@/store/wallet-store", () => ({
  useWalletStore: (select: (state: typeof mocks.store) => unknown) => select(mocks.store),
}));

vi.mock("kaleido-ui", async () => {
  const actual = await vi.importActual<typeof import("kaleido-ui")>("kaleido-ui");
  return {
    ...actual,
    useToast: () => ({ toast: mocks.toast }),
  };
});

const TXID_A = "4c744fb3".repeat(8);
const TXID_B = "9a12bc34".repeat(8);

const sampleUnspents: RgbUnspent[] = [
  {
    utxo: { outpoint: `${TXID_A}:0`, btc_amount: 3000, colorable: true },
    rgb_allocations: [],
    pending_blinded: 0,
  },
  {
    utxo: { outpoint: `${TXID_A}:2`, btc_amount: 3000, colorable: true },
    rgb_allocations: [],
    pending_blinded: 0,
  },
  {
    utxo: { outpoint: `${TXID_A}:3`, btc_amount: 3000, colorable: true },
    rgb_allocations: [],
    pending_blinded: 0,
  },
  {
    utxo: { outpoint: `${TXID_A}:1`, btc_amount: 60331, colorable: false },
    rgb_allocations: [],
    pending_blinded: 0,
  },
  {
    utxo: { outpoint: `${TXID_B}:0`, btc_amount: 2000, colorable: true },
    rgb_allocations: [
      {
        asset_id: "rgb:usdt-contract-id-1234567890",
        assignment: { Fungible: 10_500_000 },
        settled: true,
      },
    ],
    pending_blinded: 0,
  },
];

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  mocks.listRgbUnspents.mockReset();
  mocks.estimateRgbFee.mockReset();
  mocks.getRgbDetailedBalance.mockReset();
  mocks.createRgbUtxos.mockReset();
  mocks.listRgbReceiveRequests.mockReset();
  mocks.toast.mockReset();

  mocks.listRgbUnspents.mockResolvedValue({ unspents: sampleUnspents });
  mocks.estimateRgbFee.mockResolvedValue({ fee_rate: 2 });
  mocks.getRgbDetailedBalance.mockResolvedValue({
    vanilla: { settled: 60331, future: 60331, spendable: 60331 },
    colored: { settled: 11000, future: 11000, spendable: 11000 },
  });
  mocks.createRgbUtxos.mockResolvedValue(3);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("RgbUtxoManagement", () => {
  it("shows readiness, separates fee vs RGB sats, formats colored assets, and filters cards", async () => {
    await act(async () => {
      root.render(createElement(RgbUtxoManagement));
    });

    expect(container.textContent).toContain("3 receive slots ready");
    expect(container.textContent).toContain("60,331 sats");
    expect(container.textContent).toContain("11,000 sats");
    expect(container.textContent).toContain("Prepare more slots");
    expect(container.textContent).toContain("Tether USD");
    expect(container.textContent).toContain("10.5 USDT");

    const explorerLink = container.querySelector<HTMLAnchorElement>(
      `a[href="https://mempool.space/testnet/tx/${TXID_B}"]`,
    );
    expect(explorerLink).not.toBeNull();

    expect(container.querySelector('[data-testid="rgb-slot-map"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid="rgb-utxo-card"]')).toHaveLength(5);

    const btcFilter = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.startsWith("Bitcoin"),
    )!;
    await act(async () => {
      btcFilter.click();
    });
    expect(container.querySelectorAll('[data-testid="rgb-utxo-card"]')).toHaveLength(1);
    expect(container.textContent).toContain("Spendable Bitcoin");
  });

  it("opens the create modal in manage mode and creates slots even when slots already exist", async () => {
    await act(async () => {
      root.render(createElement(RgbUtxoManagement));
    });

    const openBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="rgb-prepare-colorable"]',
    )!;
    await act(async () => {
      openBtn.click();
    });

    expect(container.textContent).toContain("Prepare receive slots");
    expect(container.textContent).not.toContain("Prepare and generate invoice");

    const createBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Create",
    )!;
    await act(async () => {
      createBtn.click();
    });

    expect(mocks.createRgbUtxos).toHaveBeenCalledWith({
      num: 3,
      size: 3000,
      feeRate: 2,
      upTo: false,
    });
  });
});
