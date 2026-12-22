/** Why the swap screen has nothing to offer once loading is over. */
export type SwapUnavailable =
  /** A provider failed: swaps may exist but could not be listed. */
  | { reason: "unreachable"; providers: string[] }
  | { reason: "load-failed" }
  /** No connected account is on the selected network. */
  | { reason: "no-accounts" }
  /** Accounts and providers answered, and no route joins them. */
  | { reason: "no-routes" };

export function swapUnavailable(args: {
  hasAccounts: boolean;
  makerFailed: boolean;
  flashnetFailed: boolean;
  loadFailed: boolean;
}): SwapUnavailable {
  if (!args.hasAccounts) return { reason: "no-accounts" };
  const providers = [
    ...(args.makerFailed ? ["KaleidoSwap"] : []),
    ...(args.flashnetFailed ? ["Flashnet"] : []),
  ];
  if (providers.length > 0) return { reason: "unreachable", providers };
  if (args.loadFailed) return { reason: "load-failed" };
  return { reason: "no-routes" };
}
