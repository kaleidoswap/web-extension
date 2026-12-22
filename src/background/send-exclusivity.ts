/**
 * One guarded send at a time per account. The guard snapshots the history,
 * sends, and judges the outcome against that snapshot; two sends in flight at
 * once would share a snapshot and could be taken for each other. A second
 * send while one runs is refused rather than queued: the first's outcome has
 * to be known before another is sensible.
 */
const inFlight = new Map<string, Promise<unknown>>();

export async function withExclusiveSend<T>(key: string, send: () => Promise<T>): Promise<T> {
  if (inFlight.has(key)) {
    throw new Error("A send from this account is already in progress. Wait for it to finish.");
  }
  const run = send();
  inFlight.set(key, run);
  try {
    return await run;
  } finally {
    if (inFlight.get(key) === run) inFlight.delete(key);
  }
}
