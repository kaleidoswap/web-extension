import type { BtcUnifiedReceiveResult, DepositNetworkKey } from "kaleido-ui";
import type { TransferMethod } from "@/lib/wallet/routing";

type ReceiveAddress = BtcUnifiedReceiveResult["addresses"][number];

/** The receive-row network key each transfer method lands on. */
const METHOD_ROW_NETWORK: Record<TransferMethod, DepositNetworkKey> = {
  lightning: "lightning",
  submarine_swap: "lightning",
  maker_submarine: "lightning",
  bitcoin_l1: "onchain",
  // Arkade's boarding address is an on-chain address; it's unambiguous because
  // a result only ever carries one account's rows.
  boarding: "onchain",
  spark: "spark",
  arkade: "arkade",
  // kaleido-ui has no key for Bark yet; its VTXO rail renders under the
  // Arkade row until it does.
  bark: "arkade",
  liquid: "liquid",
  rgb_l1: "onchain",
};

/**
 * The address row a picked transfer method corresponds to, so choosing a method
 * can promote that rail to the QR and the primary copy button.
 *
 * Returns `undefined` when the rail isn't in this result — which happens for
 * genuinely amount-gated rails (an Intents swap can't issue an amountless invoice) and
 * when a backend call failed. Callers should fall back to the result's own
 * `qrValue` rather than showing nothing.
 */
export function findAddressForMethod(
  addresses: ReceiveAddress[],
  method: TransferMethod,
): ReceiveAddress | undefined {
  const network = METHOD_ROW_NETWORK[method];
  const matches = addresses.filter((address) => address.network === network);
  if (matches.length <= 1) return matches[0];
  // Spark carries both a reusable address and (once an amount is entered) an
  // amount-bound invoice. Prefer the invoice — it's the more specific request.
  return matches.find((address) => address.label === "Spark Invoice") ?? matches[0];
}

/**
 * The value the receive QR should carry for the rail the user picked.
 *
 * A destination pick ("By account") keeps the unified URI; a rail pick narrows
 * to that rail's address. Used both on first render and whenever the result is
 * regenerated (e.g. an amount was entered and the invoice re-issued) — falling
 * back to the unified URI there silently swapped a Lightning invoice for a
 * Bitcoin URI the moment the user typed an amount.
 */
export function resolveReceiveQrValue(
  result: BtcUnifiedReceiveResult,
  method: TransferMethod,
  preferUnifiedQr: boolean,
): string {
  if (preferUnifiedQr) return result.qrValue;
  return findAddressForMethod(result.addresses, method)?.value ?? result.qrValue;
}

export function resolveDepositAddressLabel(args: {
  network: DepositNetworkKey;
  arkSubMode: "ark" | "boarding";
  amount: string;
}): string {
  const { network, arkSubMode, amount } = args;

  if (network === "spark") {
    return amount.trim() ? "Spark Invoice" : "Spark Address";
  }

  if (network === "arkade") {
    return arkSubMode === "boarding" ? "Boarding Address" : "Arkade Address";
  }

  if (network === "lightning") {
    return "Lightning Invoice";
  }

  return "Deposit Address";
}

export function shouldUseStaticReceivePanel(
  network: DepositNetworkKey,
): network is Extract<DepositNetworkKey, "spark" | "arkade"> {
  return network === "spark" || network === "arkade";
}
