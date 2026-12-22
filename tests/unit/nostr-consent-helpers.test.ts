import { describe, expect, it } from "vitest";

import {
  activeTempBlock,
  consentWithoutTempBlock,
  hasRoutineSigning,
  ROUTINE_NOSTR_SIGN_KINDS,
  routineSigningConsent,
} from "@/components/settings/nostr-consent-helpers";

describe("Routine event signing switch", () => {
  it("leaves profile, follow-list and deletion kinds out of the routine set", () => {
    for (const kind of [0, 3, 5]) expect(ROUTINE_NOSTR_SIGN_KINDS).not.toContain(kind);
    const on = routineSigningConsent({}, true);
    expect(on.signKinds).toEqual([...ROUTINE_NOSTR_SIGN_KINDS].sort((a, b) => a - b));
    expect(hasRoutineSigning(on)).toBe(true);
  });

  it("keeps grants made some other way when turned on and then off", () => {
    // The user had approved kind 0 and kind 1 before turning the switch on.
    const before = { signKinds: [0, 1], nip44Decrypt: true, blockedSignKinds: [5] };
    const on = routineSigningConsent(before, true);
    expect(on.signKinds).toContain(0);
    expect(on.routineSignKinds).not.toContain(1);

    const off = routineSigningConsent(on, false);
    expect(off.signKinds).toEqual([0, 1]);
    expect(off.routineSignKinds).toBeUndefined();
    expect(off.nip44Decrypt).toBe(true);
    expect(off.blockedSignKinds).toEqual([5]);
    expect(hasRoutineSigning(off)).toBe(false);
  });

  it("keeps kinds the user approved after turning it on", () => {
    const on = routineSigningConsent({}, true);
    const withKind = { ...on, signKinds: [...(on.signKinds ?? []), 30024] };
    expect(routineSigningConsent(withKind, false).signKinds).toEqual([30024]);
  });

  it("turns off a switch an earlier version turned on, without its record", () => {
    const legacy = {
      signKinds: [
        0, 1, 3, 5, 6, 7, 16, 1111, 9734, 10000, 10002, 10003, 22242, 24133, 27235, 30008, 30009,
        30023, 30078, 30024,
      ],
    };
    expect(hasRoutineSigning(legacy)).toBe(true);
    const off = routineSigningConsent(legacy, false);
    expect(off.signKinds).toEqual([30024]);
    expect(hasRoutineSigning(off)).toBe(false);
  });

  it("replaces legacy full trust either way, and keeps the Schnorr opt-in", () => {
    const off = routineSigningConsent({ all: true, schnorr: true }, false);
    expect(off.all).toBeUndefined();
    expect(off.schnorr).toBe(true);
  });
});

describe("Temporary rejections in Settings", () => {
  const now = 1_000_000;

  it("shows a live 'reject for 1 hour' and hides an expired one", () => {
    const tempBlocked = { signKinds: [1], ops: ["nip44Decrypt"], expiresAt: now + 60_000 };
    expect(activeTempBlock({ tempBlocked }, now)).toEqual(tempBlocked);
    expect(activeTempBlock({ tempBlocked }, now + 60_000)).toBeUndefined();
  });

  it("lifts one rejection and keeps the others", () => {
    const consent = {
      signKinds: [7],
      tempBlocked: { signKinds: [1, 6], ops: ["nip44Decrypt"], expiresAt: now + 60_000 },
    };
    const afterKind = consentWithoutTempBlock(consent, { kind: 1 }, now);
    expect(afterKind.tempBlocked).toEqual({
      signKinds: [6],
      ops: ["nip44Decrypt"],
      expiresAt: now + 60_000,
    });
    expect(afterKind.signKinds).toEqual([7]);

    const afterOp = consentWithoutTempBlock(afterKind, { op: "nip44Decrypt" }, now);
    expect(afterOp.tempBlocked).toEqual({ signKinds: [6], expiresAt: now + 60_000 });

    const cleared = consentWithoutTempBlock(afterOp, { kind: 6 }, now);
    expect(cleared.tempBlocked).toBeUndefined();
    expect(cleared.signKinds).toEqual([7]);
  });
});
