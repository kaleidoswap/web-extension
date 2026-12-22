/**
 * The output script a Liquid segwit address pays, for finding this wallet's
 * own lockup output among a transaction's outputs. Esplora names a
 * confidential output by its unconfidential address, so a confidential
 * (blech32/blech32m) swap address is matched by script instead.
 *
 * Decodes `lq1`/`tlq1`/`el1` (blech32, 12-char checksum, a 33-byte blinding
 * key before the program) and `ex1`/`tex1`/`ert1` (bech32/bech32m). Returns
 * the scriptPubKey hex, or null for anything else or a bad checksum.
 */

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

const BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;

const BLECH32_GEN = [
  0x7d52fba40bd886n,
  0x5e8dbf1a03950cn,
  0x1c3a3c74072a18n,
  0x385d72fa0e5139n,
  0x7093e5a608865bn,
];
const BLECH32_CONST = 1n;
const BLECH32M_CONST = 0x455972a3350f7a1n;

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}

function bech32Polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= BECH32_GEN[i];
  }
  return chk >>> 0;
}

function blech32Polymod(values: number[]): bigint {
  let chk = 1n;
  for (const v of values) {
    const top = chk >> 55n;
    chk = ((chk & 0x7fffffffffffffn) << 5n) ^ BigInt(v);
    for (let i = 0; i < 5; i++) if ((top >> BigInt(i)) & 1n) chk ^= BLECH32_GEN[i];
  }
  return chk;
}

function convertBits(data: number[], from: number, to: number): number[] | null {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const max = (1 << to) - 1;
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & max);
    }
  }
  if (bits >= from || ((acc << (to - bits)) & max) !== 0) return null;
  return out;
}

const CONFIDENTIAL_HRPS = new Set(["lq", "tlq", "el"]);
const UNCONFIDENTIAL_HRPS = new Set(["ex", "tex", "ert"]);

export function liquidAddressScriptPubkey(address: string): string | null {
  const lower = address.toLowerCase();
  if (lower !== address && address.toUpperCase() !== address) return null;
  const sep = lower.lastIndexOf("1");
  if (sep < 1) return null;
  const hrp = lower.slice(0, sep);
  const confidential = CONFIDENTIAL_HRPS.has(hrp);
  if (!confidential && !UNCONFIDENTIAL_HRPS.has(hrp)) return null;
  const data: number[] = [];
  for (const c of lower.slice(sep + 1)) {
    const v = CHARSET.indexOf(c);
    if (v < 0) return null;
    data.push(v);
  }
  const checksumLength = confidential ? 12 : 6;
  if (data.length <= checksumLength) return null;
  const values = [...hrpExpand(hrp), ...data];
  const version = data[0];
  if (confidential) {
    const residue = blech32Polymod(values);
    const expected = version === 0 ? BLECH32_CONST : BLECH32M_CONST;
    if (residue !== expected) return null;
  } else {
    const residue = bech32Polymod(values);
    const expected = version === 0 ? BECH32_CONST : BECH32M_CONST;
    if (residue !== expected) return null;
  }
  const payload = convertBits(data.slice(1, data.length - checksumLength), 5, 8);
  if (!payload || version > 16) return null;
  const program = confidential ? payload.slice(33) : payload;
  if (confidential && payload.length < 33) return null;
  if (program.length < 2 || program.length > 40) return null;
  if (version === 0 && program.length !== 20 && program.length !== 32) return null;
  const opVersion = version === 0 ? 0 : 0x50 + version;
  return [opVersion, program.length, ...program]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
