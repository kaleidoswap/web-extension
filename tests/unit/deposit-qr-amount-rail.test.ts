// @vitest-environment jsdom
//
// Typing an amount re-issues the Lightning invoice. The QR must follow the new
// invoice on the rail the user picked, not fall back to the unified Bitcoin URI.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StaticAccountReceive } from "@/components/deposit/DepositInvoiceGeneration";

vi.mock("kaleido-ui", async (importOriginal) => {
  const ui = await importOriginal<typeof import("kaleido-ui")>();
  return {
    ...ui,
    QrCode: (props: Parameters<typeof ui.QrCode>[0]) =>
      createElement("div", { "data-qr-value": props.value }, createElement(ui.QrCode, props)),
  };
});

const BIP21 = "bitcoin:bc1qexample";
const AMOUNTLESS = "lnbc1pamountless";
const BOUND = "lnbc250u1pbound";

const result = (invoice: string, amountSats?: number) =>
  ({
    qrValue: BIP21,
    qrLabel: "Bitcoin URI",
    addresses: [
      { network: "onchain", label: "Bitcoin Address", value: "bc1qexample" },
      { network: "lightning", label: "Lightning Invoice", value: invoice, amountSats },
    ],
  }) as never;

const props = (invoice: string, amountSats?: number) =>
  ({
    btcSelectedAccount: "SPARK",
    currentMethod: "lightning",
    preferUnifiedQr: false,
    result: result(invoice, amountSats),
    invoiceStatus: null,
    isInvoicePending: false,
    isInvoicePaid: false,
    isInvoiceFailedOrExpired: false,
    amount: amountSats ? String(amountSats) : "",
    handleAmountChange: () => {},
    amountEntry: { available: false, isFiat: false } as never,
    loading: false,
    copied: null,
    copyToClipboard: async () => {},
  }) as const;

describe("receive QR after an amount is entered", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("keeps showing the Lightning invoice, now amount-bound", () => {
    act(() => root.render(createElement(StaticAccountReceive, props(AMOUNTLESS))));
    expect(host.textContent).toContain("Copy Lightning Invoice");
    expect(host.querySelector("svg image")?.getAttribute("href")).toBe(
      "/icons/lightning/lightning.svg",
    );

    act(() => root.render(createElement(StaticAccountReceive, props(BOUND, 25_000))));
    expect(host.textContent).toContain("Copy Lightning Invoice");
    expect(host.querySelector("svg image")?.getAttribute("href")).toBe(
      "/icons/lightning/lightning.svg",
    );
    expect(host.textContent).not.toContain("Copy Bitcoin URI");
    const rows = [...host.querySelectorAll("[data-testid=deposit-generated-address]")];
    expect(rows.map((row) => row.getAttribute("data-address"))).toEqual([BOUND]);
  });
  it.each(["RGB", "SPARK"] as const)(
    "encodes the requested sats on %s and keeps the address row raw",
    (account) => {
      for (const [amount, expected] of [
        ["", "bc1qexample"],
        ["1,234", "bitcoin:bc1qexample?amount=0.00001234"],
        ["1", "bitcoin:bc1qexample?amount=0.00000001"],
        ["", "bc1qexample"],
      ]) {
        act(() =>
          root.render(
            createElement(StaticAccountReceive, {
              ...props(AMOUNTLESS),
              amount,
              btcSelectedAccount: account,
              currentMethod: "bitcoin_l1",
            }),
          ),
        );
        expect(host.querySelector("[data-qr-value]")?.getAttribute("data-qr-value")).toBe(expected);
        expect(host.querySelector("[data-address]")?.getAttribute("data-address")).toBe(
          "bc1qexample",
        );
      }
    },
  );
  it("switches network branding back to Kaleido for the universal QR", () => {
    act(() => root.render(createElement(StaticAccountReceive, props(AMOUNTLESS))));
    expect(host.querySelector("svg image")).not.toBeNull();
    act(() =>
      root.render(
        createElement(StaticAccountReceive, {
          ...props(AMOUNTLESS),
          preferUnifiedQr: true,
          currentMethod: "bitcoin_l1",
          result: {
            qrValue: BIP21,
            qrLabel: "Bitcoin URI",
            addresses: [{ network: "lightning", label: "Lightning Invoice", value: AMOUNTLESS }],
          } as never,
        }),
      ),
    );
    expect(host.querySelector("svg image")).toBeNull();
    expect(host.textContent).toContain("Copy Bitcoin URI");
  });
});
