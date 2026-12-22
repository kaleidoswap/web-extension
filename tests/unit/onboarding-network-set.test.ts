import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ACCOUNT_NETWORKS,
  SUPPORTED_ACCOUNT_NETWORKS,
  TEST_ACCOUNT_NETWORKS,
  getOnboardingAccountNetworks,
  type WalletAccountProtocol,
} from "@/lib/wallet/networks";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("onboarding network set", () => {
  it("maps the test set to a supported non-mainnet network for every account", () => {
    for (const [protocol, state] of Object.entries(TEST_ACCOUNT_NETWORKS)) {
      expect(SUPPORTED_ACCOUNT_NETWORKS[protocol as WalletAccountProtocol]).toContain(
        state.network,
      );
      expect(state.network).not.toBe("mainnet");
    }
  });

  it("puts RGB-L1 on Mutinynet, where the test faucet and makers run", () => {
    expect(TEST_ACCOUNT_NETWORKS.RGB_L1.network).toBe("mutinynet");
  });

  it("offers test networks on create from the accounts step", () => {
    const onboarding = readFileSync(resolve(repoRoot, "src/components/Onboarding.tsx"), "utf8");
    expect(onboarding).toMatch(/testNetworks=\{\s*isImportFlow\s*\?\s*undefined/);
  });

  it("keeps the build defaults for the mainnet set", () => {
    expect(getOnboardingAccountNetworks("mainnet")).toBe(DEFAULT_ACCOUNT_NETWORKS);
    expect(getOnboardingAccountNetworks("test")).toBe(TEST_ACCOUNT_NETWORKS);
  });

  it("persists the chosen RGB-L1 network instead of leaving it to the mainnet fallback", () => {
    const onboarding = readFileSync(resolve(repoRoot, "src/components/Onboarding.tsx"), "utf8");
    const persist = onboarding.slice(
      onboarding.indexOf("const persistDefaultNetworks"),
      onboarding.indexOf("const prepareFreshWallet"),
    );
    expect(persist).toContain("getOnboardingAccountNetworks(importNetworkSet)");
    expect(persist).toMatch(/rgbL1: \{[\s\S]*?network: networks\.RGB_L1\.network/);
  });
});
