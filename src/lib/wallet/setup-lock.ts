let fallbackQueue: Promise<void> = Promise.resolve();

/** Serialize wallet mutations across extension tabs. Test and development
 * contexts without Web Locks still serialize mutations within their context. */
export async function withWalletSetupLock<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return await navigator.locks.request("kaleidoswap-wallet-setup", task);
  }
  const result = fallbackQueue.then(task);
  fallbackQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
