# Contributing to the KaleidoSwap extension

Thanks for your interest in contributing. This guide covers local setup, the
checks a change has to pass, and how to get it merged.

## Prerequisites

- **Node.js 22** (what CI runs; 20 is end-of-life and lacks web globals the
  test suites rely on)
- **pnpm** via Corepack: `corepack enable` picks the version pinned in
  `package.json`
- **Chrome** or Chromium; **Firefox** for cross-browser checks

## Setup

```bash
git clone https://github.com/kaleidoswap/web-extension.git
cd web-extension
pnpm install
cp .env.example .env.local   # optional: build-time keys and test wallets
```

`.env.example` documents every variable. Nothing in it is required for a
plain build. Never commit `.env*` files, mnemonics, or keys.

## Build and load

```bash
pnpm build          # production build → dist/
pnpm build:dev      # development build (source maps, localhost hosts)
pnpm watch:dev      # rebuild on change
```

Load the unpacked extension from `dist/`:

- **Chrome**: `chrome://extensions`, enable Developer mode, "Load unpacked".
- **Firefox**: `about:debugging`, "This Firefox", "Load Temporary Add-on",
  pick `dist/manifest.json`. Build with `TARGET_BROWSER=firefox` to keep the
  Firefox-specific manifest keys.

Use `build:dev` / `watch:dev` for local work: those keep `localhost` host
permissions so the extension can reach a local node. The production `build`
moves them to optional permissions and strips non-mainnet hosts.

## Checks

CI runs the same gates on every pull request. Run them before opening one:

```bash
pnpm type-check            # tsc, 0 errors
pnpm check:test-types      # type ratchet for tests/ (tsconfig excludes them)
pnpm lint                  # eslint, 0 warnings
pnpm format:check          # prettier
pnpm check:i18n            # every locale complete
pnpm test:unit             # vitest
pnpm build && pnpm check:bundle-size && pnpm check:prod-manifest && pnpm check:legal-documents
```

Browser tests (Playwright) are opt-in locally:

```bash
pnpm test                  # builds, then runs the e2e suite
pnpm exec playwright test --grep @smoke   # the fast boot-and-paint subset
```

Integration suites against live networks (`pnpm test:integration`,
`pnpm test:integration-e2e`) need funded test wallets and are env-gated. See
`tests/integration/README.md` and `tests/integration-e2e/README.md`.

A pre-commit hook runs `lint-staged` (eslint + prettier on staged files) and
refuses files that look like wallet-secret material.

## Conventions

- **Branches** come off `dev` and use a type prefix: `feat/…`, `fix/…`,
  `chore/…`, `refactor/…`, `docs/…`.
- **Commits** follow [Conventional Commits](https://www.conventionalcommits.org/):
  `type(scope): summary`, e.g. `fix(deposit): reset address on wallet switch`.
- **User-facing strings** go through i18n: add the key to the English source
  and every locale under `src/i18n/`. The unit suite fails on untranslated
  literals.
- **Colors and spacing** use the design tokens; raw hex values in `src/` fail
  `check:tokens`.
- **Dependencies** must carry an allowed license (`pnpm check:licenses`).

## Pull requests

- Open pull requests against **`main`** on GitHub (or `dev` when working on an
  integration branch).
- One concern per pull request, with a short summary and how you tested it.
- For UI changes, add before/after screenshots and check both Chrome and
  Firefox.
- All CI checks must pass. Maintainers squash-merge.

Releases are cut by maintainers from `v*` tags via GitHub Actions; nothing in a
pull request needs to touch versions or the changelog unless asked.

## Code of Conduct

Please read and follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Do **not** report vulnerabilities through public issues or pull requests.
See [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
