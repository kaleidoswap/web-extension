/**
 * rgb-lib-wasm beta.3 omits `recipientType` from `WasmInvoice.invoiceData()`.
 * The canonical recipient ID still carries the type (`wvout` for witness,
 * `utxob` for blinded), so normalize the explicit field when present and
 * otherwise infer it from that ID.
 */
export function inferRgbRecipientType(
  recipientId: unknown,
  explicitType?: unknown,
): string | undefined {
  if (typeof explicitType === "string" && explicitType.length > 0) return explicitType;
  if (typeof recipientId !== "string") return undefined;
  if (/(^|:)wvout:/i.test(recipientId)) return "Witness";
  if (/(^|:)utxob:/i.test(recipientId)) return "Blinded";
  return undefined;
}
