# Security Policy

KaleidoSwap is a non-custodial Bitcoin wallet browser extension. Security
reports are taken seriously — thank you for helping keep users safe.

## Reporting a Vulnerability

**Do not open a public issue or pull request for security vulnerabilities.**

Report privately via [GitHub Security Advisories](https://github.com/kaleidoswap/web-extension/security/advisories/new)
or by email to **security@kaleidoswap.com**. If possible, encrypt your report
or request a key before sending sensitive details.

Please include:

- A description of the vulnerability and its impact.
- Steps to reproduce, or a proof of concept.
- Affected version(s) / commit, browser, and OS.
- Any suggested remediation.

## What to Expect

- **Acknowledgement** within 3 business days.
- An initial assessment and severity rating within 7 business days.
- Progress updates until the issue is resolved.
- Credit in the release notes once a fix ships, if you would like it.

Please give us a reasonable window to release a fix before any public
disclosure. We will coordinate a disclosure timeline with you.

## Scope

In scope:

- The extension source in this repository (popup, background service
  worker, content/injected scripts, protocol adapters).
- Cryptographic handling of mnemonics, keys, and passwords.
- The dApp provider surface and the confirmation-popup flow.

Out of scope:

- Third-party services and SDKs the extension integrates with — report
  those to their respective maintainers.
- Vulnerabilities requiring an already-compromised operating system or
  browser.
- Social-engineering and phishing attacks against users.

## Safe Harbor

We will not pursue legal action against good-faith security research that
respects user privacy, avoids data destruction and service disruption, and
follows this policy. If in doubt, ask before testing.
