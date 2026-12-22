import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { StoredHandle } from "@/lib/kaleidoswap-me-types";
import { lightningAddressRowDescription } from "@/lib/lightning-address-display";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = (path: string) => readFileSync(resolve(repoRoot, path), "utf8");

const CTA = "Claim name@kaleidoswap.me";
const handle: StoredHandle = {
  name: "alice",
  lightningAddress: "alice@kaleidoswap.me",
  sparkAddress: "sp1-test",
  claimedAt: 1,
  access: "owner",
};

describe("Settings Lightning Address row", () => {
  it("shows nothing while the stored handle is loading, so the CTA never flashes", () => {
    expect(lightningAddressRowDescription({ handle: null, loaded: false }, CTA)).toBeUndefined();
    expect(lightningAddressRowDescription({ handle, loaded: false }, CTA)).toBeUndefined();
  });

  it("shows the real address once one is claimed or linked", () => {
    expect(lightningAddressRowDescription({ handle, loaded: true }, CTA)).toBe(
      "alice@kaleidoswap.me",
    );
    expect(
      lightningAddressRowDescription(
        { handle: { ...handle, access: "target" }, loaded: true },
        CTA,
      ),
    ).toBe("alice@kaleidoswap.me");
  });

  it("falls back to the claim CTA only when no address is set", () => {
    expect(lightningAddressRowDescription({ handle: null, loaded: true }, CTA)).toBe(CTA);
  });

  it("wires the row to the live handle hook and truncates long addresses", () => {
    const settings = source("src/components/Settings.tsx");
    const css = source("src/index.css");

    expect(settings).not.toContain('description="name@kaleidoswap.me"');
    expect(settings).toContain("useLightningAddressHandle()");
    expect(settings).toContain("lightningAddressRowDescription(");
    expect(settings).toContain("settings-tile-list--truncate");
    expect(css).toMatch(/\.settings-tile-list--truncate[^{]*\{\s*@apply truncate;/);
  });
});
