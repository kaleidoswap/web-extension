#!/usr/bin/env node
// Pins rgb-lib-wasm to one reviewed build.
//
// Offline: the lockfile integrity and the installed wasm binary must match
// the pin. With --provenance: the npm attestation must name the same tarball
// digest, the pinned repository, and the pinned source commit.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

const PINS = {
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.21": {
    integrity:
      "sha512-wbK5iFyohg9WAPiNhzTnWGsYPokdkmR2GFeOPAlOF6uWeETV/dcGbFIlOultioOJ/ZrYHrDC4jh0w1CuHlQFWg==",
    wasmSha256: "47934f225c6dc7e701057a1e2a695761506b0aebaa6fb64cfcf92fcf64a0e815",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "f2971d42110862b3c3b9c0c2b652fb95b5ffa2bf",
  },
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.19": {
    integrity:
      "sha512-obAsGgkTqooUPmnLrMqk60RxVjNMo256OPjTammMzV51OV8H3wXtAJGZjnWIxOdxoaMSRO9joU6E1CLSNsxGcQ==",
    wasmSha256: "60d88a6dad7546778900dfefb426637adf571d9df10e33260a4439fc407690e4",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "ada2cbd72f52d6af59ea801d00aa32b2ed525862",
  },
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.18": {
    integrity:
      "sha512-XSIt1nuiETvoHGLOe4DGkqY2KUlMk4b5piJJGxo+IbfYug7VM+23D+QtmBcQ6KsAj8alcJ1hUlIUcLEaPoZhdw==",
    wasmSha256: "4ae115d88699d95fa662efd60a578f2fd1c68ed007871ba02c71de5fd884e20c",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "64969a094b9d8fb92364b7a0d24604e9b7b8196e",
  },
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.17": {
    integrity:
      "sha512-8LTw3LYw9R0MUB+TaXMDuuHu4ukUtSRf4fnBCrMe4pASrgrLZWhbJ+tY9GHsBplPZBOd64wUZZOIf8MpVhohtg==",
    wasmSha256: "7e02298c765b25c78ab061cdee45b3b2bbb291dd970c7c9f087c4912c117d3d3",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "5f7010ff26c859923fa3210f985069268c763b7f",
  },
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.16": {
    integrity:
      "sha512-LLiadlR7MMsoBCbw5sOiqUz4fNiJafW7G1S/bRrsz2OZnp6BZ+eekmEkz0HcaMAZBU7lEN6uvp7mhBZvsdLLHg==",
    wasmSha256: "eb6408bb1dc7c894e637bee55df9752fd316e7fa54cfe61ffbe96c4890f5e583",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "edcddd1cb9f788ce28fd6cc077f9f4ee863caecd",
  },
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.15": {
    integrity:
      "sha512-u5FA9OUyS7o8iiZ1syesBXwdiqTz6hWqtXhgiOHlpvKF0+Xc2xIO77OcaC4HsAXoTNWBcRwSvp0wQPWWxapYaA==",
    wasmSha256: "59e932ae3db6d62c04ff207d945ff7aaca42c386d6e19f74fa023e0b2193f0bf",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "b93551261b6e9ae81f3d5e07eb78b94c3f244955",
  },
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.14": {
    integrity:
      "sha512-Whzvo2BNRSmaPvgtpOTjwxcarnorZniGpqljPqvGLDdA/QSU/VOBBvvEkuFJkTmqLhS7kZWEYfJHeN5kWM2FuQ==",
    wasmSha256: "1fb03f3d379116db94f20f9a761b6afd1ab3a3aa7314e5ad29406d9aaa0b2878",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "d181bc0238d4f98a8cf3513b5da4346f403d9bc7",
  },
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.12": {
    integrity:
      "sha512-loSgc7HyiDNTfhD3cvMwA8R5j/5rWOdyJY314wG0iJF4D+xq5rqsx4gwBlTc6ChrUFWYdh4wtiNRkrPk54EyfQ==",
    wasmSha256: "fa68c59a637218067a09cca8b4b68c2704e78b3c04a5e3902c28193a676c336a",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "060206b4d4037707875c7a90ba1f4012cdad766e",
  },
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.11": {
    integrity:
      "sha512-PVfWCSQF3gQbKxe4KZBTEGQiYJER0RX8mBW2IIXfr0EE3TpOT8eAhbFN7xwgmbpjMjakhkk2/QikPQG5tavW1w==",
    wasmSha256: "23173536dcd5bb141f28b396501eb1c63cef4efe1c6c4f0a37ae7628a6f4025f",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "eb0d9490021881c8a1ad7af4f3d248a44d3215d2",
  },
  "@kaleidoswap/rgb-lib-wasm@1.0.0-ks.9": {
    integrity:
      "sha512-75y2URbbz/V/WVho84pGKk1aWJDH52C6PGdeWBv3HvjMPOukwqoyiAuJ+viNLcRmER5x9kA4GxORL2REo7MOaA==",
    wasmSha256: "1852bfbfb8114d909d2b3bfaf73fb6f22c2379b630c3d0d75eb3e5e53dcc1b85",
    repository: "https://github.com/kaleidoswap/rgb-lib-wasm",
    commit: "b6b732907c018219b345a3d2e932456cbe414b26",
  },

};

const SLSA_V1 = "https://slsa.dev/provenance/v1";
const failures = [];
const fail = (msg) => failures.push(msg);

const lock = readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8");
// The fork installs under the @utexo/rgb-lib-wasm alias and locks under its own name.
const locked = [
  ...lock.matchAll(
    /^ {2}'(@(?:utexo|kaleidorg|kaleidoswap)\/rgb-lib-wasm@[^']+)':\n {4}resolution: \{integrity: ([^}]+)\}/gm,
  ),
]
  .map(([, id, integrity]) => ({ id, integrity }));

if (locked.length !== 1) {
  fail(`expected exactly one locked rgb-lib-wasm, found ${locked.length}`);
}

for (const { id, integrity } of locked) {
  const pin = PINS[id];
  if (!pin) {
    fail(`${id} is not pinned; review the release and add it to PINS`);
    continue;
  }
  if (integrity !== pin.integrity) fail(`${id}: lockfile integrity differs from the pin`);

  const require = createRequire(import.meta.url);
  const pkgJson = JSON.parse(
    readFileSync(require.resolve("@utexo/rgb-lib-wasm/package.json"), "utf8"),
  );
  if (`${pkgJson.name}@${pkgJson.version}` !== id) {
    fail(`installed ${pkgJson.name}@${pkgJson.version} is not the locked ${id}`);
  }
  const wasm = readFileSync(require.resolve("@utexo/rgb-lib-wasm/rgb_lib_wasm_bindings_bg.wasm"));
  if (createHash("sha256").update(wasm).digest("hex") !== pin.wasmSha256) {
    fail(`${id}: installed wasm binary differs from the pin`);
  }

  // --dist: the binary the build copied into dist/ is the one that ships.
  if (process.argv.includes("--dist")) {
    const shipped = new URL("../dist/rgb_lib_wasm_bindings_bg.wasm", import.meta.url);
    if (!existsSync(shipped)) fail("dist/rgb_lib_wasm_bindings_bg.wasm is missing; build first");
    else if (createHash("sha256").update(readFileSync(shipped)).digest("hex") !== pin.wasmSha256) {
      fail(`${id}: dist/ wasm binary differs from the pin`);
    }
  }

  if (process.argv.includes("--provenance")) await checkProvenance(id, pin);
}

async function checkProvenance(id, pin) {
  const [name, version] = [id.slice(0, id.lastIndexOf("@")), id.slice(id.lastIndexOf("@") + 1)];
  const url = `https://registry.npmjs.org/-/npm/v1/attestations/${name.replace("/", "%2f")}@${version}`;
  const res = await fetch(url);
  if (!res.ok) return fail(`${id}: attestations unavailable (${res.status})`);
  const { attestations = [] } = await res.json();
  const slsa = attestations.find((a) => a.predicateType === SLSA_V1);
  if (!slsa) return fail(`${id}: no SLSA provenance attestation`);

  const statement = JSON.parse(
    Buffer.from(slsa.bundle.dsseEnvelope.payload, "base64").toString("utf8"),
  );
  const expectedDigest = Buffer.from(pin.integrity.replace(/^sha512-/, ""), "base64").toString("hex");
  if (!statement.subject?.some((s) => s.digest?.sha512 === expectedDigest)) {
    fail(`${id}: provenance subject does not match the pinned tarball`);
  }
  const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow;
  if (workflow?.repository !== pin.repository) {
    fail(`${id}: built from ${workflow?.repository ?? "unknown"}, expected ${pin.repository}`);
  }
  const commits = (statement.predicate?.buildDefinition?.resolvedDependencies ?? [])
    .map((d) => d.digest?.gitCommit)
    .filter(Boolean);
  if (!commits.includes(pin.commit)) {
    fail(`${id}: built from commit ${commits.join(",") || "unknown"}, expected ${pin.commit}`);
  }
}

if (failures.length) {
  for (const f of failures) console.error(`✘ ${f}`);
  process.exit(1);
}
console.log(`✓ rgb-lib-wasm artifact matches the pin (${locked.map((l) => l.id).join(", ")})`);
