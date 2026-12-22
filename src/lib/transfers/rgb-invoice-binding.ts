/**
 * A dApp send names the recipient, asset and amount the user approves; the
 * invoice it may pass alongside decides where the funds go. Refuse an invoice
 * that disagrees with what is shown, and return the recipient the invoice pays
 * so the confirmation shows it even when the dApp named the invoice itself.
 */
export interface RgbInvoiceDecoder {
  decodeRgbInvoice?: (params: { invoice: string }) => Promise<unknown>;
}

export async function assertInvoiceMatchesSend(
  adapter: RgbInvoiceDecoder,
  invoice: string,
  approved: { recipientId: string; assetId: string; amount: number },
): Promise<{ recipientId: string; transportEndpoints: unknown }> {
  if (!adapter.decodeRgbInvoice)
    throw new Error("RGB invoice decoding not supported by the RGB wallet");
  let decoded: Record<string, unknown>;
  try {
    decoded = ((await adapter.decodeRgbInvoice({ invoice })) ?? {}) as Record<string, unknown>;
  } catch (error) {
    throw new Error("Invalid RGB invoice format", { cause: error });
  }
  const recipientId = decoded.recipient_id;
  if (typeof recipientId !== "string" || !recipientId) {
    throw new Error("The invoice names no recipient");
  }
  if (approved.recipientId !== invoice && recipientId !== approved.recipientId) {
    throw new Error("The invoice pays a different recipient than the one to approve");
  }
  if (decoded.asset_id && decoded.asset_id !== approved.assetId) {
    throw new Error("The invoice is for a different asset than the one to approve");
  }
  const assignment = decoded.assignment as { type?: string; value?: number } | null | undefined;
  if (
    assignment?.type === "Fungible" &&
    Number(assignment.value) > 0 &&
    Number(assignment.value) !== approved.amount
  ) {
    throw new Error("The invoice asks for a different amount than the one to approve");
  }
  return {
    recipientId,
    // Keep relay authority bound to the decoded invoice. The caller validates
    // and canonicalizes this unknown value before confirmation or adapter use.
    transportEndpoints: decoded.transport_endpoints ?? decoded.transportEndpoints ?? [],
  };
}
