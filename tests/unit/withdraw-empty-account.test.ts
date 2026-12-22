import { maxSendableRawAmount } from "@/lib/assets/amounts";
import type { UnifiedAssetView } from "@/types/wallet";
import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  getOnchainBalance: vi.fn(),
  getAssetBalance: vi.fn(),
}));

vi.mock("@/lib/runtime/background-api-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/background-api-protocol")>()),
  getOnchainBalance: harness.getOnchainBalance,
  getAssetBalance: harness.getAssetBalance,
}));

import {
  clearWithdrawBalanceValidationError,
  findFundedAlternativeRoute,
  getWithdrawEmptyAccountNotice,
  isWithdrawBlockedByBalance,
  resolveWithdrawBalance,
} from "@/lib/transfers/withdraw-balance";
import { BTC_ASSET_ID } from "@/types/wallet";

const baseArgs = {
  mode: "spendable" as const,
  addressType: "liquid" as const,
  balance: 0,
  assetInventory: [],
  firstConnectedProtocol: undefined,
  selectedAssetAccount: null,
  selectedAssetProtocol: undefined,
};

describe("empty account on the Send screen", () => {
  beforeEach(() => {
    harness.getOnchainBalance.mockReset();
    harness.getAssetBalance.mockReset();
  });

  it("reports an empty BTC account as a notice, not a validation error", async () => {
    harness.getOnchainBalance.mockResolvedValue({ confirmed: 0, total: 0 });

    const resolved = await resolveWithdrawBalance({
      ...baseArgs,
      assetId: BTC_ASSET_ID,
      protocol: "LIQUID",
    });

    expect(resolved).toEqual({ balance: 0, validationError: null, accountEmpty: true });

    const notice = getWithdrawEmptyAccountNotice({
      accountEmpty: resolved.accountEmpty,
      validationError: resolved.validationError,
      assetTicker: "BTC",
      accountLabel: "Liquid",
    });
    expect(notice).toEqual({ assetTicker: "BTC", accountLabel: "Liquid" });
    // The account still cannot pay, so Review stays disabled.
    expect(isWithdrawBlockedByBalance(resolved.validationError, notice)).toBe(true);
  });

  it("reports an empty asset balance as a notice too", async () => {
    harness.getAssetBalance.mockResolvedValue({ spendable: 0 });

    const resolved = await resolveWithdrawBalance({
      ...baseArgs,
      assetId: "rgb:usdt",
      addressType: "rgb",
    });

    expect(resolved.validationError).toBeNull();
    expect(resolved.accountEmpty).toBe(true);
  });

  it("shows no notice and does not block a funded account", async () => {
    harness.getOnchainBalance.mockResolvedValue({ confirmed: 25_000, total: 25_000 });

    const resolved = await resolveWithdrawBalance({
      ...baseArgs,
      assetId: BTC_ASSET_ID,
      protocol: "ARKADE",
      addressType: "arkade",
    });

    expect(resolved).toEqual({ balance: 25_000, validationError: null, accountEmpty: false });
    const notice = getWithdrawEmptyAccountNotice({
      accountEmpty: resolved.accountEmpty,
      validationError: null,
      assetTicker: "BTC",
      accountLabel: "Arkade",
    });
    expect(notice).toBeNull();
    expect(isWithdrawBlockedByBalance(null, notice)).toBe(false);
  });

  it("keeps an invalid address a blocking error and hides the empty notice", () => {
    const invalid = "Error: Invalid Liquid address.";
    const notice = getWithdrawEmptyAccountNotice({
      accountEmpty: true,
      validationError: invalid,
      assetTicker: "BTC",
      accountLabel: "Liquid",
    });

    expect(notice).toBeNull();
    expect(isWithdrawBlockedByBalance(invalid, notice)).toBe(true);
    // Clearing balance state never drops a real destination error.
    expect(clearWithdrawBalanceValidationError(invalid)).toBe(invalid);
  });

  it("still treats a failed asset lookup as a blocking error", async () => {
    harness.getAssetBalance.mockRejectedValue(new Error("unknown asset"));

    const resolved = await resolveWithdrawBalance({
      ...baseArgs,
      assetId: "rgb:missing",
      addressType: "rgb",
    });

    expect(resolved.accountEmpty).toBe(false);
    expect(resolved.validationError).toMatch(/^Error: You don't have this asset/);
    expect(clearWithdrawBalanceValidationError(resolved.validationError)).toBeNull();
  });
});

it("RGB Max never includes incoming or reserved amounts", async () => {
  for (const spendable of [0, 1, 25, 50]) {
    const result = await resolveWithdrawBalance({
      ...baseArgs,
      addressType: "rgb",
      assetId: "rgb:test",
      selectedAssetAccount: "RGB_L1",
      selectedAssetProtocol: "RGB_L1",
      assetInventory: [
        {
          asset_id: "rgb:test",
          accountId: "RGB_L1",
          balance: { spendable, available: 90, total: 100, pending: 30, locked: 20 },
        } as UnifiedAssetView,
      ],
    });
    expect(result.balance).toBe(spendable);
    expect(maxSendableRawAmount(result.balance, 0)).toBeLessThanOrEqual(spendable);
  }
});

describe("funded alternative to an empty account", () => {
  const routes = [
    { account: "ARKADE" as const },
    { account: "SPARK" as const },
    { account: "RGB" as const, disabled: true },
    { account: "LIQUID" as const },
  ];
  const balances: Record<string, number | undefined> = {
    ARKADE: 0,
    SPARK: 0,
    RGB: 50_000,
    LIQUID: 12_000,
  };

  it("offers the first other route whose account has funds", () => {
    expect(
      findFundedAlternativeRoute({
        routes,
        activeAccount: "ARKADE",
        balanceSatFor: (account) => balances[account],
      }),
    ).toEqual({ account: "LIQUID" });
  });

  it("never offers the account that is already selected or a disabled route", () => {
    expect(
      findFundedAlternativeRoute({
        routes,
        activeAccount: "LIQUID",
        balanceSatFor: (account) => balances[account],
      }),
    ).toBeNull();
  });

  it("does not offer an account on another network", () => {
    const networks: Record<string, string> = {
      ARKADE: "signet",
      SPARK: "mainnet",
      LIQUID: "mainnet",
    };
    const funded: Record<string, number> = { ARKADE: 0, SPARK: 40_000, LIQUID: 12_000 };
    expect(
      findFundedAlternativeRoute({
        routes: [{ account: "ARKADE" as const }, { account: "SPARK" as const }],
        activeAccount: "ARKADE",
        balanceSatFor: (account) => funded[account],
        networkFor: (account) => networks[account],
      }),
    ).toBeNull();
    expect(
      findFundedAlternativeRoute({
        routes: [{ account: "SPARK" as const }, { account: "LIQUID" as const }],
        activeAccount: "SPARK",
        balanceSatFor: () => 0,
        networkFor: (account) => networks[account],
      }),
    ).toBeNull();
    expect(
      findFundedAlternativeRoute({
        routes: [{ account: "SPARK" as const }, { account: "LIQUID" as const }],
        activeAccount: "SPARK",
        balanceSatFor: (account) => funded[account],
        networkFor: (account) => networks[account],
      }),
    ).toEqual({ account: "LIQUID" });
  });

  it("treats an unknown balance as empty", () => {
    expect(
      findFundedAlternativeRoute({
        routes: [{ account: "ARKADE" as const }, { account: "SPARK" as const }],
        activeAccount: "ARKADE",
        balanceSatFor: () => undefined,
      }),
    ).toBeNull();
  });
});
