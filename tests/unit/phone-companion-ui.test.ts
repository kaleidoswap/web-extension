// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PhoneCompanion from "@/components/PhoneCompanion";
import { i18nReady } from "@/i18n";
import { confirmAction } from "@/lib/confirm-action";
import * as companion from "@/lib/runtime/phone-companion";

vi.mock("@/lib/confirm-action", () => ({ confirmAction: vi.fn() }));
vi.mock("@/lib/runtime/phone-companion", () => ({
  disconnectPhoneCompanion: vi.fn(),
  getPhoneCompanion: vi.fn(),
  getPhonePayment: vi.fn(),
  payPhoneInvoice: vi.fn(),
  startPhonePairing: vi.fn(),
}));

let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  await i18nReady;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.resetAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(companion.getPhoneCompanion).mockResolvedValue({
    status: "connected",
    name: "Rate",
    network: "signet",
  });
  vi.mocked(companion.getPhonePayment).mockResolvedValue(null);
});

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(() => root.render(createElement(PhoneCompanion)));
}

function button(label: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!match) throw new Error("Missing button " + label);
  return match;
}

it("restores a pending request and checks its status without resubmitting the invoice", async () => {
  vi.mocked(companion.getPhonePayment).mockResolvedValueOnce({ status: "pending" });
  await render();
  expect(host.textContent).toContain("Waiting for the phone");
  expect(button("Request approval on phone").disabled).toBe(true);
  vi.mocked(companion.getPhonePayment).mockResolvedValue({
    status: "succeeded",
    txid: "example-txid",
  });
  await act(() => button("Check status").click());
  expect(host.textContent).toContain("example-txid");
  expect(companion.payPhoneInvoice).not.toHaveBeenCalled();
});

it("requires confirmation before disconnecting a paired phone", async () => {
  await render();
  vi.mocked(confirmAction).mockResolvedValueOnce(false);
  await act(() => button("Disconnect phone").click());
  expect(companion.disconnectPhoneCompanion).not.toHaveBeenCalled();
  vi.mocked(confirmAction).mockResolvedValueOnce(true);
  await act(() => button("Disconnect phone").click());
  expect(companion.disconnectPhoneCompanion).toHaveBeenCalledOnce();
});

it("submits the invoice once for approval and displays the returned transaction ID", async () => {
  const invoice = "rgb:example-invoice";
  const txid = "ab".repeat(32);
  vi.mocked(companion.payPhoneInvoice).mockResolvedValue({ status: "succeeded", txid });
  await render();
  const input = host.querySelector<HTMLInputElement>("#phone-invoice")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(() => {
    setValue.call(input, invoice);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(() => button("Request approval on phone").click());
  expect(companion.payPhoneInvoice).toHaveBeenCalledTimes(1);
  expect(companion.payPhoneInvoice).toHaveBeenCalledWith(invoice);
  expect(host.textContent).toContain(txid);
  expect(input.value).toBe("");
});
