import { describe, expect, it } from "vitest";
import { compareChromeVersions, storeVersion } from "../../scripts/store-version.mjs";

describe("store version", () => {
  it("maps a prerelease to its number and a final release above every prerelease", () => {
    expect(storeVersion("0.5.0-beta.8")).toBe("0.5.0.8");
    expect(storeVersion("0.5.0")).toBe("0.5.0.1000");
    expect(storeVersion("0.6.0-rc.2")).toBe("0.6.0.2");
    expect(storeVersion("1.0.0")).toBe("1.0.0.1001");
    expect(compareChromeVersions(storeVersion("1.0.0"), "1.0.0.1000")).toBe(1);
  });

  it("orders the 1.0.3 resubmission above the withdrawn builds and below the next patch", () => {
    const rebuild = storeVersion("1.0.3");
    expect(rebuild).toBe("1.0.3.1002");
    expect(compareChromeVersions(rebuild, "1.0.3.1001")).toBe(1);
    expect(compareChromeVersions(storeVersion("1.0.4-beta.1"), rebuild)).toBe(1);
  });

  it("always goes up across the release train, including the first manual upload", () => {
    const train = ["0.5.0", ...["0.5.0-beta.8", "0.5.0-beta.9", "0.5.0", "0.5.1-beta.1", "0.6.0"].map(storeVersion)];
    for (let i = 1; i < train.length; i++) {
      expect(compareChromeVersions(train[i], train[i - 1])).toBe(1);
    }
  });

  it("refuses versions it cannot order", () => {
    expect(() => storeVersion("0.5")).toThrow();
    expect(() => storeVersion("0.5.0-beta")).toThrow();
    expect(() => storeVersion("0.5.0-beta.1000")).toThrow();
  });
});
