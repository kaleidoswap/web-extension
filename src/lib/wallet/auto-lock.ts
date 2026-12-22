/**
 * Pure decision logic for the wallet auto-lock policy.
 *
 * Extracted from `auth.slice.ts#checkAutoLock` so the conditions can be unit
 * tested directly without spinning up a Zustand store / chrome.storage shim.
 *
 * The policy:
 *   - If the wallet is already locked → no-op.
 *   - If neither a password nor a passkey is configured (first-run) → no-op.
 *   - If the user opted out (`lockTimeout === -1`) → no-op.
 *   - Otherwise: lock when (now - lastActivityTime) >= lockTimeout.
 *
 * Edge cases under test:
 *   - lockTimeout === 0 should NOT lock immediately (treated as "off"); only
 *     positive values arm the timer. This matches the existing behaviour of
 *     the slice (`>= state.lockTimeout` is true for any non-negative delta
 *     when timeout is 0, so we explicitly exclude 0 here).
 *   - A lastActivityTime in the future (clock skew between popup tabs writing
 *     to storage) should NOT cause an immediate lock — we treat negative
 *     deltas as "no time has passed".
 */

export interface AutoLockInput {
  isLocked: boolean;
  passwordHash: string | null;
  passkeyEnabled?: boolean;
  /** ms; -1 or 0 disables auto-lock. */
  lockTimeout: number;
  /** ms epoch of the most recent user activity. */
  lastActivityTime: number;
}

export function shouldAutoLock(input: AutoLockInput, now: number = Date.now()): boolean {
  if (input.isLocked) return false;
  if (!input.passwordHash && !input.passkeyEnabled) return false;
  if (input.lockTimeout <= 0) return false; // -1 = never, 0 = effectively off
  const elapsed = now - input.lastActivityTime;
  if (!Number.isFinite(elapsed)) return false;
  if (elapsed < 0) return false; // future timestamp = clock skew, ignore
  return elapsed >= input.lockTimeout;
}
