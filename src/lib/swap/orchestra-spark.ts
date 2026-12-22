import type {
  OrchestraEstimate,
  OrchestraOrderStatus,
  OrchestraQuote,
  OrchestraRouteAsset,
  OrchestraSparkRoute,
} from "@/protocols/spark/orchestra-client";
import {
  BTC_ASSET_PUBKEY,
  BTC_DECIMALS,
  USDB_DECIMALS,
  USDB_TOKEN_ADDRESS,
} from "@/protocols/types/flashnet";
import { bigintToSafeNumber } from "@/lib/runtime/integer-wire";

export type SparkSwapAsset = "BTC" | "USDB";
export const SPARK_SWAP_ASSETS = {
  BTC: { id: BTC_ASSET_PUBKEY, decimals: BTC_DECIMALS, name: "Bitcoin on Spark" },
  USDB: { id: USDB_TOKEN_ADDRESS.mainnet, decimals: USDB_DECIMALS, name: "Spark USD Balance" },
};

export function sparkRoute(sourceAsset: SparkSwapAsset) {
  const destinationAsset: SparkSwapAsset = sourceAsset === "BTC" ? "USDB" : "BTC";
  return { sourceChain: "spark", sourceAsset, destinationChain: "spark", destinationAsset };
}

function matchesAsset(asset: OrchestraRouteAsset | undefined, symbol: SparkSwapAsset) {
  return (
    asset?.chain === "spark" &&
    asset.asset === symbol &&
    asset.decimals === SPARK_SWAP_ASSETS[symbol].decimals &&
    (symbol === "BTC"
      ? !asset.contractAddress
      : asset.contractAddress === USDB_TOKEN_ADDRESS.mainnet)
  );
}

export function isSparkSwapRoute(route: OrchestraSparkRoute): boolean {
  if (route.sourceAsset !== "BTC" && route.sourceAsset !== "USDB") return false;
  const { destinationAsset } = sparkRoute(route.sourceAsset);
  return (
    route.sourceChain === "spark" &&
    route.destinationChain === "spark" &&
    route.destinationAsset === destinationAsset &&
    route.limits?.exactIn?.supported === true &&
    matchesAsset(route.source, route.sourceAsset) &&
    matchesAsset(route.destination, destinationAsset)
  );
}

export function sparkUnits(raw: string, allowZero = false): number {
  if (typeof raw !== "string" || !/^\d+$/.test(raw) || (!allowZero && BigInt(raw) === 0n)) {
    throw new Error("Invalid Orchestra amount");
  }
  return bigintToSafeNumber(BigInt(raw), "Orchestra amount");
}

export interface SparkPrice {
  amountOut: number;
  fee: number;
  feeAsset: SparkSwapAsset;
}

export interface SparkReview extends SparkPrice {
  quoteId: string;
  expiresAt: number;
  minimumOut?: number;
}

export interface SparkSwapState {
  quoteId: string;
  sourceAsset: SparkSwapAsset;
  amountIn: number;
  status: OrchestraOrderStatus;
  orderId?: string;
  amountOut?: string;
  trackingDelayed?: boolean;
}

/** The fee may be on either side. estimatedOut is already net of fees. */
export function sparkPrice(
  source: SparkSwapAsset,
  price: OrchestraQuote | OrchestraEstimate,
): SparkPrice {
  const { destinationAsset } = sparkRoute(source);
  const path = price.route;
  const routeMatches = Array.isArray(path)
    ? path[0] === source && path[path.length - 1] === destinationAsset
    : path?.sourceChain === "spark" &&
      path.destinationChain === "spark" &&
      path.sourceAsset === source &&
      path.destinationAsset === destinationAsset;
  if (
    !routeMatches ||
    (price.source && !matchesAsset(price.source, source)) ||
    (price.destination && !matchesAsset(price.destination, destinationAsset)) ||
    (price.amountMode && price.amountMode !== "exact_in") ||
    (price.feeAsset !== "BTC" && price.feeAsset !== "USDB")
  ) {
    throw new Error("Unexpected Orchestra route or fee asset");
  }
  return {
    amountOut: sparkUnits(price.estimatedOut),
    fee: sparkUnits(price.totalFeeAmount, true),
    feeAsset: price.feeAsset,
  };
}
