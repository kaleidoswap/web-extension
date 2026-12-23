import { describe, expect, it, vi } from "vitest";

import { makerAssetArtwork, swapAssetLogo } from "@/components/swap/swap-asset-logo";
import {
  RGB_GENERIC_LOGO,
  rgbAssetLogoOverride,
  trustedAssetLogo,
  USDT_RGB_CONTRACT_IDS,
} from "@/lib/assets/known-assets";
import { liquidPolicyAssetId } from "@/lib/wallet/liquid-assets";

describe("RGB brand icons", () => {
  it("keeps the USDT icon for a recognized USDT contract on its own network", () => {
    expect(rgbAssetLogoOverride("RGB_L1", "mainnet", USDT_RGB_CONTRACT_IDS.mainnet)).toBe(
      "/icons/crypto/usdt.png",
    );
    expect(rgbAssetLogoOverride("RGB_L1", "signet", USDT_RGB_CONTRACT_IDS.signet)).toBe(
      "/icons/crypto/usdt.png",
    );
  });

  it("gives the generic icon to an unknown or wrong-network contract", () => {
    expect(rgbAssetLogoOverride("RGB_L1", "signet", "rgb:unknown")).toBe(RGB_GENERIC_LOGO);
    expect(rgbAssetLogoOverride("RGB_L1", "signet", USDT_RGB_CONTRACT_IDS.mainnet)).toBe(
      RGB_GENERIC_LOGO,
    );
  });

  it("recognizes a build-pinned maker rotation on Mutinynet only", async () => {
    const rotated = "rgb:BN808B7c-1234567-7654321-ab_c~de-de~_cba-qwertyu";
    vi.stubEnv("VITE_SIGNET_MAKER_RGB_USDT_CONTRACT_ID", rotated);
    vi.resetModules();
    try {
      const registry = await import("@/lib/assets/known-assets");
      expect(registry.MAKER_RGB_USDT_CONTRACT_ID).toBe(rotated);
      expect(registry.isKnownUsdtAsset("RGB", "signet", rotated)).toBe(true);
      expect(registry.isKnownUsdtAsset("RGB_L1", "mutinynet", rotated)).toBe(true);
      expect(registry.isKnownUsdtAsset("RGB_L1", "signet", rotated)).toBe(false);
      expect(registry.isKnownUsdtAsset("RGB_L1", "mainnet", rotated)).toBe(false);
      // an unrelated contract stays unknown
      expect(
        registry.isKnownUsdtAsset(
          "RGB",
          "signet",
          "rgb:ZZ000000-1111111-2222222-3333333-4444444-5555555",
        ),
      ).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

it("shows L-BTC as bitcoin on every Liquid network", () => {
  for (const network of ["mainnet", "testnet", "regtest"]) {
    expect(trustedAssetLogo("LIQUID", network, liquidPolicyAssetId(network))).toBe(
      "/icons/crypto/btc.png",
    );
  }
  const artwork = makerAssetArtwork("L-BTC", "signet");
  expect(swapAssetLogo("BTC", "Liquid", artwork.assetNetwork, artwork.assetId)).toBe(
    "/icons/crypto/btc.png",
  );
});

it("shows L-USDT as USDT in swaps on every environment", () => {
  for (const environment of ["mainnet", "signet", "mutinynet", undefined]) {
    const artwork = makerAssetArtwork("L-USDT", environment, "retired-asset-id");
    expect(swapAssetLogo("USDT", "Liquid", artwork.assetNetwork, artwork.assetId)).toBe(
      "/icons/crypto/usdt.png",
    );
  }
});

it("uses bundled network artwork until the token identity is registered", () => {
  expect(trustedAssetLogo("SPARK", "mainnet", "unregistered-token")).toBe(
    "/icons/crypto/spark.png",
  );
  expect(trustedAssetLogo("LIQUID", "mainnet", "unregistered-token")).toBe(
    "/icons/liquid/logo-liquid.svg",
  );
  expect(trustedAssetLogo(undefined, undefined, "BTC")).toBe("/icons/crypto/btc.png");
});
