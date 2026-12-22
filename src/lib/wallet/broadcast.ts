/**
 * On-chain transaction broadcast fallback.
 *
 * The active protocol adapter broadcasts through its own node when it exposes
 * `broadcastTransaction`. When it doesn't, we fall back to the public Esplora
 * (mempool.space; KaleidoSwap's own on signet) REST API for the wallet's
 * network. Both hosts are declared in the manifest host_permissions.
 */

import { Transaction } from "@scure/btc-signer";
import { hexToBytes } from "@noble/hashes/utils.js";

/** Esplora base URL per network (regtest has no public endpoint). */
function esploraBase(network: string | undefined): string | null {
  switch ((network || "mainnet").toLowerCase()) {
    case "mainnet":
    case "bitcoin":
      return "https://mempool.space/api";
    case "testnet":
      return "https://mempool.space/testnet/api";
    case "signet":
      return "https://esplora.signet-next.kaleidoswap.com";
    default:
      return null; // regtest / unknown — no public broadcaster
  }
}

const TX_HEX_RE = /^[0-9a-fA-F]+$/;

/**
 * Broadcast a raw transaction (hex) via Esplora. Returns the txid reported by
 * the service. Throws with the service's error body on rejection so the dApp
 * sees why (e.g. "min relay fee not met", "missing inputs").
 */
export async function broadcastViaEsplora(
  txHex: string,
  network: string | undefined,
): Promise<{ txid: string }> {
  if (!txHex || !TX_HEX_RE.test(txHex) || txHex.length % 2 !== 0) {
    throw new Error("Invalid transaction hex");
  }
  const base = esploraBase(network);
  if (!base) {
    throw new Error(
      `No broadcast endpoint available for network "${network ?? "unknown"}". ` +
        "The active wallet protocol must support broadcasting.",
    );
  }

  // Compute the txid locally from the raw bytes — the server-reported txid
  // is untrusted (a misbehaving endpoint could report a wrong id and break
  // payment tracking). Parsed before broadcast so malformed hex fails early.
  let localTxid: string;
  try {
    localTxid = Transaction.fromRaw(hexToBytes(txHex), {
      allowUnknownOutputs: true,
      allowUnknownInputs: true,
      disableScriptCheck: true,
    }).id;
  } catch (err) {
    throw new Error(`Invalid transaction: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }

  const res = await fetch(`${base}/tx`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: txHex,
  });
  const body = (await res.text()).trim();
  if (!res.ok) {
    throw new Error(`Broadcast rejected: ${body || res.statusText}`);
  }
  // Esplora echoes the txid on success; trust the locally computed one.
  return { txid: localTxid };
}
