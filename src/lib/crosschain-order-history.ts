/**
 * Persisted history of cross-chain (Flashnet Orchestra) orders — both
 * directions:
 *
 *   - `swap`: BTC ↔ USDB on Spark
 *   - `withdraw`: Spark BTC/USDB → USDC/USDT on an EVM chain or Solana
 *   - `bridge`:   USDC/USDT/native on an external chain → BTC/USDB on Spark
 *
 * An Orchestra order is not a transfer any protocol adapter reports, and the
 * in-flight session is cleared as soon as the order settles, so without this
 * record the swap would vanish from the UI entirely. Records are written as soon
 * as the order exists — not only once it settles — so a swap survives the popup
 * closing, the service worker being evicted, or the status endpoint being
 * unreadable.
 *
 * Records hold display data only: no readToken, no secrets.
 */
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { CrossChainFamily, CrossChainSourceKey } from "@/lib/transfers/crosschain";
import type { OrchestraOrderStatus } from "@/protocols/spark/orchestra-client";

/** Which way the funds moved, relative to the wallet's Spark account. */
export type CrossChainDirection = "withdraw" | "bridge" | "swap";

export interface CrossChainOrderRecord {
  orderId: string;
  status: OrchestraOrderStatus;
  /** Absent on records written before both directions were tracked → withdraw. */
  direction: CrossChainDirection;
  /** Chain the funds left ("spark" for a withdrawal). */
  sourceChain: string;
  /** Ticker the user spent (BTC / USDB / USDT / …). */
  sourceAsset: string;
  /** Legacy withdraw-only field, kept so old records keep rendering. */
  sourceKey?: CrossChainSourceKey;
  /** Raw source amount sent, in the source asset's smallest unit. */
  sourceAmountRaw?: string;
  /** Source asset decimals captured from the route when the order was created. */
  sourceDecimals?: number;
  /** Chain the funds landed on ("spark" for a bridge deposit). */
  destChain: string;
  destToken: string;
  /** Amount delivered on the destination chain, in the token's smallest unit. */
  destAmountRaw?: string;
  /** Destination asset decimals captured from the route when the order was created. */
  destDecimals?: number;
  /** Address family of the external side (withdrawals only). */
  destFamily?: CrossChainFamily;
  /** External recipient (withdrawals) — omitted when funds come home to Spark. */
  recipientAddress?: string;
  /** Spark tx hash that funded or received the order. */
  sparkTxHash?: string;
  destinationTxHash?: string;
  /** External-chain tx hash of a bridge deposit, when known. */
  externalTxHash?: string;
  /** ms epoch when the order was first recorded. */
  createdAt?: number;
  /**
   * ms epoch of the last status written. For a terminal order this is when it
   * settled; while in flight it is simply the last update.
   */
  completedAt: number;
}

/**
 * A write may carry only the fields it knows — a status poll updates `status`
 * and `destAmountRaw` without restating the route. Omitted fields are preserved
 * from the existing record instead of being erased.
 */
export type CrossChainOrderUpsert = { orderId: string } & Partial<
  Omit<CrossChainOrderRecord, "orderId">
>;

/** Keep the list bounded; cross-chain swaps are infrequent. */
const MAX_RECORDS = 50;

/** Backfill fields added after the first release so consumers see one shape. */
function normalize(raw: CrossChainOrderRecord): CrossChainOrderRecord {
  const direction: CrossChainDirection = raw.direction ?? "withdraw";
  return {
    ...raw,
    direction,
    // Legacy withdraw records carried only `sourceKey` and an implicit Spark source.
    sourceChain: raw.sourceChain || (direction === "withdraw" ? "spark" : ""),
    sourceAsset: raw.sourceAsset || raw.sourceKey || "",
    status: raw.status ?? "processing",
    completedAt: raw.completedAt ?? raw.createdAt ?? 0,
  };
}

export async function loadCrossChainOrders(): Promise<CrossChainOrderRecord[]> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.CROSSCHAIN_ORDER_HISTORY);
    const value = stored[STORAGE_KEYS.CROSSCHAIN_ORDER_HISTORY];
    return Array.isArray(value) ? (value as CrossChainOrderRecord[]).map(normalize) : [];
  } catch {
    return [];
  }
}

/** Drop keys whose value is undefined so a patch can't blank existing data. */
function definedEntries(patch: CrossChainOrderUpsert): Partial<CrossChainOrderRecord> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, v]) => v !== undefined),
  ) as Partial<CrossChainOrderRecord>;
}

/**
 * Insert or update an order record (keyed by orderId), newest first, capped.
 *
 * Idempotent and merging: re-recording the same orderId updates the existing
 * entry in place rather than duplicating it, and a partial write keeps whatever
 * an earlier write established — so a status-only poll can't lose the amounts
 * captured at submit time.
 */
let orderWriteQueue: Promise<void> = Promise.resolve();

function serializeOrderWrite(fn: () => Promise<void>): Promise<void> {
  const run = async (): Promise<void> => {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (locks?.request) {
      await locks.request("kaleidoswap:crosschain-order-history", fn);
      return;
    }
    await fn();
  };
  const next = orderWriteQueue.then(run, run);
  orderWriteQueue = next.catch(() => undefined);
  return next;
}

export async function recordCrossChainOrder(record: CrossChainOrderUpsert): Promise<void> {
  return serializeOrderWrite(async () => {
    try {
      const existing = await loadCrossChainOrders();
      const prior = existing.find((r) => r.orderId === record.orderId);
      const others = existing.filter((r) => r.orderId !== record.orderId);
      const merged = normalize({
        // Defaults for a first write that omits them.
        direction: "withdraw",
        sourceChain: "",
        sourceAsset: "",
        destChain: "",
        destToken: "",
        status: "processing",
        completedAt: 0,
        ...prior,
        ...definedEntries(record),
        createdAt: prior?.createdAt ?? record.createdAt ?? record.completedAt ?? 0,
      } as CrossChainOrderRecord);
      const next = [merged, ...others].slice(0, MAX_RECORDS);
      await chrome.storage.local.set({ [STORAGE_KEYS.CROSSCHAIN_ORDER_HISTORY]: next });
    } catch {
      // Best-effort — the user just loses the history entry for this order.
    }
  });
}
