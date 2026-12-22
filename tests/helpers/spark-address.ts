import { bech32m, hex } from "@scure/base";

/** secp256k1 generator, compressed: a valid identity key for fixtures. */
const IDENTITY_KEY = hex.decode(
  "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
);

/**
 * A Spark address the engine accepts: bech32m with a Spark HRP whose payload
 * opens with the protobuf identity-key field (tag 0x0a, length 33).
 */
export function sparkAddress(hrp = "spark"): string {
  const payload = new Uint8Array([0x0a, 0x21, ...IDENTITY_KEY]);
  return bech32m.encode(hrp, bech32m.toWords(payload), 1024);
}
