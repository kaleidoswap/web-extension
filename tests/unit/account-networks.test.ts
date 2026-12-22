import { sha256 } from "@noble/hashes/sha2.js";
import { base58check } from "@scure/base";
import { describe, expect, it } from "vitest";

import {
  detectLiquidAddressNetwork,
  extractAccountNetworkMap,
  getAccountNetworkLabel,
  sanitizeAccountNetwork,
  validateDestinationNetworkCompatibility,
} from "@/lib/wallet/networks";

// A real Liquid mainnet confidential base58 address (blinded prefix 12).
const LIQUID_MAINNET_BASE58 =
  "VJLJhGf8kRQE7Did6zYA2JuBjkDG1d5v1D5cJwVMcujGE1YGJckXijtmTiLrLNEYUyGj24SZupiAXRVP";

/** A checksummed confidential base58 address with the given blinded prefix. */
function confidentialBase58(prefix: number): string {
  const payload = new Uint8Array(55);
  payload[0] = prefix;
  payload[1] = 1;
  payload.fill(2, 2, 35); // "pubkey"
  payload.fill(3, 35); // "hash"
  return base58check(sha256).encode(payload);
}

describe("account network helpers", () => {
  it("maps legacy non-mainnet Arkade config to signet", () => {
    expect(sanitizeAccountNetwork("ARKADE", "testnet")).toBe("signet");
    expect(sanitizeAccountNetwork("ARKADE", "regtest")).toBe("signet");
  });

  it("sanitizes stored protocol configs into per-account defaults", () => {
    expect(
      extractAccountNetworkMap({
        spark: { network: "mainnet" },
        arkade: { network: "testnet", networkChangedAt: 123 },
      }),
    ).toEqual({
      RGB: { network: "regtest", networkChangedAt: null },
      RGB_L1: { network: "mainnet", networkChangedAt: null },
      SPARK: { network: "mainnet", networkChangedAt: null },
      ARKADE: { network: "signet", networkChangedAt: 123 },
      BARK: { network: "signet", networkChangedAt: null },
      LIQUID: { network: "mainnet", networkChangedAt: null },
    });
  });

  it("calls bark's signet Signet — every other account's signet is Mutinynet", () => {
    // Second's servers run on plain Bitcoin signet; labelling it Mutinynet
    // would send someone to the wrong faucet.
    expect(getAccountNetworkLabel("signet")).toBe("Mutinynet");
    expect(getAccountNetworkLabel("signet", "ARKADE")).toBe("Mutinynet");
    expect(getAccountNetworkLabel("signet", "BARK")).toBe("Signet");
    expect(getAccountNetworkLabel("mainnet", "BARK")).toBe("Mainnet");
  });

  it("tells signet and Mutinynet apart on RGB on-chain", () => {
    expect(getAccountNetworkLabel("signet", "RGB_L1")).toBe("Signet");
    expect(getAccountNetworkLabel("mutinynet", "RGB_L1")).toBe("Mutinynet");
    expect(sanitizeAccountNetwork("RGB_L1", "signet")).toBe("signet");
    expect(sanitizeAccountNetwork("RGB_L1", "mutinynet")).toBe("mutinynet");
    expect(sanitizeAccountNetwork("RGB_L1", "signetcustom")).toBe("mutinynet");
    // A new wallet starts RGB on mainnet.
    expect(sanitizeAccountNetwork("RGB_L1", undefined)).toBe("mainnet");
    // Arkade still calls Mutinynet signet.
    expect(sanitizeAccountNetwork("ARKADE", "mutinynet")).toBe("signet");
  });

  it("rejects a mainnet address when the selected account is on regtest", () => {
    expect(
      validateDestinationNetworkCompatibility({
        destination: "bc1qexampledestination",
        addressType: "bitcoin",
        accountNetwork: "regtest",
      }),
    ).toContain("mainnet");
  });

  it("accepts tb1 invoices for signet-style test chains", () => {
    expect(
      validateDestinationNetworkCompatibility({
        destination: "lntb1p0example",
        addressType: "lightning",
        accountNetwork: "signet",
      }),
    ).toBeNull();
  });

  it("accepts tb1 on-chain addresses for a Mutinynet RGB-L1 account", () => {
    expect(
      validateDestinationNetworkCompatibility({
        destination: "tb1pp9wczc35n2ul8l8wqvzmkwa97htr6yu99l2we5sm64egwxnc225seunkr9",
        addressType: "bitcoin",
        accountNetwork: "mutinynet",
      }),
    ).toBeNull();
  });

  it("detects scheme-prefixed test-chain Lightning invoices before compatibility checks", () => {
    expect(
      validateDestinationNetworkCompatibility({
        destination: "lightning:lntb1p0example",
        addressType: "lightning",
        accountNetwork: "signet",
      }),
    ).toBeNull();

    expect(
      validateDestinationNetworkCompatibility({
        destination: "web+lightning:lnsb1p0example",
        addressType: "lightning",
        accountNetwork: "mainnet",
      }),
    ).toContain("Mainnet");
  });

  it("accepts a testnet Liquid (tlq1) address on a testnet Liquid account", () => {
    expect(
      validateDestinationNetworkCompatibility({
        destination: "tlq1qq2tmze58e74rl0tw9cx23j47zxk0ddas95gdy",
        addressType: "liquid",
        accountNetwork: "testnet",
      }),
    ).toBeNull();
  });

  it("rejects a mainnet Liquid (lq1) address on a testnet account", () => {
    expect(
      validateDestinationNetworkCompatibility({
        destination: "lq1qqexampleliquidmainnet",
        addressType: "liquid",
        accountNetwork: "testnet",
      }),
    ).toContain("mainnet");
  });

  it("rejects a testnet Liquid (tlq1) address while the account is on mainnet", () => {
    expect(
      validateDestinationNetworkCompatibility({
        destination: "tlq1qqexampleliquidtestnet",
        addressType: "liquid",
        accountNetwork: "mainnet",
      }),
    ).toContain("Mainnet");
  });

  it("accepts a mainnet Liquid (lq1) address on a mainnet Liquid account", () => {
    expect(
      validateDestinationNetworkCompatibility({
        destination: "lq1qqexampleliquidmainnet",
        addressType: "liquid",
        accountNetwork: "mainnet",
      }),
    ).toBeNull();
  });

  it("judges a URI-wrapped Liquid address by the address, not the scheme", () => {
    // `liquidtestnet:` around a regtest address does not make it testnet.
    expect(detectLiquidAddressNetwork("liquidtestnet:ert1qqexampleliquidregtest")).toBe("regtest");
    expect(detectLiquidAddressNetwork("liquidnetwork:tlq1qqexampleliquidtestnet?amount=1")).toBe(
      "testchain",
    );
    expect(
      validateDestinationNetworkCompatibility({
        destination: "liquidnetwork:tlq1qqexampleliquidtestnet",
        addressType: "liquid",
        accountNetwork: "mainnet",
      }),
    ).toContain("Mainnet");
    expect(
      validateDestinationNetworkCompatibility({
        destination: "liquidtestnet:ert1qqexampleliquidregtest",
        addressType: "liquid",
        accountNetwork: "testnet",
      }),
    ).toContain("regtest");
  });

  it("reads the chain of a confidential base58 Liquid address from its version byte", () => {
    expect(detectLiquidAddressNetwork(LIQUID_MAINNET_BASE58)).toBe("mainnet");
    expect(detectLiquidAddressNetwork(confidentialBase58(23))).toBe("testchain");
    expect(detectLiquidAddressNetwork(confidentialBase58(4))).toBe("regtest");
    expect(
      validateDestinationNetworkCompatibility({
        destination: LIQUID_MAINNET_BASE58,
        addressType: "liquid",
        accountNetwork: "testnet",
      }),
    ).toContain("mainnet");
    expect(
      validateDestinationNetworkCompatibility({
        destination: confidentialBase58(23),
        addressType: "liquid",
        accountNetwork: "testnet",
      }),
    ).toBeNull();
  });

  it("refuses a Liquid address whose chain it cannot read, rather than letting it through", () => {
    expect(detectLiquidAddressNetwork("notaliquidaddress")).toBeNull();
    expect(
      validateDestinationNetworkCompatibility({
        destination: "notaliquidaddress",
        addressType: "liquid",
        accountNetwork: "testnet",
      }),
    ).toContain("Could not determine");
    // Other rails keep their lenient behaviour: unknown forms are left to their parsers.
    expect(
      validateDestinationNetworkCompatibility({
        destination: "notabitcoinaddress",
        addressType: "bitcoin",
        accountNetwork: "testnet",
      }),
    ).toBeNull();
  });
});
