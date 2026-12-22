import { describe, expect, it } from "vitest";

import { fitClusterIconCount, getHeaderStatusTone } from "@/lib/dashboard-header-status";

describe("getHeaderStatusTone", () => {
  const FAULTS = ["unavailable", "not-configured", "error"] as const;
  const TESTNETS = ["testnet", "signet", "regtest"] as const;

  it("leaves a healthy mainnet account entirely uncoloured", () => {
    const tone = getHeaderStatusTone("connected", "mainnet");
    expect(tone.dotClassName).toBeNull();
    expect(tone.chipClassName).not.toMatch(/destructive|warning|success/);
  });

  it("marks a connected test network without treating it as a fault", () => {
    for (const network of TESTNETS) {
      const tone = getHeaderStatusTone("connected", network);
      expect(tone.dotClassName).toBe("bg-warning");
      expect(tone.chipClassName).not.toContain("destructive");
    }
  });

  it("colours the chip and the dot whenever the account is not connected", () => {
    for (const status of FAULTS) {
      for (const network of ["mainnet", "regtest"] as const) {
        const tone = getHeaderStatusTone(status, network);
        expect(tone.chipClassName).toContain("destructive");
        expect(tone.dotClassName).toBe("bg-destructive");
      }
    }
  });

  it("shows connecting as loading, never as a fault", () => {
    for (const network of ["mainnet", "signet"] as const) {
      const tone = getHeaderStatusTone("connecting", network);
      expect(tone.pending).toBe(true);
      expect(tone.dotClassName).toBeNull();
      expect(tone.chipClassName).not.toMatch(/destructive|warning/);
    }
    for (const status of ["connected", ...FAULTS] as const) {
      expect(getHeaderStatusTone(status, "mainnet").pending).toBe(false);
    }
  });

  it("spends colour only on the states worth interrupting for", () => {
    // The point of the exception model: in the common case (everything up, on
    // mainnet) the header carries no colour at all, so a fault is the only
    // coloured thing on the row rather than one of five.
    const healthy = getHeaderStatusTone("connected", "mainnet");
    const broken = getHeaderStatusTone("error", "mainnet");
    expect(healthy.dotClassName).toBeNull();
    expect(broken.dotClassName).not.toBeNull();
  });

  it("names the reason behind every corner dot, and only when there is a dot", () => {
    for (const status of ["connected", "connecting", ...FAULTS] as const) {
      for (const network of ["mainnet", ...TESTNETS] as const) {
        const tone = getHeaderStatusTone(status, network);
        expect(tone.attention === null).toBe(tone.dotClassName === null);
      }
    }
    expect(getHeaderStatusTone("connected", "signet").attention).toBe("test-network");
    expect(getHeaderStatusTone("error", "signet").attention).toBe("not-connected");
    expect(getHeaderStatusTone("unavailable", "mainnet").attention).toBe("not-connected");
  });

  it("never returns an animated state", () => {
    for (const status of ["connected", "connecting", ...FAULTS] as const) {
      const tone = getHeaderStatusTone(status, "mainnet");
      expect(tone.chipClassName).not.toContain("animate");
      expect(tone.dotClassName ?? "").not.toContain("animate");
    }
  });
});

describe("fitClusterIconCount", () => {
  // kaleido-ui FilterDropdown cluster: 24px icons overlapping by 8px, so the
  // first icon costs 24px and every extra one 16px; the "+N" badge needs ~22px.
  it("shows every option when they all fit", () => {
    expect(fitClusterIconCount({ space: 24 + 4 * 16, optionCount: 5 })).toBe(5);
    expect(fitClusterIconCount({ space: 500, optionCount: 3 })).toBe(3);
  });

  it("never shows more icons than there are options (no phantom +0 badge)", () => {
    expect(fitClusterIconCount({ space: 500, optionCount: 2 })).toBe(2);
  });

  it("drops icons one by one as space shrinks", () => {
    // 5 icons need 24 + 4*16 = 88px without a badge.
    expect(fitClusterIconCount({ space: 88, optionCount: 5 })).toBe(5);
    // 87px: 5 icons don't fit; with the +N badge reserve (22px) 3 icons need
    // 24 + 2*16 + 22 = 78px, so 3 icons + "+2" fit.
    expect(fitClusterIconCount({ space: 87, optionCount: 5 })).toBe(3);
    expect(fitClusterIconCount({ space: 78, optionCount: 5 })).toBe(3);
    expect(fitClusterIconCount({ space: 77, optionCount: 5 })).toBe(2);
    expect(fitClusterIconCount({ space: 70, optionCount: 5 })).toBe(2);
  });

  it("reserves room for the overflow badge whenever icons are hidden", () => {
    // 4 icons alone would fit in 72px, but hiding the 5th needs the badge:
    // 72 - 22 = 50px left for icons, which only fits 2.
    expect(fitClusterIconCount({ space: 72, optionCount: 5 })).toBe(2);
  });

  it("degrades to just the overflow badge in extremely tight spaces", () => {
    expect(fitClusterIconCount({ space: 30, optionCount: 5 })).toBe(0);
    expect(fitClusterIconCount({ space: 0, optionCount: 5 })).toBe(0);
  });

  it("handles an empty option list", () => {
    expect(fitClusterIconCount({ space: 200, optionCount: 0 })).toBe(0);
  });
});
