/**
 * Carrier-value feature registry.
 *
 * Asset transfers on some networks ride on a Bitcoin "carrier" (a VTXO, a
 * Lightning payment, an anchor UTXO). Networks with an entry here get the
 * full treatment automatically wherever the activity item carries a
 * `btcAmountMsat`: the muted sub-line on the transaction card, the value row
 * in the expanded details, and the explainer modal.
 *
 * To enable the feature for a future asset network: add an entry here and
 * populate `btcAmountMsat` (+ optionally `vout`) when mapping its activity
 * items in use-activity-data.ts. Nothing else needs to change.
 */

import type { NetworkType } from "kaleido-ui";

export interface CarrierAssetInfo {
  /** Label of the value row in the expanded details (e.g. "VTXO Amount"). */
  rowLabel: string;
  /** Label of the value fact inside the explainer modal. */
  factLabel: string;
  /** Plain-language explainer shown in the modal. */
  explainer: string;
}

const CARRIER_ASSET_INFO: Partial<Record<NetworkType, CarrierAssetInfo>> = {
  Arkade: {
    rowLabel: "VTXO Amount",
    factLabel: "VTXO value",
    explainer:
      "Arkade assets live on a VTXO — a virtual Bitcoin output held off-chain. This is the amount of bitcoin in the VTXO that carries the asset. It moves together with the asset and isn't an extra cost.",
  },
  "RGB-LN": {
    rowLabel: "Carrier Value",
    factLabel: "Carried",
    explainer:
      "RGB assets travel inside a Lightning payment. This is the amount of bitcoin that payment moved to carry the asset transfer. It settles alongside the asset and isn't an extra cost.",
  },
  // RGB on-chain transfers anchor assets to a Bitcoin UTXO. The node's
  // transfer records don't expose the anchor's sats value yet, so these rows
  // light up as soon as the mapping can set btcAmountMsat.
  "RGB-L1": {
    rowLabel: "UTXO Amount",
    factLabel: "UTXO value",
    explainer:
      "RGB assets are anchored to a Bitcoin UTXO. This is the amount of bitcoin in the output that carries the asset. It moves together with the asset and isn't an extra cost.",
  },
};

/** Carrier config for a network, or null when the feature doesn't apply. */
export function getCarrierInfo(layer: NetworkType): CarrierAssetInfo | null {
  return CARRIER_ASSET_INFO[layer] ?? null;
}
