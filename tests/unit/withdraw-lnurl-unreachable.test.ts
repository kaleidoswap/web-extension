// @vitest-environment jsdom
//
// A Lightning address whose service cannot be reached is still a recognised
// address: the Send screen must not call it an invalid format, and the user
// can retry the lookup without retyping it.

import { act, createElement, useEffect, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  resolveLnurlPayParams: vi.fn(),
}));

vi.mock("@/lib/transfers/lnurl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transfers/lnurl")>()),
  resolveLnurlPayParams: harness.resolveLnurlPayParams,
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
import { LnurlUnreachableError } from "@/lib/transfers/lnurl";

const ADDRESS = "alice@pay.example";
const RESOLVED = {
  kind: "lightning-address",
  input: ADDRESS,
  params: { min: 1_000, max: 1_000_000_000 },
  _callbackUrl: "https://pay.example/cb",
};

let root: Root | null = null;
const observed: { state: WithdrawDestinationState | null } = { state: null };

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
  return null;
};

async function mountWith(destination: string) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(Probe));
    await Promise.resolve();
  });
  await act(async () => {
    observed.state?.setDestination(destination);
    await Promise.resolve();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  harness.resolveLnurlPayParams.mockReset();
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

describe("useWithdrawDestination: unreachable Lightning address", () => {
  it("keeps the address recognised and reports the host it could not reach", async () => {
    harness.resolveLnurlPayParams.mockRejectedValueOnce(
      new LnurlUnreachableError(`Could not resolve Lightning address: ${ADDRESS}`, "pay.example"),
    );
    await mountWith(ADDRESS);

    expect(observed.state?.addressType).toBe("lightning-address");
    expect(observed.state?.lnurlUnreachable).toEqual({ host: "pay.example", status: undefined });
    expect(observed.state?.destinationError).toBeNull();
    expect(observed.state?.isResolvingLnurl).toBe(false);
  });

  it("resolves the same address again on retry", async () => {
    harness.resolveLnurlPayParams
      .mockRejectedValueOnce(
        new LnurlUnreachableError(
          `Could not resolve Lightning address: ${ADDRESS}`,
          "pay.example",
          503,
        ),
      )
      .mockResolvedValueOnce(RESOLVED);
    await mountWith(ADDRESS);
    expect(observed.state?.lnurlUnreachable?.status).toBe(503);

    await act(async () => {
      observed.state?.retryLnurlResolution();
      await Promise.resolve();
    });

    expect(harness.resolveLnurlPayParams).toHaveBeenLastCalledWith(ADDRESS);
    expect(observed.state?.lnurlUnreachable).toBeNull();
    expect(observed.state?.lnurlPayData).toEqual(RESOLVED);
    expect(observed.state?.addressType).toBe("lightning-address");
  });

  it("reports a service error without calling the address an invalid format", async () => {
    harness.resolveLnurlPayParams.mockRejectedValueOnce(new Error("user not found"));
    await mountWith(ADDRESS);

    expect(observed.state?.addressType).toBe("lightning-address");
    expect(observed.state?.lnurlUnreachable).toBeNull();
    expect(observed.state?.destinationError).toBe("errors.resolveLightningAddressFailed");
  });

  it("still reports an unrecognised string as invalid", async () => {
    await mountWith("definitely not an address");

    expect(observed.state?.addressType).toBe("invalid");
    expect(observed.state?.lnurlUnreachable).toBeNull();
    expect(harness.resolveLnurlPayParams).not.toHaveBeenCalled();
  });
});
