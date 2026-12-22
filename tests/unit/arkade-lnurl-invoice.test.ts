// @vitest-environment jsdom
//
// Arkade can only fund an Intents lockup against a quoted BOLT11 invoice, so a
// Lightning address has to yield its invoice before the review — for the
// amount the user settled on, and only once.

import { act, createElement, useEffect, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({ requestLnurlPayInvoice: vi.fn() }));

vi.mock("@/lib/transfers/lnurl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transfers/lnurl")>()),
  requestLnurlPayInvoice: harness.requestLnurlPayInvoice,
}));

import { useArkadeLnurlInvoice } from "@/hooks/use-arkade-intents-route";
import type { ResolvedLnurlPay } from "@/lib/transfers/lnurl";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LNURL = {
  params: { min: 1_000, max: 1_000_000_000, callback: "https://example.com/cb", tag: "payRequest" },
} as unknown as ResolvedLnurlPay;

type Result = ReturnType<typeof useArkadeLnurlInvoice>;
let latest: Result;
let container: HTMLDivElement;
let root: Root;

const Probe: FunctionComponent<{ amountSats: number; enabled?: boolean }> = ({
  amountSats,
  enabled = true,
}) => {
  const result = useArkadeLnurlInvoice({ enabled, lnurlPayData: LNURL, amountSats });
  useEffect(() => {
    latest = result;
  });
  return null;
};

async function render(amountSats: number, enabled = true) {
  await act(async () => {
    root.render(createElement(Probe, { amountSats, enabled }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  harness.requestLnurlPayInvoice.mockReset();
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

describe("useArkadeLnurlInvoice", () => {
  it("requests one invoice for the amount the user settled on", async () => {
    harness.requestLnurlPayInvoice.mockResolvedValue({ paymentRequest: "lnbc4907n1final" });

    await render(4);
    await render(49);
    await render(4_907);
    expect(latest.loading).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(harness.requestLnurlPayInvoice).toHaveBeenCalledTimes(1);
    expect(harness.requestLnurlPayInvoice).toHaveBeenCalledWith(LNURL, 4_907);
    expect(latest).toMatchObject({ invoice: "lnbc4907n1final", loading: false, failed: false });
  });

  it("asks for nothing outside the address's limits", async () => {
    await render(2_000_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(harness.requestLnurlPayInvoice).not.toHaveBeenCalled();
    expect(latest).toMatchObject({ invoice: null, outOfRange: true, loading: false });
  });

  it("reports a service that returns no invoice", async () => {
    harness.requestLnurlPayInvoice.mockRejectedValue(new Error("Invoice request failed"));

    await render(5_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(latest).toMatchObject({ invoice: null, failed: true, loading: false });
  });

  it("stays idle when Arkade is not the route", async () => {
    await render(5_000, false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(harness.requestLnurlPayInvoice).not.toHaveBeenCalled();
    expect(latest).toMatchObject({ invoice: null, loading: false });
  });
});
