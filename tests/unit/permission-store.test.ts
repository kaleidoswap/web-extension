import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { clearStorage } from "./setup";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  approveWebAppOrigin,
  isApprovedWebAppOrigin,
  getApprovedWebAppOrigins,
  getOriginPermission,
  revokeWebAppOrigin,
  setSpendingAllowance,
  checkAllowance,
  recordSpend,
  reserveSpend,
  releaseSpend,
  blockWebAppOrigin,
  unblockWebAppOrigin,
  isBlockedWebAppOrigin,
  getBlockedWebAppOrigins,
  hasNostrConsent,
  getNostrConsentDecision,
  grantNostrConsent,
  clearNostrConsent,
  setNostrConsent,
  setNostrConsentPreset,
  REASONABLE_NOSTR_SIGN_KINDS,
} from "@/background/permission-store";

const ORIGIN = "https://app.example.com";
const OTHER = "https://other.example.com";

describe("permission-store — approval", () => {
  beforeEach(() => clearStorage());

  it("starts with no approved origins", async () => {
    expect(await getApprovedWebAppOrigins()).toEqual([]);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
  });

  it("approves and persists an origin", async () => {
    await approveWebAppOrigin(ORIGIN);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(true);
    expect(await getApprovedWebAppOrigins()).toEqual([ORIGIN]);
  });

  it("stores approvals in persistent local storage", async () => {
    await approveWebAppOrigin(ORIGIN);
    const stored = await chrome.storage.local.get(STORAGE_KEYS.WEBAPP_PERMISSIONS);
    expect(stored[STORAGE_KEYS.WEBAPP_PERMISSIONS]).toMatchObject({
      [ORIGIN]: { origin: ORIGIN },
    });
  });

  it("approving twice does not duplicate or reset the record", async () => {
    await approveWebAppOrigin(ORIGIN);
    const first = await getOriginPermission(ORIGIN);
    await approveWebAppOrigin(ORIGIN);
    const second = await getOriginPermission(ORIGIN);
    expect(second?.approvedAt).toBe(first?.approvedAt);
    expect(await getApprovedWebAppOrigins()).toEqual([ORIGIN]);
  });

  it("revokes an origin", async () => {
    await approveWebAppOrigin(ORIGIN);
    await revokeWebAppOrigin(ORIGIN);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
  });

  it("tolerates a malformed stored value", async () => {
    await chrome.storage.local.set({ [STORAGE_KEYS.WEBAPP_PERMISSIONS]: ["legacy-array"] });
    expect(await getApprovedWebAppOrigins()).toEqual([]);
  });
});

describe("permission-store — spending allowance", () => {
  beforeEach(() => clearStorage());

  it("defaults to NO allowance: checkAllowance is never within budget", async () => {
    await approveWebAppOrigin(ORIGIN);
    const check = await checkAllowance(ORIGIN, "BTC", 1);
    expect(check.hasAllowance).toBe(false);
    expect(check.withinBudget).toBe(false);
  });

  it("permits spends within a granted allowance", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const check = await checkAllowance(ORIGIN, "BTC", 4_000);
    expect(check.hasAllowance).toBe(true);
    expect(check.withinBudget).toBe(true);
    expect(check.remaining).toBe(6_000);
  });

  it("denies a spend that exceeds the allowance", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const check = await checkAllowance(ORIGIN, "BTC", 20_000);
    expect(check.withinBudget).toBe(false);
  });

  it("recordSpend depletes the rolling budget", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    await recordSpend(ORIGIN, "BTC", 7_000);
    const check = await checkAllowance(ORIGIN, "BTC", 4_000);
    expect(check.withinBudget).toBe(false);
    const ok = await checkAllowance(ORIGIN, "BTC", 3_000);
    expect(ok.withinBudget).toBe(true);
  });

  it("a zero-amount spend is never within budget", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const check = await checkAllowance(ORIGIN, "BTC", 0);
    expect(check.withinBudget).toBe(false);
  });

  it("allowances are isolated per asset", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    expect((await checkAllowance(ORIGIN, "rgb:abc", 1)).hasAllowance).toBe(false);
  });

  it("allowances are isolated per origin", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    expect((await checkAllowance(OTHER, "BTC", 1)).hasAllowance).toBe(false);
  });

  it("setting a limit <= 0 removes the allowance", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    await setSpendingAllowance(ORIGIN, "BTC", 0);
    expect((await checkAllowance(ORIGIN, "BTC", 1)).hasAllowance).toBe(false);
  });

  it("granting an allowance approves the origin as a side effect", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(true);
  });

  it("resets the budget after the rolling window elapses", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await setSpendingAllowance(ORIGIN, "BTC", 10_000);
      await recordSpend(ORIGIN, "BTC", 9_000);
      expect((await checkAllowance(ORIGIN, "BTC", 5_000)).withinBudget).toBe(false);

      vi.setSystemTime(new Date("2026-01-02T01:00:00Z"));
      expect((await checkAllowance(ORIGIN, "BTC", 9_000)).withinBudget).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recordSpend is a no-op for origins without an allowance", async () => {
    await approveWebAppOrigin(ORIGIN);
    await recordSpend(ORIGIN, "BTC", 1_000);
    expect((await checkAllowance(ORIGIN, "BTC", 1)).hasAllowance).toBe(false);
  });
});

describe("permission-store — reserveSpend / releaseSpend (atomic)", () => {
  beforeEach(() => clearStorage());

  it("reserves an in-budget spend and deducts it atomically", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const r = await reserveSpend(ORIGIN, "BTC", 4_000);
    expect(r.reserved).toBe(true);
    expect(r.remaining).toBe(6_000);
    expect((await checkAllowance(ORIGIN, "BTC", 6_000)).withinBudget).toBe(true);
    expect((await checkAllowance(ORIGIN, "BTC", 6_001)).withinBudget).toBe(false);
  });

  it("does not reserve an over-budget spend and leaves the budget untouched", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const r = await reserveSpend(ORIGIN, "BTC", 12_000);
    expect(r.reserved).toBe(false);
    expect(r.hasAllowance).toBe(true);
    expect((await checkAllowance(ORIGIN, "BTC", 10_000)).withinBudget).toBe(true);
  });

  it("does not reserve when the origin has no allowance", async () => {
    await approveWebAppOrigin(ORIGIN);
    const r = await reserveSpend(ORIGIN, "BTC", 1_000);
    expect(r.reserved).toBe(false);
    expect(r.hasAllowance).toBe(false);
  });

  it("never reserves a zero or non-finite amount", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    expect((await reserveSpend(ORIGIN, "BTC", 0)).reserved).toBe(false);
    expect((await reserveSpend(ORIGIN, "BTC", Number.NaN)).reserved).toBe(false);
  });

  it("releaseSpend returns a reserved amount to the budget", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    const reservation = await reserveSpend(ORIGIN, "BTC", 8_000);
    if (!reservation.reserved) throw new Error("Expected an allowance reservation");
    expect(await releaseSpend(ORIGIN, "BTC", 8_000, reservation)).toBe(true);
    expect((await checkAllowance(ORIGIN, "BTC", 10_000)).withinBudget).toBe(true);
  });

  it.each([undefined, 20])(
    "keeps newer spend after an older window closes (fee cap %s)",
    async (feeCap) => {
      const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
      try {
        await setSpendingAllowance(ORIGIN, "BTC", 100, 500);
        const old = await reserveSpend(ORIGIN, "BTC", 10, feeCap);
        if (!old.reserved) throw new Error("Expected an allowance reservation");
        expect(old.windowStart).toBe(1_000);

        clock.mockReturnValue(1_600);
        await reserveSpend(ORIGIN, "BTC", 25);
        expect(await releaseSpend(ORIGIN, "BTC", 10 + (feeCap ?? 0), old)).toBe(false);
        expect((await getOriginPermission(ORIGIN))?.allowances?.BTC?.spent).toBe(25);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it("keeps spend against a replacement allowance created at the same time", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      await setSpendingAllowance(ORIGIN, "BTC", 100);
      const old = await reserveSpend(ORIGIN, "BTC", 30);
      if (!old.reserved) throw new Error("Expected an allowance reservation");
      await setSpendingAllowance(ORIGIN, "BTC", 100);
      const replacement = await reserveSpend(ORIGIN, "BTC", 40);
      if (!replacement.reserved) throw new Error("Expected a replacement reservation");
      expect(replacement.windowStart).toBe(old.windowStart);
      expect(await releaseSpend(ORIGIN, "BTC", 30, old)).toBe(false);
      expect((await getOriginPermission(ORIGIN))?.allowances?.BTC?.spent).toBe(40);
    } finally {
      clock.mockRestore();
    }
  });

  it("serializes concurrent reservations — no double-spend past the cap", async () => {
    await setSpendingAllowance(ORIGIN, "BTC", 10_000);
    // Six parallel 2,000-sat reservations against a 10,000 cap: at most five
    // may be reserved. Without the write lock all six would pass the check.
    const results = await Promise.all(
      Array.from({ length: 6 }, () => reserveSpend(ORIGIN, "BTC", 2_000)),
    );
    expect(results.filter((r) => r.reserved).length).toBe(5);
    expect((await checkAllowance(ORIGIN, "BTC", 1)).withinBudget).toBe(false);
  });
});

describe("permission-store — origin block-list", () => {
  beforeEach(() => clearStorage());

  it("blocks an origin and reports it as blocked", async () => {
    await blockWebAppOrigin(ORIGIN);
    expect(await isBlockedWebAppOrigin(ORIGIN)).toBe(true);
    expect(await isBlockedWebAppOrigin(OTHER)).toBe(false);
    expect(await getBlockedWebAppOrigins()).toEqual([ORIGIN]);
  });

  it("blocking revokes an existing approval", async () => {
    await approveWebAppOrigin(ORIGIN);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(true);
    await blockWebAppOrigin(ORIGIN);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
  });

  it("a blocked origin cannot be approved", async () => {
    await blockWebAppOrigin(ORIGIN);
    await approveWebAppOrigin(ORIGIN);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
  });

  it("blocking is idempotent", async () => {
    await blockWebAppOrigin(ORIGIN);
    await blockWebAppOrigin(ORIGIN);
    expect(await getBlockedWebAppOrigins()).toEqual([ORIGIN]);
  });

  it("unblock removes the origin and does not re-grant approval", async () => {
    await approveWebAppOrigin(ORIGIN);
    await blockWebAppOrigin(ORIGIN);
    await unblockWebAppOrigin(ORIGIN);
    expect(await isBlockedWebAppOrigin(ORIGIN)).toBe(false);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
  });
});

describe("permission-store — Nostr consent", () => {
  beforeEach(() => clearStorage());

  it("has no standing consent by default", async () => {
    await approveWebAppOrigin(ORIGIN);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(false);
    expect(await hasNostrConsent(ORIGIN, { type: "nip44Encrypt" })).toBe(false);
  });

  it("remembers a single event kind without covering others", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op");
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(true);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 30023 })).toBe(false);
  });

  it("accumulates multiple remembered kinds", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op");
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 7 }, "op");
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent?.signKinds).toEqual([1, 7]);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 7 })).toBe(true);
  });

  it('scope "all" covers every operation and kind', async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "all");
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 99 })).toBe(true);
    expect(await hasNostrConsent(ORIGIN, { type: "nip04Decrypt" })).toBe(true);
    expect(await hasNostrConsent(ORIGIN, { type: "nip44Encrypt" })).toBe(true);
  });

  it("remembers an encrypt/decrypt op independently", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "nip44Encrypt" }, "op");
    expect(await hasNostrConsent(ORIGIN, { type: "nip44Encrypt" })).toBe(true);
    expect(await hasNostrConsent(ORIGIN, { type: "nip44Decrypt" })).toBe(false);
  });

  it("replaces granular consent and sanitizes duplicate sign kinds", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsent(ORIGIN, {
      signKinds: [7, 1, 7, -1, 65536],
      nip44Decrypt: true,
    });

    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent).toEqual({
      signKinds: [1, 7],
      nip44Decrypt: true,
    });
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(true);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 65536 })).toBe(false);
    expect(await hasNostrConsent(ORIGIN, { type: "nip44Decrypt" })).toBe(true);
  });

  it("does not replace granular consent for an origin that was never approved", async () => {
    await setNostrConsent(ORIGIN, { all: true });
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(false);
  });

  it("does not remember for an origin that was never approved", async () => {
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op");
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(false);
  });

  it("clearNostrConsent re-enables prompts but keeps the approval", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "all");
    await clearNostrConsent(ORIGIN);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(false);
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(true);
  });

  it("revoking an origin drops its consent", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "all");
    await revokeWebAppOrigin(ORIGIN);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(false);
  });

  it("consent is isolated per origin", async () => {
    await approveWebAppOrigin(ORIGIN);
    await approveWebAppOrigin(OTHER);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "all");
    expect(await hasNostrConsent(OTHER, { type: "sign", kind: 1 })).toBe(false);
  });
});

describe("permission-store — Nostr deny-permanently + expiring grants", () => {
  beforeEach(() => clearStorage());

  it("a blocked kind wins over the same kind on the allow side", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsent(ORIGIN, { signKinds: [1], blockedSignKinds: [1] });
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("deny");
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(false);
  });

  it("a blockedOps deny beats all:true (blocked > all)", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsent(ORIGIN, { all: true, blockedOps: { nip44Decrypt: true } });
    expect(await getNostrConsentDecision(ORIGIN, { type: "nip44Decrypt" })).toBe("deny");
    // Everything else still rides the blanket allow.
    expect(await getNostrConsentDecision(ORIGIN, { type: "nip44Encrypt" })).toBe("allow");
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("allow");
  });

  it("a blocked sign kind beats all:true too", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsent(ORIGIN, { all: true, blockedSignKinds: [30078] });
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 30078 })).toBe("deny");
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("allow");
  });

  it("a deny grant removes a prior allow and auto-rejects from then on", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op");
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("allow");

    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", { action: "deny" });
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("deny");
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent?.signKinds).toBeUndefined();
    expect(perm?.nostrConsent?.blockedSignKinds).toEqual([1]);
  });

  it("a deny grant on an encrypt op clears its standing allow", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "nip44Decrypt" }, "op");
    await grantNostrConsent(ORIGIN, { type: "nip44Decrypt" }, "op", { action: "deny" });
    expect(await getNostrConsentDecision(ORIGIN, { type: "nip44Decrypt" })).toBe("deny");
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent?.nip44Decrypt).toBeUndefined();
    expect(perm?.nostrConsent?.blockedOps).toEqual({ nip44Decrypt: true });
  });

  it("a later permanent allow lifts the block", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", { action: "deny" });
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op");
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("allow");
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent?.blockedSignKinds).toBeUndefined();
  });

  it("scope 'all' deny is rejected", async () => {
    await approveWebAppOrigin(ORIGIN);
    await expect(
      grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "all", { action: "deny" }),
    ).rejects.toThrow(/scope 'all' deny not supported/);
  });

  it("keeps the payment budget independent of consent to sign a zap", async () => {
    const zap = { type: "sign", kind: 9734 } as const;
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 400);
    expect(await getNostrConsentDecision(ORIGIN, zap)).toBe("ask");
    await grantNostrConsent(ORIGIN, zap, "op", { action: "allow" });
    expect(await getNostrConsentDecision(ORIGIN, zap)).toBe("allow");
    await setSpendingAllowance(ORIGIN, "BTC", 0);
    expect(await getNostrConsentDecision(ORIGIN, zap)).toBe("allow");
  });

  it("honours an explicit 9734 block with a budget", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setSpendingAllowance(ORIGIN, "BTC", 400);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 9734 }, "op", { action: "deny" });
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 9734 })).toBe("deny");
  });

  it("a temp grant allows before expiry and reverts to 'ask' after (pruning temp)", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await approveWebAppOrigin(ORIGIN);
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", { ttlMs: 60_000 });
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("allow");
      // Only the granted kind is covered.
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 7 })).toBe("ask");

      vi.setSystemTime(new Date("2026-01-01T00:01:01Z"));
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("ask");
      // The expired bucket was lazily pruned from storage.
      const perm = await getOriginPermission(ORIGIN);
      expect(perm?.nostrConsent?.temp).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("temp grants for ops and kinds share one bucket and the max expiry", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await approveWebAppOrigin(ORIGIN);
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", { ttlMs: 60_000 });
      await grantNostrConsent(ORIGIN, { type: "nip44Encrypt" }, "op", { ttlMs: 30_000 });
      const perm = await getOriginPermission(ORIGIN);
      expect(perm?.nostrConsent?.temp?.signKinds).toEqual([1]);
      expect(perm?.nostrConsent?.temp?.ops).toEqual(["nip44Encrypt"]);
      // Shared expiry never shrinks: max(existing, now+ttl).
      expect(perm?.nostrConsent?.temp?.expiresAt).toBe(Date.now() + 60_000);
      expect(await getNostrConsentDecision(ORIGIN, { type: "nip44Encrypt" })).toBe("allow");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a deny strips the op from an existing temp bucket", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await approveWebAppOrigin(ORIGIN);
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", { ttlMs: 60_000 });
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", { action: "deny" });
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("deny");
      const perm = await getOriginPermission(ORIGIN);
      expect(perm?.nostrConsent?.temp).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("setNostrConsent sanitizes the new fields", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsent(ORIGIN, {
      blockedSignKinds: [7, 7, -1, 65536, 1],
      blockedOps: { nip04Encrypt: true, bogus: true } as never,
      temp: { signKinds: [3, -5], ops: ["nip44Decrypt", "junk"], expiresAt: Date.now() + 1000 },
    });
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent?.blockedSignKinds).toEqual([1, 7]);
    expect(perm?.nostrConsent?.blockedOps).toEqual({ nip04Encrypt: true });
    expect(perm?.nostrConsent?.temp?.signKinds).toEqual([3]);
    expect(perm?.nostrConsent?.temp?.ops).toEqual(["nip44Decrypt"]);
  });

  it("setNostrConsent sanitizes tempBlocked like temp", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsent(ORIGIN, {
      tempBlocked: {
        signKinds: [9, 9, -1],
        ops: ["nip04Decrypt", "junk"],
        expiresAt: Date.now() + 1000,
      },
    });
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent?.tempBlocked?.signKinds).toEqual([9]);
    expect(perm?.nostrConsent?.tempBlocked?.ops).toEqual(["nip04Decrypt"]);
  });
});

describe("permission-store — Nostr temporary denies (tempBlocked)", () => {
  beforeEach(() => clearStorage());

  it("a temp deny blocks before expiry and reverts to 'ask' after (pruning tempBlocked)", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await approveWebAppOrigin(ORIGIN);
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", {
        action: "deny",
        ttlMs: 3_600_000,
      });
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("deny");
      // Only the denied kind is covered.
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 7 })).toBe("ask");

      vi.setSystemTime(new Date("2026-01-01T01:00:01Z"));
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("ask");
      // The expired bucket was lazily pruned from storage.
      const perm = await getOriginPermission(ORIGIN);
      expect(perm?.nostrConsent?.tempBlocked).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a deny with a ttl does NOT create a permanent block", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await approveWebAppOrigin(ORIGIN);
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", {
        action: "deny",
        ttlMs: 3_600_000,
      });
      await grantNostrConsent(ORIGIN, { type: "nip44Decrypt" }, "op", {
        action: "deny",
        ttlMs: 3_600_000,
      });
      const perm = await getOriginPermission(ORIGIN);
      expect(perm?.nostrConsent?.blockedSignKinds).toBeUndefined();
      expect(perm?.nostrConsent?.blockedOps).toBeUndefined();
      expect(perm?.nostrConsent?.tempBlocked?.signKinds).toEqual([1]);
      expect(perm?.nostrConsent?.tempBlocked?.ops).toEqual(["nip44Decrypt"]);

      vi.setSystemTime(new Date("2026-01-01T01:00:01Z"));
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("ask");
      expect(await getNostrConsentDecision(ORIGIN, { type: "nip44Decrypt" })).toBe("ask");
    } finally {
      vi.useRealTimers();
    }
  });

  it("an allow grant lifts a live temp deny", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", {
      action: "deny",
      ttlMs: 3_600_000,
    });
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("deny");

    await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op");
    expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("allow");
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent?.tempBlocked).toBeUndefined();
  });

  it("a temp allow grant also lifts a temp deny on the same op", async () => {
    await approveWebAppOrigin(ORIGIN);
    await grantNostrConsent(ORIGIN, { type: "nip44Decrypt" }, "op", {
      action: "deny",
      ttlMs: 3_600_000,
    });
    await grantNostrConsent(ORIGIN, { type: "nip44Decrypt" }, "op", { ttlMs: 3_600_000 });
    expect(await getNostrConsentDecision(ORIGIN, { type: "nip44Decrypt" })).toBe("allow");
    const perm = await getOriginPermission(ORIGIN);
    expect(perm?.nostrConsent?.tempBlocked).toBeUndefined();
  });

  it("a temp deny strips the op from the temp-allow bucket", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await approveWebAppOrigin(ORIGIN);
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", { ttlMs: 3_600_000 });
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 7 }, "op", { ttlMs: 3_600_000 });
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", {
        action: "deny",
        ttlMs: 3_600_000,
      });
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("deny");
      // The other temp allow is untouched.
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 7 })).toBe("allow");
      const perm = await getOriginPermission(ORIGIN);
      expect(perm?.nostrConsent?.temp?.signKinds).toEqual([7]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an unexpired temp deny outranks all:true and a standing allow", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await approveWebAppOrigin(ORIGIN);
      await setNostrConsent(ORIGIN, {
        all: true,
        signKinds: [1],
        tempBlocked: { signKinds: [1], expiresAt: Date.now() + 3_600_000 },
      });
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("deny");
      // After expiry the blanket allow applies again.
      vi.setSystemTime(new Date("2026-01-01T01:00:01Z"));
      expect(await getNostrConsentDecision(ORIGIN, { type: "sign", kind: 1 })).toBe("allow");
    } finally {
      vi.useRealTimers();
    }
  });

  it("temp denies merge kinds/ops and keep the max expiry", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      await approveWebAppOrigin(ORIGIN);
      await grantNostrConsent(ORIGIN, { type: "sign", kind: 1 }, "op", {
        action: "deny",
        ttlMs: 3_600_000,
      });
      await grantNostrConsent(ORIGIN, { type: "nip04Encrypt" }, "op", {
        action: "deny",
        ttlMs: 60_000,
      });
      const perm = await getOriginPermission(ORIGIN);
      expect(perm?.nostrConsent?.tempBlocked?.signKinds).toEqual([1]);
      expect(perm?.nostrConsent?.tempBlocked?.ops).toEqual(["nip04Encrypt"]);
      // Shared expiry never shrinks: max(existing, now+ttl).
      expect(perm?.nostrConsent?.tempBlocked?.expiresAt).toBe(Date.now() + 3_600_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("permission-store — Nostr connect presets", () => {
  beforeEach(() => clearStorage());

  it('"all" preset trusts every operation', async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsentPreset(ORIGIN, "all");
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 99999 })).toBe(true);
    expect(await hasNostrConsent(ORIGIN, { type: "nip44Decrypt" })).toBe(true);
  });

  it('"reasonable" preset auto-approves relay sign-in only', async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsentPreset(ORIGIN, "reasonable");
    expect(REASONABLE_NOSTR_SIGN_KINDS).toEqual([22242]);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 22242 })).toBe(true);
    // Notes, deletions, Nostr Connect and HTTP auth all prompt.
    for (const kind of [1, 5, 24133, 27235]) {
      expect(await hasNostrConsent(ORIGIN, { type: "sign", kind })).toBe(false);
    }
    // …but encrypt/decrypt is gated separately — decrypting can expose private
    // messages to the site, so "reasonable" deliberately leaves it prompting
    // (see reasonableNostrConsent() in permission-store.ts).
    expect(await hasNostrConsent(ORIGIN, { type: "nip04Encrypt" })).toBe(false);
    expect(await hasNostrConsent(ORIGIN, { type: "nip44Decrypt" })).toBe(false);
    // …and an off-whitelist kind still prompts.
    const offList = 999999;
    expect(REASONABLE_NOSTR_SIGN_KINDS.includes(offList)).toBe(false);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: offList })).toBe(false);
  });

  it('"paranoid" preset clears standing consent so everything prompts', async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsentPreset(ORIGIN, "all");
    await setNostrConsentPreset(ORIGIN, "paranoid");
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(false);
    expect(await hasNostrConsent(ORIGIN, { type: "nip44Encrypt" })).toBe(false);
  });

  it("a later preset replaces an earlier one", async () => {
    await approveWebAppOrigin(ORIGIN);
    await setNostrConsentPreset(ORIGIN, "all");
    await setNostrConsentPreset(ORIGIN, "reasonable");
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 99999 })).toBe(false);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 22242 })).toBe(true);
  });

  it("does not apply a preset to an unapproved origin", async () => {
    await setNostrConsentPreset(ORIGIN, "all");
    expect(await isApprovedWebAppOrigin(ORIGIN)).toBe(false);
    expect(await hasNostrConsent(ORIGIN, { type: "sign", kind: 1 })).toBe(false);
  });
});

afterEach(() => clearStorage());
