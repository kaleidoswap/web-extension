import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// These four surfaces show the version to the user. They used to hardcode the
// literal ("Version 0.2.0") with this test keeping each copy in step with
// package.json. That worked, but it made the version something you had to
// remember to bump in five places, and a stale literal is exactly what a tester
// would end up reporting back to us.
//
// They now read it from the manifest via getVersionLabel(), so the invariant
// flipped: no version literal may reappear, and each surface must actually call
// the helper.
const versionSurfaces = [
  "src/components/Settings.tsx",
  "src/components/settings/About.tsx",
  "src/components/Welcome.tsx",
  "src/components/LockScreen.tsx",
];

describe("UI version surfaces", () => {
  it.each(versionSurfaces)("%s does not hardcode a version number", (relativePath) => {
    const source = readFileSync(resolve(repoRoot, relativePath), "utf8");
    const literals = source.match(/Version \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g) ?? [];

    expect(literals).toEqual([]);
  });

  it.each(versionSurfaces)("%s renders the version via getVersionLabel()", (relativePath) => {
    const source = readFileSync(resolve(repoRoot, relativePath), "utf8");
    expect(source).toContain("getVersionLabel");
    expect(source).toContain('from "@/lib/diagnostics"');
  });
});
