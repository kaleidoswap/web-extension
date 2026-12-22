/**
 * Plain-text "Copy details" payload for an Arkade Intents swap: every full id
 * (swap, lockup, claim/refund), the solver, both amounts, the timestamps and
 * the status — what support needs, in the user's language, nothing elided.
 */

import type { ArkadeIntentsSwapView } from "@/lib/runtime/background-api-protocol";
import { formatDateTime, formatSats } from "./format-sats";

/** Display form of a long id; the clipboard always gets the full value. */
export const shortId = (id: string) =>
  id.length > 20 ? `${id.slice(0, 10)}…${id.slice(-10)}` : id;

type Translate = (key: string, options?: Record<string, unknown>) => string;

export const INTENTS_PHASES = [
  "prepared",
  "funded",
  "settled",
  "refunded",
  "cancelled",
  "failed",
  "needs_recovery",
] as const;

export function intentsPhaseLabel(phase: string, t: Translate): string {
  return (INTENTS_PHASES as readonly string[]).includes(phase)
    ? t(`arkadeLive.phase.${phase}`)
    : phase;
}

/** Which label the terminal txid carries: a refund on refunded, a claim otherwise. */
export function resolvedTxidLabelKey(swap: Pick<ArkadeIntentsSwapView, "phase" | "direction">) {
  if (swap.phase === "refunded") return "arkadeLive.refundTx";
  return swap.direction === "receive" ? "arkadeLive.claimTx" : "arkadeLive.settleTx";
}

/** Once a swap is over, when its refund window opens is noise (the record keeps no refund time). */
const REFUND_WINDOW_IRRELEVANT: ReadonlySet<string> = new Set(["settled", "refunded", "cancelled"]);

export interface IntentsSwapDetailField {
  key: string;
  label: string;
  value: string;
  /** Full ids/hashes: rendered mono and tap-to-copy. */
  copyable?: boolean;
}

export function intentsSwapDetailFields(
  swap: ArkadeIntentsSwapView,
  t: Translate,
): IntentsSwapDetailField[] {
  const fields: IntentsSwapDetailField[] = [
    {
      key: "status",
      label: t("arkadeLive.detailStatus"),
      value: intentsPhaseLabel(swap.phase, t),
    },
    {
      key: "direction",
      label: t("arkadeLive.detailDirection"),
      value: swap.direction === "send" ? t("paymentsUx.dirArkToLn") : t("paymentsUx.dirLnToArk"),
    },
    { key: "swapId", label: t("paymentsUx.swapId"), value: swap.id, copyable: true },
    {
      key: "youPay",
      label: t("arkadeLive.detailYouPay"),
      value: `${formatSats(swap.fromAmountSats)} sat`,
    },
    {
      key: "youReceive",
      label: t("arkadeLive.detailYouReceive"),
      value: `${formatSats(swap.toAmountSats)} sat`,
    },
    { key: "fee", label: t("arkadeLive.solverFee"), value: `${formatSats(swap.feeSats)} sat` },
  ];
  if (swap.fundingTxid) {
    fields.push({
      key: "lockupTx",
      label: t("arkadeLive.lockupTx"),
      value: swap.fundingTxid,
      copyable: true,
    });
  }
  if (swap.resolvedTxid) {
    fields.push({
      key: "resolvedTx",
      label: t(resolvedTxidLabelKey(swap)),
      value: swap.resolvedTxid,
      copyable: true,
    });
  }
  if (swap.solverPubkey) {
    fields.push({
      key: "solver",
      label: t("arkadeLive.solver"),
      value: swap.solverPubkey,
      copyable: true,
    });
  }
  if (swap.invoice) {
    fields.push({
      key: "invoice",
      label: t("arkadeLive.detailInvoice"),
      value: swap.invoice,
      copyable: true,
    });
  }
  if (swap.createdAt) {
    fields.push({
      key: "created",
      label: t("arkadeLive.detailCreated"),
      value: formatDateTime(swap.createdAt),
    });
  }
  if (swap.invoiceExpiresAt) {
    fields.push({
      key: "invoiceExpires",
      label: t("arkadeLive.detailInvoiceExpires"),
      value: formatDateTime(swap.invoiceExpiresAt),
    });
  }
  if (
    !REFUND_WINDOW_IRRELEVANT.has(swap.phase) &&
    typeof swap.refundLocktime === "number" &&
    swap.refundLocktime > 0
  ) {
    fields.push({
      key: "refundFrom",
      label: t("arkadeLive.detailRefundFrom"),
      value: formatDateTime(Number(swap.refundLocktime)),
    });
  }
  if (swap.failureReason) {
    fields.push({ key: "error", label: t("arkadeLive.detailError"), value: swap.failureReason });
  }
  return fields;
}

export function buildIntentsSwapDetailsText(swap: ArkadeIntentsSwapView, t: Translate): string {
  return [
    t("arkadeLive.swapDetailTitle"),
    // Support reads the raw phase too; the screen shows only the label.
    ...intentsSwapDetailFields(swap, t).map((field) =>
      field.key === "status"
        ? `${field.label}: ${field.value} (${swap.phase})`
        : `${field.label}: ${field.value}`,
    ),
  ].join("\n");
}
