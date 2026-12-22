import { useEffect, useMemo, useState } from "react";
import {
  getRgbTxConfirmations,
  listRgbReceiveRequests,
} from "@/lib/runtime/background-api-protocol";
import { RGB_RECEIVE_MIN_CONFIRMATIONS } from "@/lib/config";
import type { ActivityItem } from "./types";

/** The fields read from an activity row: the Activity page's and the asset page's. */
type ConfirmingItem = Pick<
  ActivityItem,
  "id" | "status" | "phase" | "txid" | "kind" | "recipientId" | "timestamp"
>;

export interface RgbConfirmationProgress {
  done: number;
  needed: number;
  /**
   * The indexer has never seen the transaction long after the transfer began:
   * the sender may have cancelled it, or never broadcast it. `done` is 0 then,
   * which is not a confirmation count to show.
   */
  notSeen?: boolean;
}

/** How long a transaction may be missing from the indexer before it is called unseen. */
export const RGB_TX_UNSEEN_GRACE_MS = 30 * 60_000;

/** The count to print as "n/m", or null when there is none (unknown, or the tx is unseen). */
export function confirmationCount(
  progress: RgbConfirmationProgress | null | undefined,
): { done: number; needed: number } | null {
  return progress && !progress.notSeen ? { done: progress.done, needed: progress.needed } : null;
}

const RECEIVE_KINDS = new Set(["ReceiveBlind", "ReceiveWitness"]);
const POLL_MS = 30_000;
/** Indexer reads per refresh: the newest confirming transfers only. */
const MAX_TRACKED = 10;

function isConfirmingRgb(item: ConfirmingItem): boolean {
  return (
    item.status === "pending" && item.phase === "confirming" && /^[a-f\d]{64}$/i.test(item.txid)
  );
}

/**
 * Confirmations of the confirming RGB transfers in `items`, keyed by item id,
 * and how many each needs: the request's own minimum for a receive (the
 * wallet's receive minimum when the request is gone), one for a send. Transfers the indexer can't answer for are left out.
 */
export function useRgbConfirmationProgress(
  items: readonly ConfirmingItem[],
): Map<string, RgbConfirmationProgress> {
  const tracked = useMemo(() => items.filter(isConfirmingRgb).slice(0, MAX_TRACKED), [items]);
  const key = tracked.map((item) => `${item.id}:${item.txid}`).join("|");
  const [progress, setProgress] = useState<Map<string, RgbConfirmationProgress>>(new Map());

  useEffect(() => {
    if (tracked.length === 0) {
      setProgress(new Map());
      return;
    }
    let live = true;
    const needsRequests = tracked.some((item) => RECEIVE_KINDS.has(item.kind ?? ""));
    const minimums: Promise<Map<string, number>> = needsRequests
      ? listRgbReceiveRequests(false)
          .then(
            (view) =>
              new Map(
                view.requests.map((request) => [request.recipientId, request.minConfirmations]),
              ),
          )
          .catch(() => new Map())
      : Promise.resolve(new Map());
    const read = async () => {
      const byRecipient = await minimums;
      const entries = await Promise.all(
        tracked.map(async (item) => {
          try {
            const { confirmations, notFound } = await getRgbTxConfirmations(item.txid);
            const needed = RECEIVE_KINDS.has(item.kind ?? "")
              ? (byRecipient.get(item.recipientId ?? "") ?? RGB_RECEIVE_MIN_CONFIRMATIONS)
              : 1;
            if (confirmations === null) {
              const old =
                typeof item.timestamp === "number" &&
                Date.now() - item.timestamp > RGB_TX_UNSEEN_GRACE_MS;
              return notFound && old
                ? ([item.id, { done: 0, needed, notSeen: true }] as const)
                : null;
            }
            return [item.id, { done: Math.min(confirmations, needed), needed }] as const;
          } catch {
            return null;
          }
        }),
      );
      if (live) {
        setProgress(
          new Map(entries.filter((entry): entry is NonNullable<typeof entry> => entry !== null)),
        );
      }
    };
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
    // `key` stands for `tracked`: same ids and txids, same reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return progress;
}
