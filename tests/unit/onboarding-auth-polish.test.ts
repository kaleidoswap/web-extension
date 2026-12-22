import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function source(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), "utf8");
}

function sourceSection(contents: string, start: string, end: string): string {
  return contents.slice(contents.indexOf(start), contents.indexOf(end));
}

describe("onboarding and authentication polish contracts", () => {
  it("uses the reviewed passkey explanation and recovery warning", () => {
    const passkey = source("src/components/onboarding/OnboardingPasskey.tsx");

    expect(passkey).toContain(
      "Unlock with Touch ID, Windows Hello, or a security key to keep an encrypted copy of your recovery phrase on this browser. Your password stays available as a fallback.",
    );
    expect(passkey).toContain(
      "Keep your wallet password and recovery phrase. They are still needed for recovery.",
    );
    expect(passkey).not.toContain(
      "The passkey protects a separate encrypted copy of your recovery phrase",
    );
  });

  it("requires revealing the recovery phrase before confirmation and uses the reviewed copy label", () => {
    const onboarding = source("src/components/Onboarding.tsx");

    expect(onboarding).toMatch(/type="checkbox"[\s\S]*?disabled=\{!phraseRevealed\}/);
    expect(onboarding).toContain("Copy to clipboard");
    expect(onboarding).not.toContain("Copy recovery phrase");
  });

  it("bounds copied recovery phrases to the active onboarding lifecycle", () => {
    const onboarding = source("src/components/Onboarding.tsx");
    const cleanup = sourceSection(
      onboarding,
      "const clearOwnedClipboard",
      "const copyRecoveryPhrase",
    );
    const copy = sourceSection(onboarding, "const copyRecoveryPhrase", "useEffect(() => {");
    const lifecycle = sourceSection(onboarding, "useEffect(() => {", "const completeAndUnlock");

    expect(cleanup).toContain("clipboardGeneration.current += 1");
    expect(cleanup).toContain("clearCopiedRecoveryPhrase(navigator.clipboard, phrase)");
    expect(copy).toContain("await clipboard.writeText(masterMnemonic)");
    expect(copy).toContain("generation !== clipboardGeneration.current");
    expect(copy).toContain("setTimeout(clearOwnedClipboard, 30_000)");
    expect(copy).toContain('title: "Failed to copy"');
    expect(onboarding).toContain("onClick={() => void copyRecoveryPhrase()}");
    expect(lifecycle).toContain("state.onboardingStep !== previous.onboardingStep");
    expect(lifecycle).toContain("state.currentView !== previous.currentView");
    expect(lifecycle).toContain("state.isLocked !== previous.isLocked");
    expect(lifecycle).toContain("state.masterMnemonic !== previous.masterMnemonic");
    expect(lifecycle).toContain("clearOwnedClipboard();");
  });

  it("shows password requirements without an input-like card and reuses the shared policy", () => {
    const onboardingPassword = source("src/components/onboarding/OnboardingPassword.tsx");
    const changePassword = source("src/components/settings/ChangePassword.tsx");

    expect(onboardingPassword).not.toContain("p-4 bg-card rounded-lg");
    expect(changePassword).toContain('import { validatePassword } from "@/lib/wallet/password"');
    expect(changePassword).toContain("const validation = validatePassword(newPassword)");
  });

  it("uses the reviewed import-seed guidance and typed input state", () => {
    const onboarding = source("src/components/Onboarding.tsx");

    expect(onboarding).toContain('<p className="text-sm text-info">');
    expect(onboarding).toMatch(
      /className=\{\s*importMnemonicInput\.trim\(\)\s*\?\s*"border-primary ring-1 ring-primary\/40"\s*:\s*undefined\s*\}/,
    );
  });

  it("replaces the RGB setup choice with an account picker that keeps RGB on-chain", () => {
    const onboarding = source("src/components/Onboarding.tsx");
    const accounts = source("src/components/onboarding/OnboardingAccounts.tsx");

    expect(onboarding).not.toContain("rgb-option-rln");
    expect(onboarding).toContain("await setExperimentalRgbEnabled(false);");
    expect(accounts).toContain('data-testid="onboarding-account-bitcoin"');
    expect(accounts).toContain('t("onboardingAccounts.alwaysOn")');
  });

  it("uses the reviewed reset CTA and Kaleido modal hierarchy", () => {
    const lockScreen = source("src/components/LockScreen.tsx");

    expect(lockScreen).toContain("Forgot password? Reset wallet");
    expect(lockScreen).toContain('DialogContent className="w-[calc(100%-2rem)] max-w-sm"');
    expect(lockScreen).toContain('<InfoPanel tone="warning" icon="warning">');
    expect(lockScreen).toContain('variant="h1"');
    expect(lockScreen).toContain('className="flex w-full justify-center"');
  });

  it("maps weak, medium, and strong passwords to three non-purple meter segments", () => {
    const onboardingPassword = source("src/components/onboarding/OnboardingPassword.tsx");
    const meterStyles = sourceSection(
      onboardingPassword,
      "const PASSWORD_STRENGTH_STYLES",
      "interface OnboardingPasswordProps",
    );

    expect(meterStyles).toContain('weak: { activeSegments: 1, segmentClassName: "bg-danger/30"');
    expect(meterStyles).toContain('medium: { activeSegments: 2, segmentClassName: "bg-warning/30"');
    expect(meterStyles).toContain('strong: { activeSegments: 3, segmentClassName: "bg-success/30"');
    expect(meterStyles).not.toContain("primary");
    expect(onboardingPassword).toContain('data-testid="password-strength-meter"');
    expect(onboardingPassword).toContain("Array.from({ length: 3 }");
  });

  it("skips the Nostr identity step: the seed-derived identity is the default", () => {
    const onboarding = source("src/components/Onboarding.tsx");
    expect(onboarding).not.toContain('title="Nostr Identity"');
    expect(onboarding).not.toContain('setOnboardingStep("nostr")');
    expect(onboarding).not.toContain(': "nostr"');
  });

  it("offers only create and import on welcome, and phrase, passkey or phone pairing on import", () => {
    const welcome = source("src/components/onboarding/OnboardingWelcome.tsx");
    expect(welcome).toContain("Create New Wallet");
    expect(welcome).toContain("Import Existing Wallet");
    expect(welcome).not.toContain("phoneWallet.connect");
    expect(welcome).not.toContain("Sign in with passkey");

    const method = source("src/components/onboarding/OnboardingImportMethod.tsx");
    expect(method).toContain('testId="import-method-phrase"');
    expect(method).toContain('testId="import-method-passkey"');
  });

  it("centers reveal over the blurred phrase and aligns recovery information rows", () => {
    const onboarding = source("src/components/Onboarding.tsx");
    const backup = sourceSection(
      onboarding,
      'if (onboardingStep === "backup")',
      'if (onboardingStep === "nostr")',
    );

    expect(backup).toContain('data-testid="recovery-secret"');
    expect(backup).toContain("absolute inset-0 flex items-center justify-center");
    expect(backup).toContain('data-testid="recovery-controls-list"');
    expect(backup).toContain("space-y-1.5");
    expect(backup).toContain("flex items-start gap-2 text-xs text-muted-foreground");
    expect(backup).toContain('NostrNetworkIcon className="mt-0.5 size-3.5 shrink-0" alt="Nostr"');
  });

  it("pins the Import Wallet information icon to the first text line", () => {
    const onboarding = source("src/components/Onboarding.tsx");
    const importStep = sourceSection(
      onboarding,
      'if (onboardingStep === "import")',
      'if (onboardingStep === "accounts")',
    );

    // The 20px icon matches the 20px first line, so top alignment centers it.
    expect(importStep).toContain('className="mb-6 items-start bg-info/10 p-4"');
    expect(importStep).not.toContain("[&>svg]:mt-");
  });

  it("keeps the create flow on the backup step after going back to the password step", () => {
    const onboarding = source("src/components/Onboarding.tsx");
    const passwordStep = sourceSection(
      onboarding,
      'if (onboardingStep === "password")',
      'if (onboardingStep === "passkey")',
    );

    expect(passwordStep).not.toContain("!!masterMnemonic");
    expect(passwordStep).toContain('setOnboardingStep(isImportFlow ? "passkey" : "backup")');
    expect(passwordStep).toContain("if (!isImportFlow) await generateMasterMnemonic()");
    expect(passwordStep).toContain(
      'getOnboardingProgress(isImportFlow ? "import" : "create", "password")',
    );
    expect(onboarding).toContain("await startOnboarding(flow)");
    expect(onboarding).toMatch(/onCreateNew=\{.*handleStartOnboarding\("create"\)/);
    expect(onboarding).toMatch(/onImport=\{.*handleStartOnboarding\("import"\)/);
  });
});
