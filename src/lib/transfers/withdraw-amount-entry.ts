import type {
  WithdrawDecodedLnInvoice,
  WithdrawDecodedRgbInvoice,
  WithdrawDetectedAddressType,
} from "./withdraw-execution";

/**
 * Whether the send form is asking the user for an amount at all.
 *
 * Mirrors `WithdrawAmountInput`'s own `showAmountInput` rule (kaleido-ui): the
 * field is hidden when the destination already carries the amount — a BOLT11
 * invoice with a value, an RGB invoice with an assignment. The host needs the
 * same answer to decide whether to offer the sats/fiat switch, and the
 * component doesn't report it.
 */
export function isWithdrawAmountEnterable({
  addressType,
  decodedLnInvoice,
  decodedRgbInvoice,
}: {
  addressType: WithdrawDetectedAddressType;
  decodedLnInvoice: WithdrawDecodedLnInvoice | null;
  decodedRgbInvoice: WithdrawDecodedRgbInvoice | null;
}): boolean {
  switch (addressType) {
    case "bitcoin":
    case "spark":
    case "arkade":
    case "liquid":
    case "lightning-address":
    case "lnurl-pay":
      return true;
    case "rgb":
      return !decodedRgbInvoice?.assignment?.value;
    case "lightning":
      return !decodedLnInvoice?.amount && !decodedLnInvoice?.asset_amount;
    default:
      return false;
  }
}
