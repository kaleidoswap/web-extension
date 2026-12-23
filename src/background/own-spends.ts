/**
 * Transactions this wallet broadcast through flows other than the one being
 * judged: maker-v2 lockups, swap claims and refunds, the other send route.
 * A send guard reading the account's history for "the transaction my send
 * became" must not take one of these for it. Bounded, in local storage so it
 * survives a worker restart.
 */
const KEY = "own_spend_txids";
const LIMIT = 200;

let writeQueue: Promise<void> = Promise.resolve();

export async function rememberOwnSpend(txid: string | null | undefined): Promise<void> {
  if (!txid) return;
  const run = async () => {
    const known = await ownSpendTxids();
    known.delete(txid);
    const next = [...known, txid].slice(-LIMIT);
    await chrome.storage.local.set({ [KEY]: next }).catch(() => undefined);
  };
  const next = writeQueue.then(run, run);
  writeQueue = next.catch(() => undefined);
  return next;
}

export async function ownSpendTxids(): Promise<Set<string>> {
  const stored = await chrome.storage.local.get(KEY).catch(() => ({}) as Record<string, unknown>);
  const list = (stored as Record<string, unknown>)[KEY];
  return new Set(Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : []);
}
