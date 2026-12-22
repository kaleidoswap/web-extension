export type OnboardingFlow = "create" | "import";

export type OnboardingProgressStep = "import" | "password" | "backup" | "passkey" | "accounts";

export interface OnboardingProgress {
  count: number;
  index: number;
}

const CREATE_PROGRESS: Partial<Record<OnboardingProgressStep, OnboardingProgress>> = {
  password: { count: 4, index: 0 },
  backup: { count: 4, index: 1 },
  passkey: { count: 4, index: 2 },
  accounts: { count: 4, index: 3 },
};

const IMPORT_PROGRESS: Partial<Record<OnboardingProgressStep, OnboardingProgress>> = {
  import: { count: 4, index: 0 },
  password: { count: 4, index: 1 },
  passkey: { count: 4, index: 2 },
  accounts: { count: 4, index: 3 },
};

export function getOnboardingProgress(
  flow: OnboardingFlow,
  step: OnboardingProgressStep,
  passkeyWallet = false,
): OnboardingProgress {
  // Passkey wallets: the passkey step, then accounts.
  if (passkeyWallet) return { count: 2, index: 1 };
  const progress = (flow === "import" ? IMPORT_PROGRESS : CREATE_PROGRESS)[step];
  if (!progress) {
    throw new Error(`Step "${step}" is not part of the ${flow} onboarding flow`);
  }
  return progress;
}
