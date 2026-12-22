import type { WalletAccountNetwork } from "@/lib/wallet/networks";

/**
 * Fiat values come from the mainnet BTC price, so only mainnet funds have one.
 * Test-network coins (testnet, signet, regtest, mutinynet) are worthless and an
 * unknown network gets the same treatment rather than a borrowed price.
 */
export function isFiatValuedNetwork(network: WalletAccountNetwork | null | undefined): boolean {
  return network === "mainnet";
}

/**
 * Map an external Lightning node's reported chain onto the wallet's network names.
 * Trust boundary: both this chain and the balance are assertions by the user's
 * configured node (including a custodial NWC service), not independently verified
 * on-chain holdings. An invoice from that same node cannot prove its balance or
 * corroborate its chain. Unknown chains fail closed; a dishonest configured node
 * can still misreport its holdings, as it can with every external balance read.
 */
export function lightningNodeNetwork(raw: string | null | undefined): WalletAccountNetwork | null {
  switch (raw?.trim().toLowerCase()) {
    case "bitcoin":
    case "mainnet":
      return "mainnet";
    case "testnet":
    case "testnet3":
    case "testnet4":
      return "testnet";
    case "signet":
    case "mutinynet":
      return "signet";
    case "regtest":
      return "regtest";
    default:
      return null;
  }
}

export interface BtcLayerBalance {
  sats: number;
  network: WalletAccountNetwork | null;
  /** The source is connected (or expected to be), so its network counts. */
  active: boolean;
}

export interface BtcHeadlineBalance {
  /** Every source's sats, mainnet and test networks alike. */
  totalSats: number;
  /** The mainnet part of `totalSats`, the only sats with a fiat value. */
  fiatSats: number;
  /** A mainnet source is active, so the headline may carry a fiat value. */
  fiatValued: boolean;
}

/** The headline adds up every network; only its mainnet part is valued in fiat. */
export function summarizeBtcHeadline(layers: readonly BtcLayerBalance[]): BtcHeadlineBalance {
  let totalSats = 0;
  let fiatSats = 0;
  for (const layer of layers) {
    const sats = Math.max(0, layer.sats);
    totalSats += sats;
    if (isFiatValuedNetwork(layer.network)) fiatSats += sats;
  }
  const fiatValued = layers.some((layer) => layer.active && isFiatValuedNetwork(layer.network));
  return { totalSats, fiatSats, fiatValued };
}

/**
 * "mainnet": no test funds, fiat as usual. "test": nothing with a fiat value,
 * BTC units only. "mixed": test sats sit beside a mainnet value.
 */
export type BtcHeadlineMode = "mainnet" | "test" | "mixed";

export function btcHeadlineMode(
  headline: BtcHeadlineBalance,
  mainnetValueSats: number,
): BtcHeadlineMode {
  const testSats = headline.totalSats - headline.fiatSats;
  if (!headline.fiatValued || (mainnetValueSats <= 0 && testSats > 0)) return "test";
  return testSats > 0 ? "mixed" : "mainnet";
}

/**
 * Formatters for a mixed headline. The breakdown formats the headline and every
 * row through one function that only sees an amount, so a test row is told
 * apart by value: an amount matching a test row never gets a fiat value, so a
 * mainnet row that happens to hold the same amount reads in BTC units too.
 */
export function mixedHeadlineFormatters(args: {
  headlineSats: number;
  headlineFiatSats: number;
  testAmounts: readonly number[];
  format: (sats: number) => string;
  formatTest: (sats: number) => string;
  formatFiatValue: (sats: number) => string;
}): { format: (sats: number) => string; formatFiatValue: (sats: number) => string } {
  const isTestAmount = (sats: number) => args.testAmounts.includes(sats);
  return {
    format: (sats) => (isTestAmount(sats) ? args.formatTest(sats) : args.format(sats)),
    formatFiatValue: (sats) =>
      isTestAmount(sats)
        ? ""
        : args.formatFiatValue(sats === args.headlineSats ? args.headlineFiatSats : sats),
  };
}
