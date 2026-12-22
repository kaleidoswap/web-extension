import { describe, expect, it, vi } from "vitest";

import {
  addExternalLightningSats,
  isExternalLightningSourceExpected,
  fetchLightningNwcPortfolioSnapshot,
  parseLightningNwcWholeSats,
} from "@/lib/portfolio/external-lightning";
import { deriveLightningNwcPortfolioState } from "@/hooks/use-lightning-nwc-portfolio";

describe("Lightning portfolio balance", () => {
  it("converts exact wire strings to whole sats without floating-point parsing", () => {
    expect(
      parseLightningNwcWholeSats({ balanceMsat: "123456789", balanceSats: "123456.789" }),
    ).toBe(123_456);
    expect(parseLightningNwcWholeSats({ balanceMsat: "66666000", balanceSats: "66666" })).toBe(
      66_666,
    );
    expect(parseLightningNwcWholeSats({ balanceMsat: "0", balanceSats: "0" })).toBe(0);
  });

  it.each([
    { balanceMsat: "-1000", balanceSats: "-1" },
    { balanceMsat: "1e3", balanceSats: "1" },
    { balanceMsat: "01000", balanceSats: "1" },
    { balanceMsat: "1000", balanceSats: "NaN" },
    { balanceMsat: "1000", balanceSats: "2" },
    {
      balanceMsat: `${(BigInt(Number.MAX_SAFE_INTEGER) + 1n) * 1_000n}`,
      balanceSats: `${BigInt(Number.MAX_SAFE_INTEGER) + 1n}`,
    },
    { balanceMsat: "9".repeat(1_000), balanceSats: "9".repeat(997) },
  ])("rejects malformed, inconsistent, negative, or unsafe wire values: %o", (balance) => {
    expect(parseLightningNwcWholeSats(balance)).toBeNull();
  });

  it("adds the external wallet once and rejects an unsafe aggregate", () => {
    expect(addExternalLightningSats(166_665, 66_666)).toEqual({
      totalSats: 233_331,
      externalContributionSats: 66_666,
      safe: true,
    });
    expect(addExternalLightningSats(Number.MAX_SAFE_INTEGER, 1)).toEqual({
      totalSats: Number.MAX_SAFE_INTEGER,
      externalContributionSats: 0,
      safe: false,
    });
    expect(addExternalLightningSats(10, Number.NaN)).toEqual({
      totalSats: 10,
      externalContributionSats: 0,
      safe: false,
    });
    expect(addExternalLightningSats(10, -1)).toEqual({
      totalSats: 10,
      externalContributionSats: 0,
      safe: false,
    });
  });

  it.each([
    { configured: false, connected: false },
    { configured: true, connected: false },
  ])("does not fetch balance while the provider is unavailable: %o", async (status) => {
    const getStatus = vi.fn().mockResolvedValue(status);
    const getBalance = vi.fn().mockResolvedValue({ balanceMsat: "1000", balanceSats: "1" });

    await expect(fetchLightningNwcPortfolioSnapshot({ getStatus, getBalance })).resolves.toEqual({
      status,
      balance: null,
      balanceUnavailable: false,
    });
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(getBalance).not.toHaveBeenCalled();
  });

  it("fetches the validated balance only after connected status and fails closed", async () => {
    const status = { configured: true, connected: true, network: "signet" };
    const balance = { balanceMsat: "66666000", balanceSats: "66666" };
    const getStatus = vi.fn().mockResolvedValue(status);
    const getBalance = vi.fn().mockResolvedValueOnce(balance);

    await expect(fetchLightningNwcPortfolioSnapshot({ getStatus, getBalance })).resolves.toEqual({
      status,
      balance,
      balanceUnavailable: false,
    });
    expect(getBalance).toHaveBeenCalledTimes(1);

    getBalance.mockRejectedValueOnce(new Error("provider offline"));
    await expect(fetchLightningNwcPortfolioSnapshot({ getStatus, getBalance })).resolves.toEqual({
      status,
      balance: null,
      balanceUnavailable: true,
    });
  });

  it("propagates a failed status query without attempting a balance read", async () => {
    const getStatus = vi.fn().mockRejectedValue(new Error("status unavailable"));
    const getBalance = vi.fn();

    await expect(fetchLightningNwcPortfolioSnapshot({ getStatus, getBalance })).rejects.toThrow(
      "status unavailable",
    );
    expect(getBalance).not.toHaveBeenCalled();
  });

  it("keeps last-known selection but withholds its balance and marks the source partial on status failure", () => {
    const snapshot = {
      status: {
        configured: true,
        connected: false,
        selectedConnected: true,
        selectedNode: "rln" as const,
        selectionIssue: null,
        rlnConfigured: true,
        nwcConfigured: true,
      lndConfigured: false,
      },
      balance: { balanceMsat: "66666000", balanceSats: "66666" },
      balanceUnavailable: false,
    };
    const state = deriveLightningNwcPortfolioState({
      data: snapshot,
      error: new Error("status unavailable"),
      isLoading: false,
      isRefreshing: false,
    });

    expect(state.status?.selectedNode).toBe("rln");
    expect(state.hasBalance).toBe(false);
    expect(state.balanceSats).toBe(0);
    expect(state.statusUnavailable).toBe(true);
    expect(
      isExternalLightningSourceExpected({
        selectedNode: state.status?.selectedNode ?? null,
        statusUnavailable: state.statusUnavailable,
        rlnReady: true,
        rlnConnecting: false,
        walletUnlocking: false,
        rlnConfigured: true,
        nwcLoading: false,
        nwcConfigured: true,
        nwcConnected: false,
      }),
    ).toBe(true);
  });

  it("treats a selected direct LND node like the external-wallet balance source", () => {
    expect(
      isExternalLightningSourceExpected({
        selectedNode: "lnd",
        statusUnavailable: false,
        rlnReady: false,
        rlnConnecting: false,
        walletUnlocking: false,
        rlnConfigured: false,
        nwcLoading: false,
        nwcConfigured: true,
        nwcConnected: true,
      }),
    ).toBe(true);
  });
});
