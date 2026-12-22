import type { NodeTransaction } from "@/lib/runtime/background-api-protocol";

export type OnchainBtcMovementKind = "user" | "rgb_utxos" | "rgb_send" | "rgb_receive";

export interface OnchainBtcMovement {
  id: string;
  kind: OnchainBtcMovementKind;
  direction: "inbound" | "outbound";
  amountSat: number;
  feeSat?: number;
  status: "confirmed" | "pending";
  timestamp?: number;
  txid: string;
  /** Set for wallet-internal RGB transactions, which the user did not send. */
  label?: string;
}

const RGB_MOVEMENT_LABELS = {
  rgb_utxos: { label: "Prepared RGB UTXOs" },
  rgb_send: { label: "RGB send (BTC)" },
  rgb_receive: { label: "RGB receive (BTC)" },
} as const;

function movementKind(transactionType: string | undefined): OnchainBtcMovementKind {
  if (transactionType === "CreateUtxos") return "rgb_utxos";
  if (transactionType === "RgbSend") return "rgb_send";
  return "user";
}

/**
 * Map an rgb-lib/RLN wallet transaction to a BTC activity movement, or null
 * when it moved no BTC.
 *
 * rgb-lib counts both its vanilla and colored keychains as "ours", so a
 * CreateUtxos tx nets out to just the fee. The sats moved into the new
 * colorable outputs (`colorable_sats`) also left the spendable balance, so they
 * are added back to show what the user actually saw leave.
 */
export function mapNodeTransactionMovement(
  tx: NodeTransaction,
  index: number,
): OnchainBtcMovement | null {
  const received = tx.received ?? 0;
  const sent = tx.sent ?? 0;
  // rgb-lib also tags the sender's transaction as RgbSend when it pays this
  // wallet an RGB asset with a witness output: no input of ours, sats in.
  const typed = movementKind(tx.transaction_type);
  const kind: OnchainBtcMovementKind =
    typed === "rgb_send" && sent === 0 && received > 0 ? "rgb_receive" : typed;
  const net = received - sent;
  // The sender paid the fee of a transaction that only pays us.
  const feeSat = kind !== "rgb_receive" && tx.fee && tx.fee > 0 ? tx.fee : undefined;
  const txid = tx.txid || "";
  const confirmedAt = tx.confirmation_time?.timestamp;

  let amountSat: number;
  let direction: OnchainBtcMovement["direction"];
  if (kind === "user" || kind === "rgb_receive") {
    if (net === 0) return null;
    amountSat = Math.abs(net);
    direction = net > 0 ? "inbound" : "outbound";
  } else {
    const locked = kind === "rgb_utxos" ? Math.max(0, tx.colorable_sats ?? 0) : 0;
    amountSat = (Math.abs(net) || feeSat || 0) + locked;
    if (amountSat <= 0) return null;
    direction = "outbound";
  }

  return {
    id: txid
      ? `onchain-${txid}`
      : `onchain-${kind}-${tx.confirmation_time?.height ?? "unconfirmed"}-${received}-${sent}-${index}`,
    kind,
    direction,
    amountSat,
    feeSat,
    status: confirmedAt ? "confirmed" : "pending",
    timestamp: confirmedAt ? confirmedAt * 1000 : undefined,
    txid,
    label: kind === "user" ? undefined : RGB_MOVEMENT_LABELS[kind].label,
  };
}

/** Sum of colorable outputs per creating txid, from an RGB `listUnspents` result. */
export function colorableSatsByTxid(raw: unknown): Map<string, number> {
  const unspents = ((raw as { unspents?: unknown[] } | null)?.unspents ?? []) as Array<{
    utxo?: { outpoint?: unknown; btc_amount?: unknown; colorable?: unknown };
  }>;
  const totals = new Map<string, number>();
  for (const unspent of unspents) {
    const utxo = unspent?.utxo;
    if (!utxo?.colorable || typeof utxo.outpoint !== "string") continue;
    const txid = utxo.outpoint.split(":")[0];
    const amount = Number(utxo.btc_amount) || 0;
    if (!txid || amount <= 0) continue;
    totals.set(txid, (totals.get(txid) ?? 0) + amount);
  }
  return totals;
}
