import { describe, expect, it } from "vitest";
import { resolveRgbL1EvmChains } from "@/background/rgb-l1-evm-chains";

describe("resolveRgbL1EvmChains", () => {
  it("keeps development chains without asking for permission", async () => {
    let asked = 0;
    const chains = await resolveRgbL1EvmChains("regtest", false, async () => {
      asked++;
      return false;
    });
    expect(Object.keys(chains)).toEqual(["31337"]);
    expect(asked).toBe(0);
  });

  it("drops a chain without host permission in production builds", async () => {
    expect(await resolveRgbL1EvmChains("regtest", true, async () => false)).toEqual({});
    expect(Object.keys(await resolveRgbL1EvmChains("regtest", true, async () => true))).toEqual([
      "31337",
    ]);
  });
});
