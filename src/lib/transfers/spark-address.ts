import { bech32m } from "@scure/base";

export type SparkAddressNetwork = "mainnet" | "testchain" | "regtest";

// Current and legacy HRPs from @buildonspark/spark-sdk. The SDK treats LOCAL
// and REGTEST addresses as interchangeable, so `sparkl`/`spl` map to regtest.
const SPARK_HRP_NETWORK: Record<string, SparkAddressNetwork> = {
  spark: "mainnet",
  sp: "mainnet",
  sparkt: "testchain",
  spt: "testchain",
  sparks: "testchain",
  sps: "testchain",
  sparkrt: "regtest",
  sprt: "regtest",
  sparkl: "regtest",
  spl: "regtest",
};

const SPARK_BECH32M_LIMIT = 1024;

/**
 * Network of a checksum-valid Spark address, or null when the string is not a
 * well-formed bech32m Spark address.
 */
export function decodeSparkAddressNetwork(input: string): SparkAddressNetwork | null {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return null;
  try {
    const { prefix, words } = bech32m.decode(trimmed as `${string}1${string}`, SPARK_BECH32M_LIMIT);
    if (words.length === 0) return null;
    return SPARK_HRP_NETWORK[prefix.toLowerCase()] ?? null;
  } catch {
    return null;
  }
}

/** Has a Spark HRP shape, whether or not the checksum holds. */
export function looksLikeSparkAddress(input: string): boolean {
  return /^(?:sparkrt|sparkt|sparks|sparkl|spark|sprt|spt|sps|spl|sp)1[0-9a-z]{6,}$/i.test(
    (input ?? "").trim(),
  );
}

export function isValidSparkAddress(input: string): boolean {
  return decodeSparkAddressNetwork(input) !== null;
}
