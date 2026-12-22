import { describe, it, expect } from "vitest";
import { shouldAutoLock, type AutoLockInput } from "@/lib/wallet/auto-lock";

const baseInput: AutoLockInput = {
  isLocked: false,
  passwordHash: "deadbeef".repeat(8),
  lockTimeout: 60_000,
  lastActivityTime: 1_000_000,
};

describe("shouldAutoLock — guard clauses", () => {
  it("returns false when the wallet is already locked", () => {
    expect(
      shouldAutoLock({ ...baseInput, isLocked: true }, baseInput.lastActivityTime + 999_999),
    ).toBe(false);
  });

  it("returns false when no password is configured (first run)", () => {
    expect(
      shouldAutoLock({ ...baseInput, passwordHash: null }, baseInput.lastActivityTime + 999_999),
    ).toBe(false);
  });

  it("returns false when lockTimeout === -1 (user opted out)", () => {
    expect(
      shouldAutoLock({ ...baseInput, lockTimeout: -1 }, baseInput.lastActivityTime + 999_999),
    ).toBe(false);
  });

  it("returns false when lockTimeout === 0 (treated as off, not 'lock instantly')", () => {
    // The previous slice implementation used `>=` against lockTimeout, which
    // would have locked instantly for a 0 ms timeout. The pure helper closes
    // that footgun.
    expect(
      shouldAutoLock({ ...baseInput, lockTimeout: 0 }, baseInput.lastActivityTime + 999_999),
    ).toBe(false);
  });
});

describe("shouldAutoLock — time math", () => {
  it("returns false when elapsed time < lockTimeout", () => {
    expect(
      shouldAutoLock({ ...baseInput, lockTimeout: 60_000 }, baseInput.lastActivityTime + 59_999),
    ).toBe(false);
  });

  it("returns true exactly at lockTimeout", () => {
    expect(
      shouldAutoLock({ ...baseInput, lockTimeout: 60_000 }, baseInput.lastActivityTime + 60_000),
    ).toBe(true);
  });

  it("returns true past lockTimeout", () => {
    expect(
      shouldAutoLock({ ...baseInput, lockTimeout: 60_000 }, baseInput.lastActivityTime + 90_000),
    ).toBe(true);
  });
});

describe("shouldAutoLock — clock-skew + race conditions", () => {
  it("does not lock when lastActivityTime is in the future (clock skew)", () => {
    // Two popup windows with skewed clocks could write a lastActivityTime
    // that's ahead of the SW's `now`. We must not interpret a negative
    // delta as "the timeout already elapsed".
    expect(
      shouldAutoLock(
        { ...baseInput, lockTimeout: 60_000, lastActivityTime: 2_000_000 },
        1_000_000,
      ),
    ).toBe(false);
  });

  it("does not lock when now === lastActivityTime (no time elapsed)", () => {
    expect(
      shouldAutoLock({ ...baseInput, lockTimeout: 60_000 }, baseInput.lastActivityTime),
    ).toBe(false);
  });

  it("treats a non-finite lockTimeout as a no-op rather than throwing", () => {
    // Defensive: storage corruption could surface a NaN value.
    expect(
      shouldAutoLock(
        { ...baseInput, lockTimeout: NaN as unknown as number },
        baseInput.lastActivityTime + 999_999,
      ),
    ).toBe(false);
  });

  it("treats a non-finite lastActivityTime as a no-op", () => {
    expect(
      shouldAutoLock(
        { ...baseInput, lastActivityTime: NaN as unknown as number },
        baseInput.lastActivityTime + 999_999,
      ),
    ).toBe(false);
  });

  it("a sequence of recordActivity-style updates correctly defers the lock", () => {
    // Simulates the race: lock-checker fires every minute, user touches the
    // popup midway, lastActivityTime gets bumped — the next check must NOT
    // lock until the new deadline passes.
    let lastActivityTime = 1_000_000;
    const lockTimeout = 60_000;

    // T = +30s: still under timeout
    expect(shouldAutoLock({ ...baseInput, lockTimeout, lastActivityTime }, 1_030_000)).toBe(false);

    // T = +50s: user moves mouse → activity recorded
    lastActivityTime = 1_050_000;

    // T = +70s: only 20s since last activity, must not lock
    expect(shouldAutoLock({ ...baseInput, lockTimeout, lastActivityTime }, 1_070_000)).toBe(false);

    // T = +120s: 70s since last activity, must lock
    expect(shouldAutoLock({ ...baseInput, lockTimeout, lastActivityTime }, 1_120_000)).toBe(true);
  });
});
