# Dependency license audit

Run `pnpm run check:licenses --report` after a frozen-lockfile install to
check the production dependencies. The check compares SPDX metadata with
the allowlist in `scripts/check-licenses.mjs`. An unknown license requires
documented evidence for that exact package version. A different declared
license still goes through the allowlist.

## RGB WASM license

The dependency named `@utexo/rgb-lib-wasm` in `package.json` resolves to
`@kaleidoswap/rgb-lib-wasm@1.0.0-ks.21`. The installed package omits the
license field and license file. The license check uses the
[MIT license at the pinned source revision](https://github.com/kaleidoswap/rgb-lib-wasm/blob/f2971d42110862b3c3b9c0c2b652fb95b5ffa2bf/LICENSE)
for this version. Vite copies the original notice from
`public/licenses/utexo-rgb-lib-wasm.txt` into the distribution.

Run `pnpm run check:rgb-wasm-artifact` to compare the lockfile integrity
and installed WASM digest with the values in `scripts/check-rgb-wasm-artifact.mjs`.
The package license check does not cover every notice embedded in compiled
third-party binaries.

## Adding or updating dependencies

1. Install with the committed lockfile and run the license check.
2. For missing metadata, verify the exact published version against an immutable
   source revision. Retain the original license notice in the distributed files.
3. Do not infer a package's license from a newer default branch or from its
   dependencies. A version without adequate evidence stays blocked.
4. For a new SPDX expression or exception, document the evidence and rationale
   alongside the audit change for review.
