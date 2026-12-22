/**
 * Persisted cross-chain Withdraw (Spark → EVM/Solana) session.
 *
 * Mirrors bridge-session.ts but for the reverse direction. The popup is
 * destroyed whenever the user closes it; an in-flight Orchestra order is still
 * live on the server. We stash the tracking state under its OWN storage key so
 * it never clashes with the deposit-Bridge session, letting the user re-open
 * the popup and resume tracking the withdrawal.
 */
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import type { OrchestraOrder, OrchestraOrderStatus } from "@/protocols/spark/orchestra-client";
import type { CrossChainFamily, CrossChainSourceKey } from "@/lib/transfers/crosschain";

/**
 * A Spark transfer that has ALREADY moved funds to Orchestra's deposit address
 * but whose `submitOrder` call has not yet succeeded. Persisted before submit so
 * that a submit failure (or the popup being closed) can resume by re-submitting
 * the SAME `sparkTxHash` instead of minting a fresh quote and paying again —
 * which would double-send the user's funds.
 */
export interface CrossChainWithdrawPending {
  quoteId: string;
  sparkTxHash: string;
  sourceSparkAddress: string;
  /**
   * Source amount actually sent, in the source asset's smallest unit. Carried
   * so the swap-history record still shows what left the wallet when the submit
   * is resumed in a later popup session (where the form state is gone).
   */
  sourceAmountRaw?: string;
}

export interface CrossChainWithdrawSession {
  recipientAddress: string;
  family: CrossChainFamily;
  destChain: string;
  destToken: string;
  sourceKey: CrossChainSourceKey;
  /** A live order being tracked (present once submit has succeeded). */
  order?: OrchestraOrder;
  /** A paid-but-unsubmitted transfer awaiting (re)submit. */
  pending?: CrossChainWithdrawPending;
  /** Spark tx hash that funded the order — retained for the history record. */
  sparkTxHash?: string;
  /** ms epoch — used to garbage-collect very old sessions. */
  savedAt: number;
}

const TERMINAL_STATUSES = new Set<OrchestraOrderStatus>([
  "completed",
  "failed",
  "refunded",
  "expired",
]);

/** A submitted order is tracked locally for up to one day after the last update. */
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export async function loadCrossChainWithdrawSession(): Promise<CrossChainWithdrawSession | null> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.CROSSCHAIN_WITHDRAW_SESSION);
    const value = stored[STORAGE_KEYS.CROSSCHAIN_WITHDRAW_SESSION] as
      CrossChainWithdrawSession | undefined;
    // Restore anything that still has work to do: a live order to track OR a
    // paid transfer awaiting submit.
    if (!value || typeof value !== "object" || (!value.order && !value.pending)) return null;

    // An unsubmitted payment still needs its original funding hash on retry.
    if (value.order && Date.now() - (value.savedAt ?? 0) > SESSION_MAX_AGE_MS) {
      await clearCrossChainWithdrawSession();
      return null;
    }

    // A terminal order isn't worth restoring — the user already saw the result.
    if (value.order && TERMINAL_STATUSES.has(value.order.status)) {
      await clearCrossChainWithdrawSession();
      return null;
    }

    return value;
  } catch {
    return null;
  }
}

export async function saveCrossChainWithdrawSession(
  session: CrossChainWithdrawSession,
): Promise<void> {
  try {
    await chrome.storage.local.set({
      [STORAGE_KEYS.CROSSCHAIN_WITHDRAW_SESSION]: { ...session, savedAt: Date.now() },
    });
  } catch {
    // Storage is best-effort — the user just loses the resume affordance.
  }
}

export async function clearCrossChainWithdrawSession(): Promise<void> {
  try {
    await chrome.storage.local.remove(STORAGE_KEYS.CROSSCHAIN_WITHDRAW_SESSION);
  } catch {
    /* ignore */
  }
}
