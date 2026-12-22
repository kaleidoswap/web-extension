/**
 * This wallet's own on-chain BTC receive addresses, derived offline from the
 * mnemonic exactly as rgb-lib derives its vanilla (BTC) wallet, so a refund
 * can name a destination without the RGB-L1 account being online.
 *
 * rgb-lib's vanilla descriptor is BIP86 taproot on account 0, keychain 0:
 * `tr([fp/86'/coin'/0']xpub/0/*)` with coin 0 on mainnet and 1 on every test
 * chain (Mutinynet included). `getAddress()` reveals those indexes in order,
 * so index 0 is what a fresh RGB-L1 wallet returns first; tests compare the
 * two against rgb-lib-wasm itself. The colored (RGB) keychain lives on coin
 * 827166'/827167' and is never derived here: a BTC refund must not land on a
 * UTXO rgb-lib reserves for RGB allocations.
 */

import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { NETWORK, TEST_NETWORK, p2tr } from "@scure/btc-signer";

export type BitcoinChain = "mainnet" | "mutinynet";

/** rgb-lib's BIP86 vanilla path for receive index `index`. */
export function rgbL1VanillaPath(chain: BitcoinChain, index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) {
    throw new Error(`invalid address index ${index}`);
  }
  return `m/86'/${chain === "mainnet" ? 0 : 1}'/0'/0/${index}`;
}

/** The account key the vanilla receive addresses derive from (m/86'/coin'/0'/0). */
function vanillaReceiveKey(mnemonic: string, chain: BitcoinChain): HDKey {
  // rgb-lib uses the BIP39 seed with an empty passphrase.
  const seed = mnemonicToSeedSync(mnemonic.trim());
  try {
    return HDKey.fromMasterSeed(seed).derive(`m/86'/${chain === "mainnet" ? 0 : 1}'/0'/0`);
  } finally {
    seed.fill(0);
  }
}

function addressAt(receive: HDKey, chain: BitcoinChain, index: number): string {
  const child = receive.deriveChild(index);
  if (!child.publicKey) throw new Error("could not derive a public key");
  const xOnly = child.publicKey.slice(1, 33);
  const address = p2tr(xOnly, undefined, chain === "mainnet" ? NETWORK : TEST_NETWORK).address;
  if (!address) throw new Error("could not derive a taproot address");
  return address;
}

/** The vanilla receive addresses at `indexes`, without going online. */
export function deriveRgbL1VanillaAddresses(
  mnemonic: string,
  chain: BitcoinChain,
  indexes: readonly number[],
): string[] {
  for (const index of indexes) rgbL1VanillaPath(chain, index);
  const receive = vanillaReceiveKey(mnemonic, chain);
  try {
    return indexes.map((index) => addressAt(receive, chain, index));
  } finally {
    receive.wipePrivateData();
  }
}

/** How many indexes past the last one checked a scan may look before giving up. */
export const VANILLA_SCAN_LIMIT = 200;
const SCAN_BATCH = 10;

export interface OwnBitcoinAddress {
  readonly address: string;
  readonly index: number;
  readonly path: string;
}

/**
 * The lowest vanilla receive address with no history on chain or in the
 * mempool. It is never past the first unused index after the last used one,
 * so it sits inside rgb-lib's scan gap (20) and the RGB-L1 wallet finds the
 * coins as soon as it syncs, even though nothing here touches its store.
 *
 * `hasHistory` answers for one address; it should throw when it cannot tell,
 * so an unreachable indexer never hands out an address that was already used.
 */
export async function firstUnusedRgbL1VanillaAddress(
  mnemonic: string,
  chain: BitcoinChain,
  hasHistory: (address: string) => Promise<boolean>,
  limit = VANILLA_SCAN_LIMIT,
): Promise<OwnBitcoinAddress> {
  const receive = vanillaReceiveKey(mnemonic, chain);
  try {
    for (let start = 0; start < limit; start += SCAN_BATCH) {
      const indexes = Array.from(
        { length: Math.min(SCAN_BATCH, limit - start) },
        (_, i) => start + i,
      );
      const addresses = indexes.map((index) => addressAt(receive, chain, index));
      const used = await Promise.all(addresses.map((address) => hasHistory(address)));
      const free = used.indexOf(false);
      if (free >= 0) {
        const index = indexes[free]!;
        return { address: addresses[free]!, index, path: rgbL1VanillaPath(chain, index) };
      }
    }
  } finally {
    receive.wipePrivateData();
  }
  throw new Error(`no unused Bitcoin address in the first ${limit} of this wallet`);
}
