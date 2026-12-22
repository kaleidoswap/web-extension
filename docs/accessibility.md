# Accessibility

This document records the accessibility (a11y) baseline for the KaleidoSwap
browser extension, how the audit is run in CI, the issues that were fixed, and
the remainder we have triaged but not yet resolved.

## How the audit runs

Accessibility is checked automatically as part of the Playwright e2e suite via
[`@axe-core/playwright`](https://github.com/dequelabs/axe-core-npm). The spec
lives at [`tests/accessibility.spec.ts`](../tests/accessibility.spec.ts).

```bash
pnpm build                              # axe runs against the built dist/
pnpm exec playwright test tests/accessibility.spec.ts
```

Per-screen results are attached to the HTML report (`pnpm test:report`) and also
written to `test-results/a11y/<screen>.json` for offline inspection.

### What it covers

- **Rules:** WCAG 2.1 Level A and AA (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`).
- **Screens scanned with axe:**
  - Onboarding — welcome, set-password, recovery-phrase (backup)
  - Lock screen
  - Dashboard (post-unlock)
- **Keyboard navigation:** the lock screen is exercised for autofocus, a
  trap-free Tab order that reaches the primary action, a visible focus
  indicator on the focused control, and Enter-to-submit.

### Gating policy

The suite **fails** on any `serious` or `critical` violation, with one
exception: a small, signature-specific allowlist (`ACCEPTED` in the spec) waives
individual nodes that originate in the `kaleido-ui` design system (a shared
dependency we cannot fix from this repo). The allowlist matches on the offending
element's HTML so it cannot silently mask a new issue in our own components.
`moderate` / `minor` findings are reported but do not fail the build.

Animations are frozen before each scan (`freezeAnimations`) so axe measures the
settled visual state. Without this, entrance fade-ins produce false-positive
`color-contrast` results because axe samples an element mid-fade.

## Fixed in this pass

- **Lock screen — "Forgot password? Reset wallet" link contrast.** Was
  `text-muted-foreground/70` (≈3.5:1, below the 4.5:1 AA threshold for small
  text). Changed to `text-muted-foreground` (≈5:1).
  See [`src/components/LockScreen.tsx`](../src/components/LockScreen.tsx).

## Known remainder (upstream `kaleido-ui`)

These `serious`/`critical` findings live in the shared design-system package and
are waived in the spec until fixed upstream. They should be addressed in the
`kaleido-ui` repository.

| Rule | Element | Detail |
| --- | --- | --- |
| `color-contrast` | `BalanceCard` "Total Balance" label | `text-white/40` ≈ 3.67:1 on the card background; needs ≥ 4.5:1. |
| `color-contrast` | `FilterDropdown` trigger labels ("Network", "Asset") | `text-white/45` ≈ 4.07:1; needs ≥ 4.5:1. |
| `button-name` | `FilterDropdown` icon button (`size-7 rounded-full bg-white/[0.08]`) | Icon-only button with no `aria-label`/text — not announced by screen readers. |

When a fix ships in `kaleido-ui` and the dependency is bumped, remove the
corresponding entry from `ACCEPTED` in `tests/accessibility.spec.ts` so the rule
gates again.

### Other observations (non-gating)

- **Heading structure.** `kaleido-ui`'s `PageHeader` renders its `title` as a
  styled `<div>`, not a heading element. Screens therefore lack an `<h1>`/`<h2>`
  landmark. This is a best-practice (not A/AA) finding; consider exposing the
  title as a heading upstream. (Note: this also breaks the older
  `h2:has-text(...)` selectors in some e2e page objects.)

## Maintaining the audit

- Keep `ACCEPTED` tight and signature-specific — never add a blanket rule waiver,
  which would also hide regressions in our own UI.
- When adding a new top-level screen, add an axe scan for it here.
- Prefer fixing a finding over accepting it; the allowlist is for
  not-yet-fixable upstream issues only.
