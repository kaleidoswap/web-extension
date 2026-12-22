// @vitest-environment jsdom
// Cover Lightning invoice creation, refund status, swap identifiers and translations.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  quoteArkadeIntentsReceive: vi.fn(),
  claimArkadeIntentsReceive: vi.fn(),
  listArkadeIntentsSwaps: vi.fn(),
}));

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  quoteArkadeIntentsReceive: harness.quoteArkadeIntentsReceive,
  claimArkadeIntentsReceive: harness.claimArkadeIntentsReceive,
  listArkadeIntentsSwaps: harness.listArkadeIntentsSwaps,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: "it" },
  }),
  initReactI18next: { type: "3rdParty", init: () => {} },
  Trans: ({ children }: { children: unknown }) => children,
}));

vi.mock("kaleido-ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("kaleido-ui")>()),
  QrCode: ({ value }: { value: string }) =>
    createElement("div", { "data-testid": "qr", "data-value": value }),
}));

import { ArkadeIntentsReceiveInvoice } from "@/components/intents/ArkadeIntentsReceiveInvoice";
import { deriveIntentsReceiveStage } from "@/lib/intents/receive-status";
import { formatSatsNumber } from "@/lib/intents/format-sats";
import {
  buildIntentsSwapDetailsText,
  intentsSwapDetailFields,
  resolvedTxidLabelKey,
} from "@/lib/intents/swap-details-text";
import { mapStatusToBadge, mapStatusToListStatus } from "@/components/activity/formatters";
import { resolveReceiveRoutes } from "@/lib/transfers/route-resolver";
import { installWebSocketSendGuard } from "@/background/websocket-guard";
import { localizeCompositeForTest } from "@/i18n/dom-localizer";
import { ensureStaticTranslations } from "@/i18n/static/runtime";
import type { ArkadeIntentsSwapView } from "@/lib/runtime/background-api-protocol";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LOCKUP = "171d5760aa11bb22cc33dd44ee55ff6600112233445566778899aabbc70c2a9d";
const REFUND = "5bb64efc00112233445566778899aabbccddeeff00112233445566d0605eff";
const SOLVER = "2183da8692e3ba0f96656b3bf84c59cd7e47b2e786a398a49390ce86e4d87346";
const BOLT11 = "lntbs101u1pexamplehold0invoice0for0tests0only";

const swap = (over: Partial<ArkadeIntentsSwapView> = {}): ArkadeIntentsSwapView => ({
  id: "f677a1180518b2a03cbfd1d8bbc2394295d42ea9dfd5c3c952dbc572c54584de",
  direction: "send",
  phase: "refunded",
  createdAt: 1_790_000_000,
  fromAmountSats: 10_100,
  toAmountSats: 10_000,
  feeSats: 100,
  refundLocktime: 1_790_005_400,
  fundingTxid: LOCKUP,
  resolvedTxid: REFUND,
  solverPubkey: SOLVER,
  ...over,
});

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key} ${JSON.stringify(options)}` : key;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  harness.quoteArkadeIntentsReceive.mockReset();
  harness.claimArkadeIntentsReceive.mockReset().mockResolvedValue({ phase: "funded" });
  harness.listArkadeIntentsSwaps.mockReset().mockResolvedValue({ swaps: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const q = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};

describe("formatSatsNumber", () => {
  it("groups with the UI language (it → 10.100, en → 10,100)", () => {
    expect(formatSatsNumber(10_100, "it")).toBe("10.100");
    expect(formatSatsNumber(10_100, "en")).toBe("10,100");
    expect(formatSatsNumber(10_100, "not-a-locale-$$")).toMatch(/10.100/);
  });
});

describe("deriveIntentsReceiveStage", () => {
  const expiry = 2_000;
  it("follows awaiting → paid/claiming → completed", () => {
    expect(deriveIntentsReceiveStage(undefined, expiry, 1_000).kind).toBe("awaiting_payment");
    // Armed but the solver has not locked anything: still waiting on the payer.
    expect(
      deriveIntentsReceiveStage(
        swap({ direction: "receive", phase: "funded", managerState: "pending" }),
        expiry,
        1_000,
      ).kind,
    ).toBe("awaiting_payment");
    expect(
      deriveIntentsReceiveStage(
        swap({ direction: "receive", phase: "funded", managerState: "claimable" }),
        expiry,
        1_000,
      ).kind,
    ).toBe("claiming");
    expect(
      deriveIntentsReceiveStage(swap({ direction: "receive", phase: "settled" }), expiry, 1_000),
    ).toEqual({ kind: "completed", txid: REFUND });
  });
  it("separates an unpaid expiry from a failure", () => {
    expect(deriveIntentsReceiveStage(undefined, expiry, 3_000).kind).toBe("expired");
    expect(
      deriveIntentsReceiveStage(swap({ direction: "receive", phase: "cancelled" }), expiry, 3_000)
        .kind,
    ).toBe("expired");
    expect(
      deriveIntentsReceiveStage(swap({ direction: "receive", phase: "failed" }), expiry, 1_000)
        .kind,
    ).toBe("failed");
  });
});

describe("ArkadeIntentsReceiveInvoice", () => {
  const quote = {
    rfqId: "rfq-1",
    invoice: BOLT11,
    payAmountSats: 10_100,
    expectedAmountSats: 10_000,
    invoiceExpiresAt: Math.floor(Date.now() / 1000) + 1800,
  };

  it("asks the solver for the exact-out invoice and shows a real bolt11 screen", async () => {
    harness.quoteArkadeIntentsReceive.mockResolvedValue(quote);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    act(() =>
      root.render(createElement(ArkadeIntentsReceiveInvoice, { amountSats: 10_000, onBack() {} })),
    );
    await flush();

    expect(harness.quoteArkadeIntentsReceive).toHaveBeenCalledWith(10_000);
    expect(q("intents-receive-bolt11")?.getAttribute("data-value")).toBe(BOLT11);
    expect(q("qr")?.getAttribute("data-value")).toBe(`lightning:${BOLT11.toUpperCase()}`);
    // Italian grouping on both legs.
    expect(q("intents-receive-summary")?.textContent).toContain("10.000");
    expect(container.textContent).toContain("10.100 sat");
    expect(q("intents-receive-status")?.getAttribute("data-stage")).toBe("awaiting_payment");
    expect(container.textContent).toContain("arkadeLive.expiresIn");

    await act(async () => {
      (q("intents-receive-copy") as HTMLElement).click();
    });
    expect(writeText).toHaveBeenCalledWith(BOLT11);
  });

  it("moves to claiming once the solver locks the sats, then to completed", async () => {
    harness.quoteArkadeIntentsReceive.mockResolvedValue(quote);
    harness.listArkadeIntentsSwaps.mockResolvedValue({
      swaps: [
        swap({ id: "rfq-1", direction: "receive", phase: "funded", managerState: "claimable" }),
      ],
    });
    act(() =>
      root.render(
        createElement(ArkadeIntentsReceiveInvoice, { amountSats: 10_000, onBack() {}, pollMs: 20 }),
      ),
    );
    await flush();
    await flush();
    expect(q("intents-receive-status")?.getAttribute("data-stage")).toBe("claiming");
    expect(harness.claimArkadeIntentsReceive).toHaveBeenCalledWith("rfq-1");

    harness.listArkadeIntentsSwaps.mockResolvedValue({
      swaps: [swap({ id: "rfq-1", direction: "receive", phase: "settled" })],
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    await flush();
    expect(q("intents-receive-status")?.getAttribute("data-stage")).toBe("completed");
  });

  it("explains a refused quote instead of falling back to a plain address", async () => {
    harness.quoteArkadeIntentsReceive.mockRejectedValue(
      new Error("solver refused: amount_out_of_range"),
    );
    act(() =>
      root.render(createElement(ArkadeIntentsReceiveInvoice, { amountSats: 5, onBack() {} })),
    );
    await flush();
    expect(q("intents-receive-error")?.textContent).toContain(
      "walletUx.arkadeLightningAmountOutOfRange",
    );
    expect(q("intents-receive-bolt11")).toBeNull();
  });
});

describe("swap details", () => {
  it("copies every full id, the solver, amounts, timestamps and status", () => {
    const text = buildIntentsSwapDetailsText(swap(), t);
    for (const value of [swap().id, LOCKUP, REFUND, SOLVER]) expect(text).toContain(value);
    expect(text).toContain("arkadeLive.phase.refunded (refunded)");
    expect(text).toContain("arkadeLive.detailCreated");
    expect(text).not.toContain("arkadeLive.detailRefundFrom");
    expect(text).toMatch(/10.100 sat/);
  });
  it("labels the terminal txid by what it was", () => {
    expect(resolvedTxidLabelKey({ phase: "refunded", direction: "send" })).toBe(
      "arkadeLive.refundTx",
    );
    expect(resolvedTxidLabelKey({ phase: "settled", direction: "receive" })).toBe(
      "arkadeLive.claimTx",
    );
    const copyable = intentsSwapDetailFields(swap(), t).filter((f) => f.copyable);
    expect(copyable.map((f) => f.value)).toEqual([swap().id, LOCKUP, REFUND, SOLVER]);
  });
});

describe("refunded activity status", () => {
  it("is neutral on the row and never reaches StatusBadge as an unknown value", () => {
    expect(mapStatusToListStatus("refunded")).toBe("refunded");
    expect(mapStatusToListStatus("failed")).toBe("failed");
    expect(mapStatusToBadge("refunded")).toBe("pending");
  });
});

describe("Cambia sheet: Lightning invoice → Arkade", () => {
  const accounts = {
    RGB: false,
    RGB_L1: false,
    SPARK: true,
    ARKADE: true,
    BARK: false,
    LIQUID: false,
  };
  const arkadeLn = (arkadeIntentsReceive?: "available" | "unavailable") =>
    resolveReceiveRoutes({
      assetFamily: "BTC",
      accounts,
      isLightningAvailable: false,
      arkadeIntentsReceive,
    }).find((r) => r.account === "ARKADE" && r.method === "lightning");

  it("is offered before an amount when Intents is on and the solver is live", () => {
    expect(arkadeLn("available")?.enabled).toBe(true);
  });
  it("asks for the amount itself while availability is unknown, and is off when unavailable", () => {
    expect(arkadeLn(undefined)?.enabled).toBe(true);
    expect(arkadeLn("unavailable")?.disabledReason).toBe("Intents unavailable");
  });
});

describe("WebSocket send guard", () => {
  it("drops sends on CLOSING/CLOSED sockets and keeps native behaviour otherwise", () => {
    const sent: unknown[] = [];
    class FakeSocket {
      readyState = 1;
      send(data: unknown) {
        if (this.readyState === 0) throw new Error("InvalidStateError");
        sent.push(data);
      }
    }
    const dropped: number[] = [];
    expect(installWebSocketSendGuard(FakeSocket, (s) => dropped.push(s))).toBe(true);
    expect(installWebSocketSendGuard(FakeSocket)).toBe(false);
    const socket = new FakeSocket();
    socket.send("a");
    socket.readyState = 2;
    socket.send("b");
    socket.readyState = 3;
    socket.send("c");
    socket.readyState = 0;
    expect(() => socket.send("d")).toThrow("InvalidStateError");
    expect(sent).toEqual(["a"]);
    expect(dropped).toEqual([2, 3]);
  });
});

describe("DOM localizer composite", () => {
  it("rewrites kaleido-ui's split 'Receive a new … asset' sentence per language", async () => {
    await ensureStaticTranslations("it");
    const p = document.createElement("p");
    const head = document.createTextNode("Receive a new ");
    const list = document.createTextNode("RGB, SPARK, ARKADE, LIQUID");
    const tail = document.createTextNode(" asset");
    p.append(head, list, tail);
    document.body.appendChild(p);
    expect(localizeCompositeForTest(head, "it")).toBe(true);
    expect(p.textContent).toBe("Ricevi un nuovo asset RGB, SPARK, ARKADE, LIQUID");
    // Switching back restores the English original.
    expect(localizeCompositeForTest(tail, "en")).toBe(true);
    expect(p.textContent).toBe("Receive a new RGB, SPARK, ARKADE, LIQUID asset");
    p.remove();
  });
});
