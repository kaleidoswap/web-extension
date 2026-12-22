import type { ExternalLightningNode } from "@/background/external-lightning-node";

export type LightningDepositRoute = "rln" | "nwc" | "configure";

export function resolveLightningDepositProvider(params: {
  selectedNode: ExternalLightningNode | null;
  rlnConnected: boolean;
  nwcConnected: boolean;
  nwcCanCreateInvoice: boolean;
}): { label: "Lightning"; route: LightningDepositRoute } {
  if (params.selectedNode === "rln" && params.rlnConnected) {
    return { label: "Lightning", route: "rln" };
  }
  if (
    (params.selectedNode === "nwc" || params.selectedNode === "lnd") &&
    params.nwcConnected &&
    params.nwcCanCreateInvoice
  ) {
    return { label: "Lightning", route: "nwc" };
  }
  return { label: "Lightning", route: "configure" };
}

export function resolveLightningWithdrawBalance(params: {
  selectedNode: ExternalLightningNode | null;
  rlnSpendableSats?: number;
  nwcSpendableSats?: number;
}): number | undefined {
  return params.selectedNode === "rln"
    ? params.rlnSpendableSats
    : params.selectedNode === "nwc" || params.selectedNode === "lnd"
      ? params.nwcSpendableSats
      : undefined;
}

export function shouldShowLightningAddress(params: {
  isBitcoin: boolean;
  network: string;
  externalRoute: LightningDepositRoute;
  account: string;
}): boolean {
  if (!params.isBitcoin) return false;
  if (params.network === "spark") return true;
  return (
    params.network === "lightning" && (params.externalRoute === "rln" || params.account === "SPARK")
  );
}

/**
 * What to call the RGB account on the receive screen.
 *
 * The account slot covers two different wallets: the node-less RGB wallet, and
 * the same wallet with an RLN node attached that adds Lightning. Naming it
 * "RLN" regardless claims a node that may not be there; naming it "Lightning
 * node" says nothing about *which* node, since that is equally true of a node
 * the user points us at. So the name follows what is actually connected.
 */
export function resolveRgbAccountTitle(params: {
  /** Which Lightning node the wallet is pointed at, if any. */
  externalRoute: LightningDepositRoute;
  /** The RLN node account specifically — not the node-less RGB wallet. */
  rlnConnected: boolean;
}): string {
  // An external node is the destination whoever configured it chose, so it wins
  // over our own RLN even if that is also up.
  if (params.externalRoute === "nwc") return "Lightning node";
  return params.rlnConnected ? "RLN" : "RGB";
}
