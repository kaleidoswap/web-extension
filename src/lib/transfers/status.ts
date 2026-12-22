export type TransferSummaryStatus = "confirmed" | "pending" | "failed";
export type InvoiceLifecycleStatus = "pending" | "succeeded" | "failed" | "expired" | null;
/** "unknown": the status lookup itself failed — stop polling, the outcome is ambiguous. */
export type PaymentLifecycleStatus = "pending" | "confirmed" | "failed" | "unknown" | null;

export function normalizeInvoiceLifecycleStatus(status?: string | null): InvoiceLifecycleStatus {
  if (!status) return null;

  switch (status.toLowerCase()) {
    case "succeeded":
    case "confirmed":
    case "completed":
      return "succeeded";
    case "failed":
      return "failed";
    case "expired":
      return "expired";
    default:
      return "pending";
  }
}

export function isInvoiceTerminalStatus(status?: string | null): boolean {
  const normalized = normalizeInvoiceLifecycleStatus(status);
  return normalized === "succeeded" || normalized === "failed" || normalized === "expired";
}

export function getInvoiceStatusToneClass(status?: string | null): string {
  switch (normalizeInvoiceLifecycleStatus(status)) {
    case "pending":
      return "text-warning";
    case "succeeded":
      return "text-primary";
    case "failed":
      return "text-danger";
    case "expired":
      return "text-danger";
    default:
      return "text-muted-foreground";
  }
}

export function getInvoiceFailureLabel(status?: string | null): "expired" | "failed" {
  return normalizeInvoiceLifecycleStatus(status) === "expired" ? "expired" : "failed";
}

export function normalizePaymentLifecycleStatus(status?: string | null): PaymentLifecycleStatus {
  if (!status) return null;

  switch (status.toLowerCase()) {
    case "confirmed":
    case "completed":
    case "settled":
    case "succeeded":
      return "confirmed";
    case "failed":
    case "cancelled":
    case "expired":
      return "failed";
    case "unknown":
      return "unknown";
    default:
      return "pending";
  }
}

export function normalizePaymentSummaryStatus(status?: string | null): TransferSummaryStatus {
  const normalized = normalizePaymentLifecycleStatus(status);

  if (normalized === "confirmed") return "confirmed";
  if (normalized === "failed") return "failed";
  return "pending";
}

export function normalizeTransferSummaryStatus(status?: string | null): TransferSummaryStatus {
  if (!status) return "pending";

  switch (status.toLowerCase()) {
    case "confirmed":
    case "completed":
    case "preconfirmed":
    case "settled":
    case "succeeded":
    case "swept":
      return "confirmed";
    case "cancelled":
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

export function normalizeUnifiedTransactionSummaryStatus(
  status?: string | null,
): TransferSummaryStatus {
  if (!status) return "pending";

  switch (status.toLowerCase()) {
    case "confirmed":
      return "confirmed";
    case "cancelled":
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}
