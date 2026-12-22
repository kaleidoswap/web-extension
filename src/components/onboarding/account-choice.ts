export interface OnboardingAccountChoice {
  spark: boolean;
  arkade: boolean;
  liquid: boolean;
}

/** A new wallet starts lean; a restored one turns everything on so its funds show up. */
export function defaultAccountChoice(isImport: boolean): OnboardingAccountChoice {
  return isImport
    ? { spark: true, arkade: true, liquid: true }
    : { spark: true, arkade: false, liquid: false };
}
