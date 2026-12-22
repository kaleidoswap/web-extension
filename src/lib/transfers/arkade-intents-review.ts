import type { ArkadeIntentsSendQuote } from "@/lib/runtime/background-api-protocol";
import type { ArkadeIntentsSolverState } from "@/lib/transfers/route-resolver";

/**
 * The confirmation screen's amounts for an Arkade → Lightning payment, taken
 * from the quote rather than the form: funding is irreversible, so what the
 * review shows has to be what the plan funds. The solver's spread rides in the
 * fee row, which makes the total the quote's `fundAmountSats` exactly.
 */
export function arkadeIntentsReviewAmounts(
  quote: ArkadeIntentsSendQuote,
  solverLabel: string,
): {
  displayAmount: number;
  amount: string;
  estimatedFee: number;
  feeIsExact: boolean;
  feeRate: string;
} {
  return {
    displayAmount: quote.invoiceAmountSats,
    amount: String(quote.invoiceAmountSats),
    estimatedFee: quote.fundAmountSats - quote.invoiceAmountSats,
    // Quoted, not estimated: the review must not read "~".
    feeIsExact: true,
    feeRate: solverLabel,
  };
}

/**
 * The i18n key naming the solver next to the spread. Ours reads as the plain
 * Arkade solver; anyone else is named as a third party, and a solver the
 * background could not report is said to be unknown rather than assumed ours.
 */
export function arkadeIntentsSolverLabelKey(
  solver: ArkadeIntentsSolverState | undefined,
):
  | "walletUx.arkadeLightningSolver"
  | "walletUx.arkadeLightningSolverArkLabs"
  | "walletUx.arkadeLightningSolverUnknown" {
  if (solver === "kaleidoswap") return "walletUx.arkadeLightningSolver";
  if (solver === "arkade-labs") return "walletUx.arkadeLightningSolverArkLabs";
  return "walletUx.arkadeLightningSolverUnknown";
}

/**
 * The solver to name next to the spread: the one that actually quoted, when
 * the background says (it picks among several), else the network's solver.
 */
export function arkadeIntentsSolverLabel(
  t: (key: string, options?: Record<string, unknown>) => string,
  quote: { solverName?: string; solverThirdParty?: boolean } | null | undefined,
  solver: ArkadeIntentsSolverState | undefined,
): string {
  if (quote?.solverName) {
    return t(
      quote.solverThirdParty
        ? "walletUx.arkadeLightningSolverNamedThirdParty"
        : "walletUx.arkadeLightningSolverNamed",
      { name: quote.solverName },
    );
  }
  return t(arkadeIntentsSolverLabelKey(solver));
}
