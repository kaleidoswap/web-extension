// @vitest-environment jsdom
import { act, createElement, useState, type ChangeEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAmountEntryUnit } from "@/hooks/use-amount-entry-unit";
import { useBitcoinFormat } from "@/hooks/use-bitcoin-format";
import { useBtcPrice } from "@/hooks/use-btc-price";
import { formatFiat } from "@/lib/assets/bitcoin-units";
import * as api from "@/lib/runtime/background-api-protocol";
import { useWalletStore } from "@/store/wallet-store";

const quotes = { USD: 65_000, EUR: 60_000 };
let root: Root;
let input: ReturnType<typeof useAmountEntryUnit>;
let display: ReturnType<typeof useBitcoinFormat>;
let sats: string;

function PriceFields() {
  useBtcPrice();
  display = useBitcoinFormat();
  const [amount, setAmount] = useState("");
  sats = amount;
  input = useAmountEntryUnit({ amount, setAmount, enabled: true });
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  useWalletStore.setState({ currentCurrency: "EUR", bitcoinUnit: "fiat", btcPrices: {} });
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount() {
  act(() => root.render(createElement(PriceFields)));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_500);
  });
}

it("offers only quoted currencies and falls back to sats for an unpriced preference", async () => {
  vi.spyOn(api, "getBtcPriceMulti").mockResolvedValue({ USD: quotes.USD });
  await mount();
  expect(input.unitOptions.map((option) => option.id)).toEqual(["sats", "BTC", "USD"]);
  act(() => input.selectUnit("EUR"));
  expect(input.selectedUnit).toBe("sats");
  expect(display.formatFiatValue(100_000_000)).toBe("");
  expect(display.formatParts(100_000_000).label).toBe("sats");
});

it("uses the same EUR rate for entry and display, and keeps sats if the quote disappears", async () => {
  vi.spyOn(api, "getBtcPriceMulti")
    .mockResolvedValueOnce(quotes)
    .mockResolvedValue({ USD: quotes.USD });
  await mount();
  act(() => input.selectUnit("EUR"));
  act(() => input.handleDraftChange({ target: { value: "60" } } as ChangeEvent<HTMLInputElement>));
  expect(sats).toBe("100000");
  expect(display.formatFiatValue(100_000)).toBe(formatFiat(100_000, quotes.EUR, "EUR"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300_000);
  });
  expect(input.selectedUnit).toBe("sats");
  expect(sats).toBe("100000");
  expect(display.formatFiatValue(100_000)).toBe("");
});

it("keeps the selected currency when the first request resolves after a switch", async () => {
  useWalletStore.getState().setCurrency("USD");
  let resolve!: (rates: Record<string, number>) => void;
  const first = new Promise<Record<string, number>>((done) => {
    resolve = done;
  });
  vi.spyOn(api, "getBtcPriceMulti").mockReturnValueOnce(first).mockResolvedValue(quotes);
  await mount();
  act(() => useWalletStore.getState().setCurrency("EUR"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_500);
  });
  await act(async () => {
    resolve({ USD: 64_000, EUR: 59_000 });
  });
  expect(display.formatFiatValue(100_000_000)).toBe(formatFiat(100_000_000, quotes.EUR, "EUR"));
  act(() => useWalletStore.getState().setCurrency("USD"));
  expect(display.formatFiatValue(100_000_000)).toBe(formatFiat(100_000_000, quotes.USD, "USD"));
});
