import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  SWAP_ENVIRONMENT_LABELS,
  accountSwapEnvironment,
  assertSameSwapEnvironment,
  makerSwapEnvironment,
  swapEnvironment,
} from "@/lib/swap/environments";
const node = vi.hoisted(() => vi.fn());
vi.mock("@/protocols/rgb/client-manager", () => ({
  kaleidoClientManager: { getClient: () => ({ rln: { getNetworkInfo: node } }) },
}));
import {
  assertFlashnetEnvironment,
  assertMakerAccountEnvironment,
  storedSwapEnvironment,
  assertRfqEnvironment,
} from "@/background/swap-environments";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

const maker = "https://maker.signet.kaleidoswap.com/v2";
let protocols: Record<string, unknown>;
beforeEach(() => {
  protocols = {
    rgbL1: { network: "mutinynet" },
    spark: { network: "mainnet" },
    arkade: { network: "signet" },
    liquid: { network: "testnet" },
  };
  node.mockResolvedValue({ network: "mutinynet" });
  vi.stubGlobal("chrome", {
    storage: { local: { get: vi.fn(async () => ({ [STORAGE_KEYS.PROTOCOLS]: protocols })) } },
  });
});

describe("swap environment identity", () => {
  it.each(["mainnet", "signet", "mutinynet"])("retains %s", (network) =>
    expect(swapEnvironment(network)).toBe(network),
  );
  it.each([undefined, "regtest", "testnet", "signetcustom", "customsignet"])(
    "does not guess %s",
    (network) => expect(swapEnvironment(network)).toBeNull(),
  );
  it("distinguishes legacy protocol names from Bitcoin Signet", () => {
    expect(accountSwapEnvironment("RGB_L1", "signet")).toBe("signet");
    expect(accountSwapEnvironment("ARKADE", "signet")).toBe("mutinynet");
    expect(accountSwapEnvironment("LIQUID", "testnet")).toBe("mutinynet");
    expect(accountSwapEnvironment("BARK", "signet")).toBe("signet");
  });
  it("labels the two chains separately", () => {
    expect(SWAP_ENVIRONMENT_LABELS.mutinynet).toBe("Mutinynet");
    expect(SWAP_ENVIRONMENT_LABELS.signet).toBe("Signet");
  });
  it.each([
    "maker-next.mutinynet.kaleidoswap.com",
    "maker-beta.mutinynet.kaleidoswap.com",
    "maker.signet.kaleidoswap.com",
    "beta.signet.kaleidoswap.com",
  ])("pins %s to Mutinynet only", async (host) => {
    const url = `https://${host}/v2`;
    expect(makerSwapEnvironment(url)).toBe("mutinynet");
    expect(makerSwapEnvironment(url + "/")).toBe("mutinynet");
    for (const other of [
      `${url}?x`,
      `${url}#x`,
      `${url}/info`,
      `https://user@${host}/v2`,
      `https://${host}.invalid/v2`,
      `http://${host}/v2`,
      `https://${host}:8080/v2`,
    ]) {
      expect(makerSwapEnvironment(other)).toBeNull();
    }
    protocols.rgbL1 = { network: "signet" };
    await expect(assertMakerAccountEnvironment(url, "RGB_L1", "ARKADE")).rejects.toThrow();
  });
  it("only trusts a pinned maker deployment", () => {
    expect(makerSwapEnvironment(maker)).toBe("mutinynet");
    expect(
      makerSwapEnvironment("https://maker.signet.kaleidoswap.com.attacker.test/v2"),
    ).toBeNull();
    expect(makerSwapEnvironment("http://maker.signet.kaleidoswap.com/v2")).toBeNull();
    expect(makerSwapEnvironment("https://custom.test/v2")).toBeNull();
  });
  it("refuses every cross-environment combination and unknown metadata", () => {
    for (const a of ["mainnet", "signet", "mutinynet"] as const) {
      expect(() => assertSameSwapEnvironment(a, a, a)).not.toThrow();
      for (const b of ["mainnet", "signet", "mutinynet"] as const) {
        if (a !== b) expect(() => assertSameSwapEnvironment(a, a, b)).toThrow();
      }
      expect(() => assertSameSwapEnvironment(a, null)).toThrow();
    }
  });
});
describe("background execution guards", () => {
  it("rechecks Spark at execution, rejecting a switch to regtest", async () => {
    await expect(assertFlashnetEnvironment()).resolves.toBeUndefined();
    protocols.spark = { network: "regtest" };
    await expect(assertFlashnetEnvironment()).rejects.toThrow();
  });
  it("blocks Mainnet Spark against the Mutinynet maker", async () => {
    await expect(assertMakerAccountEnvironment(maker, "RGB_L1", "SPARK")).rejects.toThrow();
  });
  it("allows Mutinynet RGB/Arkade and rejects public Signet", async () => {
    await expect(assertMakerAccountEnvironment(maker, "RGB_L1", "ARKADE")).resolves.toBeUndefined();
    protocols.rgbL1 = { network: "signet" };
    await expect(assertMakerAccountEnvironment(maker, "RGB_L1", "ARKADE")).rejects.toThrow();
  });
  it("verifies remote Lightning metadata rather than its saved setting", async () => {
    protocols.rgb = { network: "signet" };
    expect(await storedSwapEnvironment("RGB_LN")).toBe("mutinynet");
    node.mockResolvedValue({ network: "signetcustom" });
    expect(await storedSwapEnvironment("RGB_LN")).toBeNull();
    expect(await storedSwapEnvironment("EXTERNAL_LN")).toBeNull();
  });
  it("rejects unknown custom Arkade servers", async () => {
    protocols.arkade = { network: "signet", arkServerUrl: "https://custom.test" };
    expect(await storedSwapEnvironment("ARKADE")).toBeNull();
  });
  it("requires matching verified node and RFQ maker networks", () => {
    expect(() => assertRfqEnvironment("signet", "mutinynet")).toThrow();
    expect(() => assertRfqEnvironment("signetcustom", "signetcustom")).toThrow();
    expect(() => assertRfqEnvironment("signet", "signet")).not.toThrow();
  });
});
