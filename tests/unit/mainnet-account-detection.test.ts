import { describe, expect, it } from "vitest";

import { deriveWalletAccounts, hasMainnetAccount } from "@/lib/wallet/accounts";
import {
  DEFAULT_ACCOUNT_NETWORKS,
  TEST_ACCOUNT_NETWORKS,
  getOnboardingAccountNetworks,
  type WalletAccountNetworkMap,
} from "@/lib/wallet/networks";
import { DEFAULT_PROTOCOL_STATUSES } from "@/lib/wallet/state";

function accountsFor(
  accountNetworks: WalletAccountNetworkMap,
  flags: Partial<Parameters<typeof deriveWalletAccounts>[0]> = {},
) {
  return deriveWalletAccounts({
    protocols: DEFAULT_PROTOCOL_STATUSES,
    rgbL1Configured: true,
    liquidConfigured: true,
    accountNetworks,
    ...flags,
  });
}

describe("hasMainnetAccount", () => {
  it("is false for a wallet imported with the test networks", () => {
    expect(hasMainnetAccount(accountsFor(getOnboardingAccountNetworks("test")))).toBe(false);
  });

  it("is true for a wallet on the default mainnet networks", () => {
    expect(hasMainnetAccount(accountsFor(getOnboardingAccountNetworks("mainnet")))).toBe(true);
  });

  it("is true once a single account of a test wallet moves to mainnet", () => {
    const networks: WalletAccountNetworkMap = {
      ...TEST_ACCOUNT_NETWORKS,
      RGB_L1: { network: "mainnet", networkChangedAt: 1 },
    };
    expect(hasMainnetAccount(accountsFor(networks))).toBe(true);
  });

  it("ignores a mainnet account the user switched off", () => {
    const networks: WalletAccountNetworkMap = {
      ...TEST_ACCOUNT_NETWORKS,
      SPARK: { network: "mainnet", networkChangedAt: null },
    };
    expect(hasMainnetAccount(accountsFor(networks, { sparkEnabled: false }))).toBe(false);
    expect(hasMainnetAccount(accountsFor(networks, { sparkEnabled: true }))).toBe(true);
  });

  it("is false when every mainnet account of a mainnet wallet is off", () => {
    expect(
      hasMainnetAccount(
        accountsFor(DEFAULT_ACCOUNT_NETWORKS, {
          rgbL1Configured: false,
          sparkEnabled: false,
          arkadeEnabled: false,
          liquidConfigured: false,
        }),
      ),
    ).toBe(false);
  });
});
