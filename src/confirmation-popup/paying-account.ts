type Translate = (key: string, options?: Record<string, unknown>) => string;

/** Account names for the protocol id the background reports as the paying layer. */
const LAYER_LABELS: Record<string, string> = {
  SPARK: "Spark",
  ARKADE: "Arkade",
  LIQUID: "Liquid",
  BARK: "Bark",
  RGB_L1: "RGB",
  RGB_LN: "Lightning node",
  RGB: "Lightning node",
};

export function layerLabel(layer: string): string {
  return LAYER_LABELS[layer] ?? layer;
}

const PAY_TYPES = new Set([
  "WEBLN_SEND_PAYMENT",
  "REQUEST_PAYMENT",
  "ASSET_SEND_REQUEST",
  "RGB_LN_PAY_INVOICE",
  "WEBBTC_SEND_TRANSACTION",
  "RGB_CREATE_UTXOS",
  "RGB_BURN_ASSET",
  "RGB_BUY_INSTANT_OFFER",
]);

const RECEIVE_TYPES = new Set([
  "WEBLN_MAKE_INVOICE",
  "LNURL_WITHDRAW",
  "LNURL_CHANNEL",
  "CREATE_RGB_INVOICE",
  "RGB_LN_MAKE_INVOICE",
  "RGB_ISSUE_ASSET",
  "RGB_CREATE_REVERSE_SWAP",
]);

/**
 * The row naming the account a prompt pays from or receives to. `layer` is set
 * by the background when it builds the request, never taken from the page.
 */
export function payingAccountRow(
  type: string,
  layer: unknown,
  t: Translate,
): { label: string; value: string } | null {
  if (typeof layer !== "string" || !layer) return null;
  const key = PAY_TYPES.has(type)
    ? "confirmation.payingAccount.paidFrom"
    : RECEIVE_TYPES.has(type)
      ? "confirmation.payingAccount.receivedTo"
      : "confirmation.payingAccount.wallet";
  return { label: t(key), value: layerLabel(layer) };
}
