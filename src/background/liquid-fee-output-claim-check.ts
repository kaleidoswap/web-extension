/**
 * Checks this wallet makes itself, before broadcast, on an L-USDT claim that
 * pays its fee from the L-BTC output the maker added to the lockup. Both
 * lockup outputs are explicit, so with the claim's explicit fee output the
 * Elements balance rule leaves the payout exactly the lockup's L-USDT amount.
 */
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { liquidAddressScriptPubkey } from "@/background/liquid-address";

export interface ElementsOutput {
  /** Explicit asset id, in the usual (reversed) display order. */
  assetId?: string;
  /** Explicit value. */
  value?: bigint;
  script: string;
}

function readVarint(bytes: Uint8Array, at: number): [number, number] {
  const first = bytes[at];
  if (first === undefined) throw new Error("truncated transaction");
  if (first < 0xfd) return [first, at + 1];
  const width = first === 0xfd ? 2 : first === 0xfe ? 4 : 8;
  if (at + 1 + width > bytes.length) throw new Error("truncated transaction");
  let value = 0;
  for (let i = width - 1; i >= 0; i--) value = value * 256 + bytes[at + 1 + i];
  if (!Number.isSafeInteger(value)) throw new Error("varint out of range");
  return [value, at + 1 + width];
}

function take(bytes: Uint8Array, at: number, length: number): Uint8Array {
  if (at + length > bytes.length) throw new Error("truncated transaction");
  return bytes.slice(at, at + length);
}

/** The outputs of an Elements transaction. Refuses issuance and peg-in inputs. */
export function elementsOutputs(hex: string): ElementsOutput[] {
  const bytes = hexToBytes(hex);
  let at = 4;
  const flag = bytes[at];
  if (flag !== 0 && flag !== 1) throw new Error("not an Elements transaction");
  at += 1;
  let count: number;
  [count, at] = readVarint(bytes, at);
  for (let i = 0; i < count; i++) {
    const vout = take(bytes, at + 32, 4);
    const raw = (vout[0] | (vout[1] << 8) | (vout[2] << 16) | (vout[3] << 24)) >>> 0;
    if (raw !== 0xffffffff && raw >= 0x40000000) {
      throw new Error("unexpected issuance or peg-in input");
    }
    at += 36;
    let scriptLength: number;
    [scriptLength, at] = readVarint(bytes, at);
    at += scriptLength + 4;
  }
  [count, at] = readVarint(bytes, at);
  const outputs: ElementsOutput[] = [];
  for (let i = 0; i < count; i++) {
    const output: Partial<ElementsOutput> = {};
    const assetPrefix = take(bytes, at, 1)[0];
    if (assetPrefix === 1) {
      output.assetId = bytesToHex(take(bytes, at + 1, 32).reverse());
      at += 33;
    } else if (assetPrefix === 0x0a || assetPrefix === 0x0b) at += 33;
    else if (assetPrefix === 0) at += 1;
    else throw new Error("bad asset commitment");
    const valuePrefix = take(bytes, at, 1)[0];
    if (valuePrefix === 1) {
      output.value = BigInt(`0x${bytesToHex(take(bytes, at + 1, 8))}`);
      at += 9;
    } else if (valuePrefix === 0x08 || valuePrefix === 0x09) at += 33;
    else if (valuePrefix === 0) at += 1;
    else throw new Error("bad value commitment");
    const noncePrefix = take(bytes, at, 1)[0];
    at += noncePrefix === 0 ? 1 : 33;
    let scriptLength: number;
    [scriptLength, at] = readVarint(bytes, at);
    output.script = bytesToHex(take(bytes, at, scriptLength));
    at += scriptLength;
    outputs.push(output as ElementsOutput);
  }
  return outputs;
}

/**
 * Refuse a fee-output claim unless it spends this swap's explicit L-USDT
 * output and an explicit L-BTC output of exactly `feeSat` from the lockup,
 * and pays two outputs: the whole fee output as the fee, and the rest to the
 * wallet's claim address.
 */
export function assertFeeOutputClaim(args: {
  claimHex: string;
  lockupHex: string;
  /** The verified lockup output this claim spends (the L-USDT). */
  swapVout: number;
  /** The other lockup output the claim spends. */
  feeVout: number;
  assetId: string;
  units: number;
  policyAssetId: string;
  feeSat: number;
  payoutAddress: string;
}): void {
  const lockup = elementsOutputs(args.lockupHex);
  const swap = lockup[args.swapVout];
  const fee = lockup[args.feeVout];
  if (swap?.assetId !== args.assetId || swap.value !== BigInt(args.units)) {
    throw new Error(`the lockup does not hold this swap's ${args.units} units in the clear`);
  }
  if (fee?.assetId !== args.policyAssetId || fee.value !== BigInt(args.feeSat)) {
    throw new Error(`the claim's second input is not the lockup's ${args.feeSat} sat L-BTC output`);
  }
  if (fee.script !== swap.script) {
    throw new Error("the claim's second input is not on the swap's HTLC");
  }
  const outputs = elementsOutputs(args.claimHex);
  const feeOutputs = outputs.filter((o) => o.script === "");
  const payouts = outputs.filter((o) => o.script !== "");
  if (
    outputs.length !== 2 ||
    feeOutputs.length !== 1 ||
    feeOutputs[0].assetId !== args.policyAssetId ||
    feeOutputs[0].value !== BigInt(args.feeSat)
  ) {
    throw new Error("the claim does not pay exactly the lockup's L-BTC output as its fee");
  }
  const payoutScript = liquidAddressScriptPubkey(args.payoutAddress);
  if (!payoutScript || payouts[0].script !== payoutScript.toLowerCase()) {
    throw new Error("the claim does not pay this wallet's claim address");
  }
  const payout = payouts[0];
  if (
    (payout.assetId !== undefined && payout.assetId !== args.assetId) ||
    (payout.value !== undefined && payout.value !== BigInt(args.units))
  ) {
    throw new Error(`the claim does not pay this swap's ${args.units} units`);
  }
}
