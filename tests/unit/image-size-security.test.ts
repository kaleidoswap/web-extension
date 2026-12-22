import { expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

/**
 * metro dropped its `image-size` dependency in 0.84.6, so the package — and the
 * patch that hardened it — is no longer in the tree. Keep the guard armed: if
 * anything pulls image-size back in, this runs again and fails unless the
 * hardening is back too. `patches/image-size@1.2.1.patch` is in git history.
 */
function imageSizeTypesRoot(): string | null {
  try {
    const store = path.resolve("node_modules/.pnpm");
    const entry = readdirSync(store).find((name) => name.startsWith("metro@"));
    if (!entry) return null;
    const requireMetro = createRequire(path.join(store, entry, "node_modules/metro/package.json"));
    return path.join(path.dirname(requireMetro.resolve("image-size")), "types");
  } catch {
    return null;
  }
}

const root = imageSizeTypesRoot();

it.skipIf(root === null)("rejects zero-length ICNS and matching JXL/HEIF boxes without hanging", () => {
  const script = `
 const assert=require('node:assert/strict');
 const {ICNS}=require(process.argv[1]+'/icns.js');
 const {findBox}=require(process.argv[1]+'/utils.js');
 const icon=Buffer.alloc(16); icon.write('icns'); icon.writeUInt32BE(16,4); icon.write('ic07',8);
 assert.throws(()=>ICNS.calculate(icon),/Invalid ICNS/);
 for(const type of ['jxlp','meta']) {
  const box=Buffer.alloc(12);box.write(type,4);
  assert.throws(()=>findBox(box,type,0),/Invalid image box/);
 }
 const valid=Buffer.alloc(16);valid.write('icns');valid.writeUInt32BE(16,4);valid.write('ic07',8);valid.writeUInt32BE(8,12);
 assert.equal(ICNS.calculate(valid).width,128);
 `;
  // A broken parser cannot hang the entire test worker.
  expect(() =>
    execFileSync(process.execPath, ["-e", script, root!], { timeout: 3000 }),
  ).not.toThrow();
});
