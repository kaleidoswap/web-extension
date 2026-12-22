import type { ProtocolType } from "@/protocols/types/base";

export type AccountId = "RGB" | "RGB_L1" | "SPARK" | "ARKADE" | "BARK" | "LIQUID";
import type { AssetFamily } from "@/types/wallet";

export type { AssetFamily };

/**
 * Which account catches an incoming BTC receive.
 *
 * The deposit screen collapses the user's account choice into this value, so
 * the union must cover every account that can catch a BTC receive — anything
 * outside it silently becomes RGB. LIQUID is excluded on purpose: it is its
 * own asset rail, selected separately.
 */
export type BtcReceiveAccount = Extract<AccountId, "RGB" | "RGB_L1" | "SPARK" | "ARKADE">;

/**
 * Bridge between the extension's internal account identity and the wallet-engine
 * `ProtocolType`. Two distinct RGB accounts exist:
 *  - `"RGB"`    = RGB over an rgb-lightning-node → engine `"RGB_LN"`. The id
 *    stays `"RGB"` (not renamed) so installs predating the engine's RGB→RGB_LN
 *    split keep working with zero storage migration.
 *  - `"RGB_L1"` = node-less RGB on-chain (rgb-lib WASM) → engine `"RGB_L1"`
 *    (identity map; the id already matches the engine name).
 * Apply only at the engine seam — never persist the engine id for `"RGB"`.
 */
export function toEngineProtocol(id: AccountId | "BTC"): ProtocolType;
export function toEngineProtocol(
  id: AccountId | "BTC" | null | undefined,
): ProtocolType | undefined;
export function toEngineProtocol(
  id: AccountId | "BTC" | null | undefined,
): ProtocolType | undefined {
  if (id == null) return undefined;
  return id === "RGB" ? "RGB_LN" : id;
}

export function fromEngineProtocol(p: ProtocolType): AccountId | "BTC" {
  if (p === "RGB_LN") return "RGB";
  // "RGB_L1" maps straight through to the distinct on-chain account id.
  return p as AccountId | "BTC";
}

/**
 * True when a (possibly persisted) value denotes the RGB-over-Lightning account.
 * Accepts both the legacy `"RGB"` written by installs predating the engine's
 * RGB→RGB_LN split and the current `"RGB_LN"`. Specific to the RGB_LN account —
 * does NOT match the distinct `"RGB_L1"` on-chain account.
 */
export function isRgbProtocolValue(value: unknown): boolean {
  return value === "RGB" || value === "RGB_LN";
}
export type TransferMethod =
  | "bitcoin_l1"
  | "lightning"
  | "spark"
  | "arkade"
  | "bark"
  | "boarding"
  | "submarine_swap"
  | "maker_submarine"
  | "rgb_l1"
  | "liquid";

export interface AccountMeta {
  id: AccountId;
  shortLabel: string;
  title: string;
  description: string;
  accentText: string;
  accentBg: string;
  accentBorder: string;
  supportedFamilies: AssetFamily[];
  capabilityBullets: string[];
}

export interface MethodMeta {
  id: TransferMethod;
  label: string;
  summary: string;
  eta: string;
  feeHint: string;
}

export const ACCOUNT_META: Record<AccountId, AccountMeta> = {
  RGB: {
    id: "RGB",
    shortLabel: "RLN",
    title: "Lightning node",
    description: "Your own Lightning channels, plus RGB assets that move over Lightning.",
    accentText: "text-primary",
    accentBg: "bg-primary/10",
    accentBorder: "border-primary/25",
    supportedFamilies: ["BTC", "RGB"],
    capabilityBullets: ["BTC on-chain", "BTC Lightning", "RGB on-chain", "RGB Lightning"],
  },
  RGB_L1: {
    id: "RGB_L1",
    shortLabel: "RGB L1",
    title: "RGB",
    description: "Self-custodial Bitcoin and RGB assets on-chain. No node to run.",
    accentText: "text-primary",
    accentBg: "bg-primary/10",
    accentBorder: "border-primary/25",
    supportedFamilies: ["BTC", "RGB"],
    capabilityBullets: ["BTC on-chain", "RGB on-chain", "Node-less (rgb-lib)"],
  },
  SPARK: {
    id: "SPARK",
    shortLabel: "Spark",
    title: "Spark",
    description: "Instant transfers to anyone with a Spark address.",
    accentText: "text-info",
    accentBg: "bg-info/10",
    accentBorder: "border-info/25",
    supportedFamilies: ["BTC", "SPARK"],
    capabilityBullets: ["BTC in Spark", "Spark-native assets", "Fast account-to-account transfers"],
  },
  ARKADE: {
    id: "ARKADE",
    shortLabel: "Arkade",
    title: "Arkade",
    description: "Instant transfers and programmable assets for trading.",
    accentText: "text-network-arkade",
    accentBg: "bg-network-arkade/10",
    accentBorder: "border-network-arkade/25",
    supportedFamilies: ["BTC", "ARKADE"],
    capabilityBullets: ["BTC in Arkade", "Arkade-native assets", "Arkade transfers and boarding"],
  },
  BARK: {
    id: "BARK",
    shortLabel: "Bark",
    title: "Bark",
    description: "Instant Bitcoin over Bark, with Lightning in and out.",
    accentText: "text-network-arkade",
    accentBg: "bg-network-arkade/10",
    accentBorder: "border-network-arkade/25",
    supportedFamilies: ["BTC"],
    capabilityBullets: ["BTC in Bark", "Lightning send and receive", "Board and offboard"],
  },
  LIQUID: {
    id: "LIQUID",
    shortLabel: "Liquid",
    title: "Liquid",
    description: "USDt and other Liquid assets. Amounts are confidential.",
    accentText: "text-network-liquid",
    accentBg: "bg-network-liquid/10",
    accentBorder: "border-network-liquid/25",
    supportedFamilies: ["LIQUID"],
    capabilityBullets: [
      "L-BTC on Liquid",
      "Liquid assets (USDt)",
      "Confidential, ~1-min settlement",
    ],
  },
};

export const METHOD_META: Record<TransferMethod, MethodMeta> = {
  bitcoin_l1: {
    id: "bitcoin_l1",
    label: "Bitcoin address",
    summary: "Standard on-chain BTC transfer.",
    eta: "slower settlement",
    feeHint: "on-chain fee",
  },
  lightning: {
    id: "lightning",
    label: "Lightning invoice",
    summary: "Fast payment over Lightning.",
    eta: "instant when liquidity is available",
    feeHint: "low routing fee",
  },
  spark: {
    id: "spark",
    label: "Spark transfer",
    summary: "Funds land directly in the Spark account.",
    eta: "instant",
    feeHint: "minimal network fee",
  },
  arkade: {
    id: "arkade",
    label: "Arkade transfer",
    summary: "Funds land directly in the Arkade account.",
    eta: "fast",
    feeHint: "account fee",
  },
  bark: {
    id: "bark",
    label: "Bark transfer",
    summary: "Funds land directly in the Bark account as a VTXO.",
    eta: "instant",
    feeHint: "account fee",
  },
  boarding: {
    id: "boarding",
    label: "Boarding",
    summary: "Send on-chain BTC into Arkade.",
    eta: "1+ confirmations",
    feeHint: "on-chain fee",
  },
  submarine_swap: {
    id: "submarine_swap",
    label: "LN via Intents swap",
    summary:
      "Funds an Intents swap from Arkade VTXOs; the solver pays the invoice. Refundable to Arkade if it doesn't.",
    eta: "quote then settlement",
    feeHint: "solver fee + LN routing fee",
  },
  maker_submarine: {
    id: "maker_submarine",
    label: "Swap to Lightning",
    summary:
      "Sends on-chain BTC to a KaleidoSwap maker, which pays the invoice once it confirms. Refunded to your Bitcoin account if it doesn't.",
    eta: "after 1 confirmation",
    feeHint: "swap + on-chain fee",
  },
  rgb_l1: {
    id: "rgb_l1",
    label: "RGB invoice",
    summary: "Sends the asset to an RGB invoice on Bitcoin L1.",
    eta: "on-chain confirmation",
    feeHint: "on-chain fee",
  },
  liquid: {
    id: "liquid",
    label: "Liquid address",
    summary: "On-chain transfer on the Liquid Network (confidential).",
    eta: "~1–2 min (1 confirmation)",
    feeHint: "low Liquid fee",
  },
};

export function getAssetFamily(assetId: string, ticker?: string | null): AssetFamily {
  if (assetId === "BTC") return "BTC";
  const normalized = (ticker || "").trim().toUpperCase();
  if (normalized.startsWith("SPARK")) return "SPARK";
  if (normalized.startsWith("ARK")) return "ARKADE";
  return "RGB";
}

export function getReceiveMethodsForAccount(
  account: AccountId,
  assetFamily: AssetFamily,
): TransferMethod[] {
  // RGB-L1 is on-chain only — no Lightning, for BTC or RGB assets.
  if (account === "RGB_L1") return assetFamily === "RGB" ? ["rgb_l1"] : ["bitcoin_l1"];
  // Liquid is its own chain — a single confidential address receives L-BTC and
  // any Liquid asset (USDt, …); no Lightning/invoices.
  if (account === "LIQUID") return ["liquid"];

  if (assetFamily === "RGB") return ["rgb_l1", "lightning"];
  if (assetFamily === "SPARK") return ["spark"];
  if (assetFamily === "ARKADE") return ["arkade"];
  if (assetFamily === "LIQUID") return ["liquid"];

  switch (account) {
    case "RGB":
      return ["bitcoin_l1", "lightning"];
    // Spark serves three BTC rails, all produced by `executeAccountReceive`:
    // its native transfer, a BOLT11 invoice, and a static (reusable) Bitcoin deposit
    // address that onboards into Spark on confirmation.
    case "SPARK":
      // Spark also takes BTC on-chain — `executeAccountReceive` already fetches
      // a Spark onboarding address alongside the Spark address and invoice.
      // Declaring it keeps the picker from hiding a path the adapter serves.
      return ["spark", "lightning", "bitcoin_l1"];
    case "ARKADE":
      // Arkade's Lightning leg is an Intents swap that settles into a VTXO,
      // already wired in the receive flow.
      return ["arkade", "boarding", "lightning"];
    case "BARK":
      // bark's Lightning leg is the Ark server's own gateway — a plain bolt11
      // invoice, no swap provider in the path.
      return ["bark", "boarding", "lightning"];
  }
}

/** Every account, in the order the receive UI should offer them. */
const RECEIVE_ACCOUNT_ORDER: readonly AccountId[] = [
  "RGB",
  "RGB_L1",
  "SPARK",
  "ARKADE",
  "BARK",
  "LIQUID",
];

/**
 * Inverse of {@link getReceiveMethodsForAccount}: which accounts can receive a
 * given method. The receive UI is method-first — a sender says "I'm paying over
 * Lightning", not "I'm paying your Spark account" — so it needs the transpose.
 *
 * Derived by inversion rather than hand-written: a second table would drift
 * from the first the moment either changes.
 */
export function getAccountsForMethod(
  method: TransferMethod,
  assetFamily: AssetFamily,
): AccountId[] {
  return RECEIVE_ACCOUNT_ORDER.filter((account) =>
    getReceiveMethodsForAccount(account, assetFamily).includes(method),
  );
}

export function getSendRouteSummary(
  account: AccountId,
  destinationType:
    | "bitcoin"
    | "spark"
    | "arkade"
    | "lightning"
    | "lightning-address"
    | "lnurl-pay"
    | "rgb"
    | "liquid"
    | "unknown"
    | "invalid",
): { method: TransferMethod; summary: string } | null {
  if (destinationType === "invalid" || destinationType === "unknown") return null;

  if (destinationType === "liquid") {
    if (account !== "LIQUID") return null;
    return {
      method: "liquid",
      summary: "Sends L-BTC or a Liquid asset on the Liquid Network.",
    };
  }

  if (destinationType === "spark") {
    if (account !== "SPARK") return null;
    return {
      method: "spark",
      summary: "Transfers directly to a Spark address.",
    };
  }

  if (destinationType === "bitcoin") {
    if (account === "ARKADE") {
      return {
        method: "boarding",
        summary: "Offboards from Arkade to a Bitcoin address.",
      };
    }
    return {
      method: "bitcoin_l1",
      summary:
        account === "SPARK"
          ? "Bridges Spark BTC to a Bitcoin address."
          : account === "RGB_L1"
            ? "Sends BTC on-chain from your node-less RGB wallet."
            : "Sends BTC on-chain from RGB & Lightning.",
    };
  }

  if (
    destinationType === "lightning" ||
    destinationType === "lightning-address" ||
    destinationType === "lnurl-pay"
  ) {
    // RGB-L1 is on-chain only: it pays a BOLT11 invoice through a maker
    // submarine swap, and cannot settle a Lightning address or LNURL, whose
    // invoice only exists at confirm time, too late to price the swap.
    if (account === "RGB_L1") {
      if (destinationType !== "lightning") return null;
      return {
        method: "maker_submarine",
        summary: "Pays the Lightning invoice through a swap from your Bitcoin balance.",
      };
    }
    if (account === "ARKADE") {
      return {
        method: "submarine_swap",
        summary: "Pays the Lightning invoice via an Intents swap from your Arkade balance.",
      };
    }
    return {
      method: "lightning",
      summary:
        account === "SPARK"
          ? "Pays the Lightning request from Spark."
          : "Pays the Lightning request from RGB & Lightning.",
    };
  }

  if (destinationType === "arkade") {
    return {
      method: "arkade",
      summary: "Transfers directly into an Arkade account.",
    };
  }

  if (destinationType === "rgb") {
    return {
      method: "rgb_l1",
      summary:
        account === "RGB_L1"
          ? "Sends the asset from your node-less RGB wallet."
          : "Sends the asset on-chain from RGB & Lightning.",
    };
  }

  return null;
}
