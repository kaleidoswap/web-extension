import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { verifyPasswordArgon2 } from "./crypto";

export const UNLOCK_THROTTLE_AFTER = 5;
export const UNLOCK_THROTTLE_MAX_DELAY_MS = 30_000;

export interface PasswordBackoffState {
  failures: number;
  lockedUntil: number;
}

export class PasswordBackoffError extends Error {
  readonly code = "PASSWORD_BACKOFF";
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    super(`Too many unlock attempts. Try again in ${seconds}s.`);
    this.name = "PasswordBackoffError";
    this.retryAfterMs = retryAfterMs;
  }
}

export function isPasswordBackoffError(error: unknown): error is PasswordBackoffError {
  return (
    error instanceof PasswordBackoffError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "PASSWORD_BACKOFF" &&
      typeof (error as { retryAfterMs?: unknown }).retryAfterMs === "number")
  );
}

export function computePasswordBackoffDelayMs(failures: number): number {
  if (failures <= UNLOCK_THROTTLE_AFTER) return 0;
  const overshoot = failures - UNLOCK_THROTTLE_AFTER;
  return Math.min(1000 * 2 ** (overshoot - 1), UNLOCK_THROTTLE_MAX_DELAY_MS);
}

export function parsePasswordBackoffState(raw: unknown): PasswordBackoffState {
  if (!raw || typeof raw !== "object") {
    return { failures: 0, lockedUntil: 0 };
  }
  const record = raw as { failures?: unknown; lockedUntil?: unknown };
  const failures =
    typeof record.failures === "number" && Number.isFinite(record.failures) && record.failures > 0
      ? Math.floor(record.failures)
      : 0;
  const lockedUntil =
    typeof record.lockedUntil === "number" &&
    Number.isFinite(record.lockedUntil) &&
    record.lockedUntil > 0
      ? record.lockedUntil
      : 0;
  return { failures, lockedUntil };
}

export function getRemainingBackoffMs(state: PasswordBackoffState, now = Date.now()): number {
  return state.lockedUntil > now ? state.lockedUntil - now : 0;
}

export async function readPasswordBackoffState(): Promise<PasswordBackoffState> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.UNLOCK_THROTTLE);
    return parsePasswordBackoffState(stored[STORAGE_KEYS.UNLOCK_THROTTLE]);
  } catch {
    return { failures: 0, lockedUntil: 0 };
  }
}

export async function writePasswordBackoffState(state: PasswordBackoffState): Promise<void> {
  try {
    await chrome.storage.local.set({
      [STORAGE_KEYS.UNLOCK_THROTTLE]: {
        failures: state.failures,
        lockedUntil: state.lockedUntil,
      },
    });
  } catch {
    /* best-effort storage write */
  }
}

export async function getPasswordBackoffRemainingMs(now = Date.now()): Promise<number> {
  const state = await readPasswordBackoffState();
  return getRemainingBackoffMs(state, now);
}

export async function recordPasswordFailure(
  now = Date.now(),
): Promise<{ state: PasswordBackoffState; retryAfterMs: number }> {
  const current = await readPasswordBackoffState();
  const failures = current.failures + 1;
  const delayMs = computePasswordBackoffDelayMs(failures);
  const lockedUntil = delayMs > 0 ? Math.max(current.lockedUntil, now + delayMs) : 0;
  const next: PasswordBackoffState = { failures, lockedUntil };
  await writePasswordBackoffState(next);
  return { state: next, retryAfterMs: getRemainingBackoffMs(next, now) };
}

export async function resetPasswordBackoff(): Promise<void> {
  await writePasswordBackoffState({ failures: 0, lockedUntil: 0 });
}

let pendingVerification: Promise<unknown> = Promise.resolve();

async function withPasswordVerifyLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = async () => {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (locks?.request) {
      return locks.request("kaleidoswap:password-verify", fn);
    }
    return fn();
  };
  const next = pendingVerification.then(run, run);
  pendingVerification = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Shared password check with persisted exponential backoff across all prompts.
 * Checks the persisted throttle before running Argon2id, increments and persists
 * on failure, and resets on success.
 */
export async function verifyPasswordWithBackoff(
  password: string,
  hash: string,
  salt: string,
): Promise<boolean> {
  return withPasswordVerifyLock(async () => {
    const remainingMs = await getPasswordBackoffRemainingMs();
    if (remainingMs > 0) {
      throw new PasswordBackoffError(remainingMs);
    }
    const isValid = await verifyPasswordArgon2(password, hash, salt);
    if (isValid) {
      await resetPasswordBackoff();
      return true;
    }
    await recordPasswordFailure();
    return false;
  });
}
