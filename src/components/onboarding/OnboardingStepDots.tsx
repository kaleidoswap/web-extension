import { DotPagination } from "kaleido-ui";

/** Progress dots shown in the header of the multi-step onboarding flow. */
export function OnboardingStepDots({ index, count = 3 }: { index: number; count?: number }) {
  return <DotPagination count={count} index={index} ariaLabel="Onboarding progress" />;
}
