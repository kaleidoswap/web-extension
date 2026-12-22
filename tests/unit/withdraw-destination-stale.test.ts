// @vitest-environment jsdom
//
// Destination state is per destination. When the input changes, everything
// decoded from the previous one — invoice, payment hash, URI option picker —
// is gone before the new decode starts, and a decode that resolves after its
// destination was replaced writes nothing. `useWithdrawDestination` is driven
// in a DOM for this, with the background decode held open by a deferred
// promise so the race can be staged deliberately.

import { act, createElement, useEffect, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  decodeInvoice: vi.fn(),
}));

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  decodeInvoice: harness.decodeInvoice,
}));

vi.mock("@/store/wallet-store", () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({
      accounts: { SPARK: { network: "mainnet" }, LIQUID: { network: "testnet" } },
      setPendingLnurlIntent: () => {},
      setCurrentView: () => {},
    }),
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

import {
  useWithdrawDestination,
  type WithdrawDestinationState,
} from "@/hooks/use-withdraw-destination";

// BOLT11 spec example invoice (250000 sat, "1 cup coffee").
const INVOICE_A =
  "lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp";
const HASH_A = "0001020304050607080900010203040506070809000102030405060708090102";
// A `bitcoin:` URI with two payment options opens the picker.
const MULTI_OPTION_URI = `bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?lightning=${INVOICE_A}`;

let root: Root | null = null;
const observed: { state: WithdrawDestinationState | null } = { state: null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const Probe: FunctionComponent = () => {
  const state = useWithdrawDestination({
    isConnected: { SPARK: true } as never,
    firstConnectedProtocol: "SPARK",
    allAssets: [{ asset_id: "BTC", ticker: "BTC", precision: 0 }] as never,
    selectedAssetId: "BTC",
    setSelectedAssetId: () => {},
    setAmount: () => {},
    setWalletChoice: () => {},
    fetchBalance: async () => {},
    witnessAmountSat: 0,
    setWitnessAmountSat: () => {},
    toast: (() => {}) as never,
  });
  useEffect(() => {
    observed.state = state;
  });
  return createElement("div", null, state.addressType);
};

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(Probe));
    await Promise.resolve();
  });
}

async function type(destination: string) {
  await act(async () => {
    observed.state?.setDestination(destination);
    await Promise.resolve();
  });
}

/** Let the 400 ms debounce fire and the decode start. */
async function settleDebounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  harness.decodeInvoice.mockReset();
  observed.state = null;
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("useWithdrawDestination: state follows the current destination", () => {
  it("drops the previous invoice's payment hash the moment the input changes", async () => {
    harness.decodeInvoice.mockResolvedValue({ payment_hash: HASH_A, expires_at: 4_000_000_000 });
    await mount();
    await type(INVOICE_A);
    await settleDebounce();
    expect(observed.state?.lastDecodedPaymentHash).toBe(HASH_A);
    expect(observed.state?.decodedLnInvoice?.paymentHash).toBe(HASH_A);

    await type("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq");
    // Before the debounce fires: nothing of invoice A is left to act on, and
    // Review is closed because a decode is in progress.
    expect(observed.state?.lastDecodedPaymentHash).toBeNull();
    expect(observed.state?.decodedLnInvoice).toBeNull();
    expect(observed.state?.isDecoding).toBe(true);
  });

  it("closes a URI option picker as soon as another destination is typed", async () => {
    harness.decodeInvoice.mockResolvedValue({ payment_hash: HASH_A, expires_at: 4_000_000_000 });
    await mount();
    await type(MULTI_OPTION_URI);
    await settleDebounce();
    expect(observed.state?.bip21Options?.map((option) => option.type)).toEqual([
      "lightning",
      "bitcoin",
    ]);

    await type("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq");
    expect(observed.state?.bip21Options).toBeNull();
    expect(observed.state?.isDecoding).toBe(true);
  });

  it("ignores a decode that resolves after its destination was replaced", async () => {
    const slow = deferred<{ payment_hash: string; expires_at: number }>();
    harness.decodeInvoice.mockReturnValueOnce(slow.promise);
    await mount();
    await type(INVOICE_A);
    await settleDebounce();
    expect(harness.decodeInvoice).toHaveBeenCalledTimes(1);

    await type("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq");
    await settleDebounce();
    expect(observed.state?.addressType).toBe("bitcoin");

    await act(async () => {
      slow.resolve({ payment_hash: HASH_A, expires_at: 4_000_000_000 });
      await Promise.resolve();
    });
    expect(observed.state?.addressType).toBe("bitcoin");
    expect(observed.state?.decodedLnInvoice).toBeNull();
    expect(observed.state?.lastDecodedPaymentHash).toBeNull();
  });
});
