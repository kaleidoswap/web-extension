import { describe, expect, it, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { devMakerPermission } from "../../scripts/dev-maker-permission.mjs";
import { runProdManifestCheck } from "../../scripts/check-prod-manifest.mjs";

// The script reads `dist/manifest.json`. We stand up a temp dir with a `dist/`
// subfolder and call the exported checker directly so assertions don't depend
// on nested child-process stdout/stderr capture.
function runGuard(fixture: object | null): {
  status: number;
  message: string;
  hostPermCount: number;
  offenderHosts: string[];
  offenderKinds: string[];
} {
  const dir = mkdtempSync(resolve(tmpdir(), "kswap-manifest-test-"));
  cleanupDirs.push(dir);
  const manifestPath = resolve(dir, "dist", "manifest.json");
  if (fixture !== null) {
    mkdirSync(resolve(dir, "dist"), { recursive: true });
    writeFileSync(
      manifestPath,
      typeof fixture === "string" ? fixture : JSON.stringify(fixture, null, 2),
    );
  }

  const result = runProdManifestCheck(manifestPath);
  return {
    status: result.ok ? 0 : 1,
    message: result.error,
    hostPermCount: result.hostPerms.length,
    offenderHosts: result.offenders.map((o) => o.host),
    offenderKinds: result.offenders.map((o) => o.kind),
  };
}

const cleanupDirs: string[] = [];
afterEach(() => {
  while (cleanupDirs.length) {
    const dir = cleanupDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
});

// The default channel is `beta`, which REQUIRES `manifest.key` — it pins the
// extension ID, and a beta build without it orphans every tester's wallet. So a
// "clean" manifest in the default channel carries one.
const BETA_KEY = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtest";

const CLEAN_PROD_MANIFEST = {
  key: BETA_KEY,
  host_permissions: [
    "https://kaleidoswap.me/*",
    "https://arkade.computer/*",
    "https://delegate.arkade.money/*",
    "https://mempool.space/*",
  ],
  content_security_policy: {
    extension_pages:
      "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https: wss://*; object-src 'none';",
  },
};

describe("development maker permission", () => {
  const origin = "https://maker.example.test";

  it("adds a single local development origin only when requested", () => {
    expect(devMakerPermission(undefined, "development", "beta")).toBeUndefined();
    expect(devMakerPermission(origin + "/", "development", "beta")).toBe(origin + "/*");
    expect(devMakerPermission(origin, "production", "beta")).toBeUndefined();
    expect(devMakerPermission(origin, "development", "store")).toBeUndefined();
    expect(devMakerPermission(origin, "production", "store")).toBeUndefined();
  });

  it.each(["http://maker.example.test", "https://*.example.test", origin + "/api", "bad"])(
    "rejects an invalid origin %s",
    (value) => {
      expect(() => devMakerPermission(value, "development", "beta")).toThrow("DEV_MAKER_ORIGIN");
    },
  );
});

describe("scripts/check-prod-manifest.mjs", () => {
  it("passes for a clean prod manifest", () => {
    const result = runGuard(CLEAN_PROD_MANIFEST);
    expect(result.status).toBe(0);
    expect(result.hostPermCount).toBe(4);
    expect(result.offenderHosts).toEqual([]);
  });

  it("fails when dist/manifest.json is missing", () => {
    const result = runGuard(null);
    expect(result.status).toBe(1);
    expect(result.message).toMatch(/dist\/manifest\.json missing/);
  });

  it("fails when dist/manifest.json isn't valid JSON", () => {
    const result = runGuard("{not valid json" as unknown as object);
    expect(result.status).toBe(1);
    expect(result.message).toMatch(/not valid JSON/);
  });

  it.each([
    ["http://localhost:3001/*", "dev-only"],
    ["http://127.0.0.1:8000/*", "dev-only"],
    ["https://api.signet.kaleidoswap.com/*", "dev-only"],
    ["https://api.staging.example.test/*", "dev-only"],
    ["https://staging.example.test/*", "dev-only"],
    ["https://mutinynet.arkade.sh/*", "dev-only"],
    ["https://signet.arkade.sh/*", "dev-only"],
  ])("rejects %s as %s", (host, kind) => {
    const result = runGuard({
      ...CLEAN_PROD_MANIFEST,
      host_permissions: [...CLEAN_PROD_MANIFEST.host_permissions, host],
    });
    expect(result.status).toBe(1);
    expect(result.offenderHosts).toContain(host);
    expect(result.offenderKinds).toContain(kind);
  });

  it.each([
    ["https://spark-operator.breez.technology/*", "dead-code"],
    ["https://some.breez.technology/*", "dead-code"],
    ["https://node-api.thunderstack.org/*", "dead-code"],
  ])("rejects %s as %s (post-native-Spark-SDK migration)", (host, kind) => {
    const result = runGuard({
      ...CLEAN_PROD_MANIFEST,
      host_permissions: [...CLEAN_PROD_MANIFEST.host_permissions, host],
    });
    expect(result.status).toBe(1);
    expect(result.offenderHosts).toContain(host);
    expect(result.offenderKinds).toContain(kind);
  });

  it("allows localhost in the CSP connect-src", () => {
    const result = runGuard({
      ...CLEAN_PROD_MANIFEST,
      content_security_policy: {
        extension_pages: `default-src 'none'; connect-src 'self' http://localhost:* https:; object-src 'none';`,
      },
    });
    expect(result.status).toBe(0);
    expect(result.offenderHosts).toEqual([]);
  });

  it("reports multiple offenders in a single run", () => {
    const result = runGuard({
      ...CLEAN_PROD_MANIFEST,
      host_permissions: [
        ...CLEAN_PROD_MANIFEST.host_permissions,
        "https://api.signet.kaleidoswap.com/*",
        "https://node-api.thunderstack.org/*",
        "http://localhost:8080/*",
      ],
    });
    expect(result.status).toBe(1);
    expect(result.offenderHosts).toEqual(
      expect.arrayContaining([
        "https://api.signet.kaleidoswap.com/*",
        "https://node-api.thunderstack.org/*",
        "http://localhost:8080/*",
      ]),
    );
  });

  it("treats a manifest without host_permissions as clean (no permissions to leak)", () => {
    const result = runGuard({ key: BETA_KEY });
    expect(result.status).toBe(0);
    expect(result.hostPermCount).toBe(0);
  });

  it("treats a non-array host_permissions as clean (defensive)", () => {
    const result = runGuard({ key: BETA_KEY, host_permissions: "wrong-shape" });
    expect(result.status).toBe(0);
  });

  it("accepts a normal CSP with no localhost references", () => {
    const result = runGuard({
      ...CLEAN_PROD_MANIFEST,
      content_security_policy: {
        extension_pages: `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https: wss://*; object-src 'none';`,
      },
    });
    expect(result.status).toBe(0);
  });
});

describe("manifest.key is channel-dependent", () => {
  // A beta zip is sideloaded, so its extension ID comes from `key`; drop the key
  // and Chrome derives the ID from the install path instead. chrome.storage.local
  // is scoped per ID, so a keyless beta build opens as a brand-new, empty wallet
  // for every existing tester. v0.2.0 was built this way before this guard
  // existed: beta.5 resolved to mmldlmkphefjjbpbajnhnkbiahiabiog and a keyless
  // build of the same source resolved to a different ID entirely.
  const withoutKey = { ...CLEAN_PROD_MANIFEST };
  delete (withoutKey as { key?: string }).key;

  afterEach(() => {
    delete process.env.TARGET_CHANNEL;
  });

  it("beta channel (the default) rejects a manifest with no key", () => {
    const result = runGuard(withoutKey);
    expect(result.status).toBe(1);
    expect(result.offenderHosts).toContain("manifest.key");
    expect(result.offenderKinds).toContain("beta-metadata");
  });

  it("beta channel accepts a manifest carrying a key", () => {
    const result = runGuard(CLEAN_PROD_MANIFEST);
    expect(result.status).toBe(0);
    expect(result.offenderHosts).toEqual([]);
  });

  it("store channel rejects a manifest that still carries a key", () => {
    // CWS/AMO assign and re-sign the published ID, and Chrome's linter warns.
    process.env.TARGET_CHANNEL = "store";
    const result = runGuard(CLEAN_PROD_MANIFEST);
    expect(result.status).toBe(1);
    expect(result.offenderHosts).toContain("manifest.key");
    expect(result.offenderKinds).toContain("store-metadata");
  });

  it("store channel accepts a manifest with no key", () => {
    process.env.TARGET_CHANNEL = "store";
    const result = runGuard(withoutKey);
    expect(result.status).toBe(0);
    expect(result.offenderHosts).toEqual([]);
  });

  it("store channel rejects a beta-marked name", () => {
    process.env.TARGET_CHANNEL = "store";
    const result = runGuard({ ...withoutKey, name: "KaleidoSwap (Beta)" });
    expect(result.status).toBe(1);
    expect(result.offenderHosts).toContain("manifest.name");
    expect(result.offenderKinds).toContain("store-metadata");
  });

  it("beta channel accepts a beta-marked name", () => {
    const result = runGuard({ ...CLEAN_PROD_MANIFEST, name: "KaleidoSwap (Beta)" });
    expect(result.status).toBe(0);
  });
});
