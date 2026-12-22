import {
  ACCOUNT_META,
  METHOD_META,
  getReceiveMethodsForAccount,
  getSendRouteSummary,
  type AccountId,
  type AssetFamily,
  type BtcReceiveAccount,
  type TransferMethod,
} from "@/lib/wallet/routing";

export type DestinationKind =
  | "unknown"
  | "bitcoin"
  | "spark"
  | "arkade"
  | "lightning"
  | "lightning-address"
  | "lnurl-pay"
  | "rgb"
  | "liquid"
  | "invalid";

export interface RouteResolverAccounts {
  RGB: boolean;
  RGB_L1: boolean;
  SPARK: boolean;
  ARKADE: boolean;
  BARK: boolean;
  LIQUID: boolean;
}

export interface RouteOption {
  account: AccountId;
  method: TransferMethod;
  summary: string;
  recommended: boolean;
  /** Soft-disable: route exists but cannot complete (e.g. insufficient balance) */
  disabled?: boolean;
  /** Human-readable reason shown in the picker when `disabled` is true */
  disabledReason?: string;
  /** Replaces the method's generic fee hint, e.g. a solver's fee and minimum. */
  feeHint?: string;
}

/** Spendable BTC balance per account (sats). */
export interface RouteSpendableBalances {
  /** RGB Lightning outbound capacity (sum of `next_outbound_htlc_limit` over usable channels) */
  RGB?: number;
  /** RGB-L1 on-chain spendable BTC balance */
  RGB_L1?: number;
  /** Spark spendable balance */
  SPARK?: number;
  /** Arkade VTXO spendable balance */
  ARKADE?: number;
  /** bark VTXO spendable balance */
  BARK?: number;
  /** Liquid L-BTC spendable balance */
  LIQUID?: number;
}

/**
 * Mark routes with insufficient spendable balance as `disabled`. Does NOT
 * filter them out — the picker still shows them so the user can see why
 * they can't pay from that wallet. Returns a new array; mutating callers
 * must rebind.
 *
 * If `requiredAmountSats` is unknown (amountless invoice / 0), no routes
 * are flagged.
 */
export function applyBalanceConstraints(args: {
  routes: RouteOption[];
  requiredAmountSats: number;
  balances: RouteSpendableBalances;
}): RouteOption[] {
  const { routes, requiredAmountSats, balances } = args;
  if (!Number.isFinite(requiredAmountSats) || requiredAmountSats <= 0) {
    return routes;
  }
  return routes.map((route) => {
    const available = balances[route.account];
    if (available === undefined) return route; // unknown — don't second-guess
    if (available >= requiredAmountSats) return route;
    return {
      ...route,
      disabled: true,
      disabledReason: `Insufficient balance — ${available.toLocaleString()} sats available, ${requiredAmountSats.toLocaleString()} sats needed`,
    };
  });
}

/**
 * The balance each account would pay this destination from. The RGB account
 * pays a Bitcoin address from its on-chain wallet, not its Lightning channels.
 */
export function sendRouteBalancesForDestination(args: {
  destinationType: DestinationKind;
  balances: RouteSpendableBalances;
  rgbOnchainSat: number | undefined;
}): RouteSpendableBalances {
  if (args.destinationType !== "bitcoin") return args.balances;
  return { ...args.balances, RGB: args.rgbOnchainSat };
}

/**
 * The route to recommend: the first usable one, in priority order, whose
 * account holds funds. An account known to be empty is never recommended; a
 * route whose balance is unknown is only recommended when no funded one is.
 */
export function pickRecommendedSendRoute<T extends RouteOption>(
  routes: readonly T[],
  balances: RouteSpendableBalances | undefined,
): T | undefined {
  const usable = routes.filter((route) => !route.disabled);
  if (!balances) return usable[0];
  return (
    usable.find((route) => (balances[route.account] ?? 0) > 0) ??
    usable.find((route) => balances[route.account] === undefined)
  );
}

/**
 * Arkade's Intents route for a Lightning payment: blocked with the reason the
 * user can act on, or annotated with its fee and minimum. Never reorders or
 * promotes it — the caller's recommendation still decides the default.
 */
export function applyArkadeLightningNote(
  routes: RouteOption[],
  note: { kind: "blocked"; reason: string } | { kind: "terms"; feeHint: string } | null | undefined,
): RouteOption[] {
  if (!note) return routes;
  return routes.map((route) => {
    if (route.account !== "ARKADE") return route;
    return note.kind === "blocked"
      ? { ...route, disabled: true, disabledReason: note.reason }
      : { ...route, feeHint: note.feeHint };
  });
}

export interface ResolvedSendRoute extends RouteOption {
  protocol: AccountId;
}

export interface ReceiveMethodOption {
  method: TransferMethod;
  enabled: boolean;
  disabledReason?: string;
}

export function getConnectedRouteAccounts(accounts: RouteResolverAccounts): AccountId[] {
  return [
    ...(accounts.RGB ? ["RGB" as const] : []),
    ...(accounts.RGB_L1 ? ["RGB_L1" as const] : []),
    ...(accounts.BARK ? ["BARK" as const] : []),
    ...(accounts.SPARK ? ["SPARK" as const] : []),
    ...(accounts.ARKADE ? ["ARKADE" as const] : []),
  ];
}

/**
 * Routing table for send operations.
 *
 * Each entry maps a (asset-family, destination-type) pair to a priority-ordered
 * list of accounts. The first connected account becomes the recommendation;
 * all connected accounts in the list are available routes.
 */
const SEND_ROUTING: Record<string, readonly AccountId[]> = {
  // Arkade-native token sends to an Ark address must go through ARKADE.
  // Must precede the NON_BTC:* wildcard so the exact match wins.
  "NON_BTC:arkade": ["ARKADE"],

  // Liquid asset (L-BTC or a Liquid asset like USDt) sent to a Liquid address
  // must go through the LIQUID account. Precedes the NON_BTC:* wildcard.
  "NON_BTC:liquid": ["LIQUID"],
  // BTC sent to a Liquid address = L-BTC on the Liquid account.
  "BTC:liquid": ["LIQUID"],

  // Non-BTC RGB assets can be sent by the node-backed RGB account or the
  // node-less RGB-L1 account. The selected asset's owning account wins later.
  "NON_BTC:*": ["RGB", "RGB_L1"],

  // BTC — destination determines the route. RGB_L1 is on-chain only, so it joins
  // the bitcoin route (it's mutually exclusive with RGB, so only one ever shows).
  "BTC:arkade": ["ARKADE"],
  "BTC:rgb": ["RGB"],
  "BTC:spark": ["SPARK"],
  // Bitcoin pays an invoice only through a maker swap: last, so a direct
  // Lightning account is always preferred when one is connected.
  "BTC:lightning": ["SPARK", "RGB", "ARKADE", "RGB_L1"],
  "BTC:lightning-address": ["SPARK", "RGB", "ARKADE"],
  "BTC:lnurl-pay": ["SPARK", "RGB", "ARKADE"],
  "BTC:bitcoin": ["RGB", "RGB_L1", "SPARK", "ARKADE"],
};

function lookupRoutingPriority(
  selectedAssetId: string,
  destinationType: DestinationKind,
): readonly AccountId[] | undefined {
  if (destinationType === "unknown" || destinationType === "invalid") return undefined;
  const family = selectedAssetId === "BTC" ? "BTC" : "NON_BTC";
  return SEND_ROUTING[`${family}:${destinationType}`] ?? SEND_ROUTING[`${family}:*`];
}

export function resolveSendRoutes(args: {
  destinationType: DestinationKind;
  selectedAssetId: string;
  accounts: RouteResolverAccounts;
}): {
  routes: RouteOption[];
  recommended?: RouteOption;
} {
  const { destinationType, selectedAssetId, accounts } = args;

  const priority = lookupRoutingPriority(selectedAssetId, destinationType);
  if (!priority) return { routes: [] };

  const availableAccounts = priority.filter((id) => accounts[id]);
  const recommendedAccount = availableAccounts[0];

  const routes = availableAccounts.flatMap((account) => {
    const summary = getSendRouteSummary(account, destinationType);
    if (!summary) return [];
    // A maker submarine swap pays a Bitcoin invoice; it carries no RGB asset.
    if (summary.method === "maker_submarine" && selectedAssetId !== "BTC") return [];
    return [
      {
        account,
        method: summary.method,
        summary: summary.summary,
        recommended: account === recommendedAccount,
      },
    ];
  });

  return {
    routes,
    recommended: routes.find((route) => route.recommended),
  };
}

export function resolveActiveSendRoute(args: {
  destinationType: DestinationKind;
  selectedAssetId: string;
  accounts: RouteResolverAccounts;
  preferredAccount?: AccountId | null;
}): ResolvedSendRoute | undefined {
  const { preferredAccount } = args;
  const resolved = resolveSendRoutes(args);
  const selected =
    (preferredAccount
      ? resolved.routes.find((route) => route.account === preferredAccount)
      : undefined) ??
    resolved.recommended ??
    resolved.routes[0];

  if (!selected) return undefined;

  return {
    ...selected,
    protocol: selected.account,
  };
}

export function getLightningCapacityError(args: {
  route?: Pick<RouteOption, "account"> | null;
  invoiceAmountMsat?: number | null;
  maxRgbLightningCapacityMsat: number;
}): string | null {
  const { route, invoiceAmountMsat, maxRgbLightningCapacityMsat } = args;
  if (!route || route.account !== "RGB") return null;
  if (!invoiceAmountMsat || invoiceAmountMsat <= 0) return null;
  if (invoiceAmountMsat <= maxRgbLightningCapacityMsat) return null;

  const invoiceSats = Math.floor(invoiceAmountMsat / 1000);
  const maxSats = Math.floor(maxRgbLightningCapacityMsat / 1000);
  return `Invoice amount (${invoiceSats.toLocaleString()} sats) exceeds outbound capacity (${maxSats.toLocaleString()} sats).`;
}

export function resolveReceiveAccounts(args: {
  assetFamily: AssetFamily;
  accounts: RouteResolverAccounts;
}): AccountId[] {
  const { assetFamily, accounts } = args;

  switch (assetFamily) {
    case "SPARK":
      return accounts.SPARK ? ["SPARK"] : [];
    case "ARKADE":
      return accounts.ARKADE ? ["ARKADE"] : [];
    case "RGB":
      // Both RGB accounts hold RGB assets. They're mutually exclusive, so at
      // most one of these ever appears — but a node-less wallet must not be
      // left with no RGB destination at all.
      return [
        ...(accounts.RGB ? ["RGB" as const] : []),
        ...(accounts.RGB_L1 ? ["RGB_L1" as const] : []),
      ];
    case "LIQUID":
      return accounts.LIQUID ? ["LIQUID"] : [];
    case "BTC":
    default:
      // Liquid is a BTC destination too — it receives as L-BTC. It sits last
      // because it's the only rail that hands back a different asset.
      return [
        ...getConnectedRouteAccounts(accounts),
        ...(accounts.LIQUID ? ["LIQUID" as const] : []),
      ];
  }
}

export function resolveReceiveMethodOptions(args: {
  account: AccountId;
  assetFamily: AssetFamily;
  accounts: RouteResolverAccounts;
  isLightningAvailable: boolean;
  sparkLightningEnabled?: boolean;
  /**
   * Lightning → Arkade over Intents. The rail asks for its own amount (no
   * solver issues an amountless invoice), so only "unavailable" (Intents off,
   * no solver) disables it.
   */
  arkadeIntentsReceive?: "available" | "unavailable";
}): ReceiveMethodOption[] {
  const {
    account,
    assetFamily,
    accounts,
    isLightningAvailable,
    sparkLightningEnabled = true,
    arkadeIntentsReceive,
  } = args;

  return getReceiveMethodsForAccount(account, assetFamily).map((method) => {
    // Connectivity is checked before amount-gating. An offline account told the
    // user to "enter an amount" — an instruction that cannot help, and which
    // hides the actual reason the rail is unusable.
    if (!accounts[account]) {
      return { method, enabled: false, disabledReason: "offline" };
    }
    if (method === "lightning" && account === "ARKADE" && arkadeIntentsReceive === "unavailable") {
      return { method, enabled: false, disabledReason: "Intents unavailable" };
    }
    if (method === "lightning" && account === "RGB" && !isLightningAvailable) {
      return { method, enabled: false, disabledReason: "needs channels" };
    }
    if (method === "lightning" && account === "SPARK" && !sparkLightningEnabled) {
      return { method, enabled: false, disabledReason: "unsupported" };
    }
    if (method === "spark" && !accounts.SPARK) {
      return { method, enabled: false, disabledReason: "offline" };
    }
    if ((method === "arkade" || method === "boarding") && !accounts.ARKADE) {
      return { method, enabled: false, disabledReason: "offline" };
    }
    if (method === "bark" && !accounts.BARK) {
      return { method, enabled: false, disabledReason: "offline" };
    }
    // Both rails are served by several accounts (Spark onboards BTC on-chain,
    // Arkade takes Lightning over the corridor), so gate on the account that actually
    // serves this option rather than on RGB specifically.
    if ((method === "bitcoin_l1" || method === "lightning") && !accounts[account]) {
      return { method, enabled: false, disabledReason: "offline" };
    }
    return { method, enabled: true };
  });
}

/**
 * What becomes of the money once it lands — the one thing no existing meta
 * field covers. Phrased as a consequence ("becomes an Arkade VTXO"), never as
 * a restatement of the brand ("Arkade BTC and Arkade-native assets").
 *
 * Keyed per (account, method) because the answer genuinely differs by rail:
 * BTC sent to Spark's on-chain address does *not* stay on L1, while BTC sent
 * to the RGB account's address does.
 */
const RECEIVE_DESTINATION_COPY: Record<AccountId, Partial<Record<TransferMethod, string>>> = {
  RGB: {
    bitcoin_l1: "Stays on Bitcoin L1. Only you can spend it.",
    rgb_l1: "Settled on Bitcoin L1 in your RGB & Lightning wallet.",
    lightning: "Lands in your Lightning channel balance, ready to spend.",
  },
  RGB_L1: {
    bitcoin_l1: "Stays on Bitcoin L1, in your node-less RGB wallet.",
    rgb_l1: "Settled on Bitcoin L1 in your RGB wallet.",
  },
  SPARK: {
    spark: "Credited to your Spark balance right away.",
    lightning: "Converts to Spark BTC as soon as the payment settles.",
    bitcoin_l1: "Onboards into Spark once it confirms — it does not stay on L1.",
  },
  ARKADE: {
    arkade: "Credited as an Arkade VTXO.",
    boarding: "Becomes an Arkade VTXO once it confirms.",
    lightning: "Becomes an Arkade VTXO once the swap completes.",
  },
  BARK: {
    bark: "Credited as a VTXO in your Bark account.",
    boarding: "Becomes a VTXO once it confirms on-chain.",
    lightning: "Becomes a VTXO as soon as the Bark server settles the payment.",
  },
  LIQUID: {
    liquid: "Received as L-BTC on the Liquid Network.",
  },
};

/**
 * The account-level answer, for when the QR is the account's combined URI
 * rather than one rail — it carries several at once, so naming a single rail's
 * outcome would be wrong.
 */
const RECEIVE_ACCOUNT_DESTINATION: Record<AccountId, string> = {
  RGB: "Lands in your RGB & Lightning account — on Bitcoin L1 or in a channel, depending on how the sender pays.",
  RGB_L1: "Stays on Bitcoin L1, in your node-less RGB wallet.",
  SPARK: "Ends up as Spark BTC, whichever rail the sender uses.",
  ARKADE: "Ends up as an Arkade VTXO, whichever rail the sender uses.",
  BARK: "Ends up as a VTXO in your Bark account, whichever rail the sender uses.",
  LIQUID: "Received as L-BTC on the Liquid Network.",
};

export function getReceiveAccountDestination(account: AccountId): string {
  return RECEIVE_ACCOUNT_DESTINATION[account];
}

/**
 * Third parties in the receive path, disclosed rather than buried. The Bitcoin
 * Design Guide is explicit that LSP/third-party involvement should be visible
 * to the user before they commit to a rail.
 */
/**
 * Named third party for a rail, when one is involved. For Arkade's Lightning
 * rail (the Intents corridor) whether a stranger is in the path depends on the
 * configured solver — ours on signet, Ark Labs' on mainnet — so the caller
 * tells us, and a solver we run names nobody.
 */
function receiveThirdParty(
  account: AccountId,
  method: TransferMethod,
  arkadeIntentsSolver?: ArkadeIntentsSolverState,
): Pick<ReceiveRoute, "thirdParty" | "thirdPartyUnknown"> {
  if (account === "ARKADE" && method === "lightning") {
    if (arkadeIntentsSolver === "arkade-labs") return { thirdParty: "Ark Labs" };
    if (arkadeIntentsSolver === "unknown") return { thirdPartyUnknown: true };
  }
  return {};
}

/** Which corridor solver serves Arkade's Lightning rail. */
export type ArkadeIntentsSolver = "kaleidoswap" | "arkade-labs" | "none";

/** The solver as the UI knows it: "unknown" when the background could not be read. */
export type ArkadeIntentsSolverState = ArkadeIntentsSolver | "unknown";

/**
 * Order the rails are presented in, both inside an account and as the top-level
 * "By method" list. A sender describes the payment before the account, and they
 * reach for Lightning or a Bitcoin address far more often than a same-network
 * rail — so those lead, and the native rails follow.
 */
const RECEIVE_METHOD_ORDER: TransferMethod[] = [
  "lightning",
  "bitcoin_l1",
  "boarding",
  "spark",
  "arkade",
  "liquid",
  "rgb_l1",
  "submarine_swap",
];

/** One (account, method) pair the user can pick, with everything needed to explain it. */
export interface ReceiveRoute {
  account: AccountId;
  method: TransferMethod;
  /** e.g. "Lightning invoice" */
  label: string;
  /** e.g. "Fast payment over Lightning." */
  summary: string;
  /** e.g. "instant when liquidity is available" */
  eta: string;
  /** e.g. "low routing fee" */
  feeHint: string;
  /** Where the funds end up, phrased as a consequence. */
  destination: string;
  /** Named third party in the path, when there is one (e.g. "Ark Labs"). */
  thirdParty?: string;
  /** The solver could not be read, so a third party may be in the path. */
  thirdPartyUnknown?: boolean;
  enabled: boolean;
  /** Why the route can't be used right now. Set whenever `enabled` is false. */
  disabledReason?: string;
  /**
   * The account's own first-choice rail — mirrors `RouteOption.recommended` on
   * the send side. It's what the screen falls back to when the user hasn't
   * picked one explicitly, so it must follow the account's native order
   * (`getReceiveMethodsForAccount`), not the display order below.
   */
  recommended: boolean;
}

function methodRank(method: TransferMethod): number {
  const index = RECEIVE_METHOD_ORDER.indexOf(method);
  return index === -1 ? RECEIVE_METHOD_ORDER.length : index;
}

/**
 * Every rail the wallet can receive on for this asset, flattened into one list.
 * Unavailable rails are returned `enabled: false` with a reason rather than
 * dropped — same contract as `applyBalanceConstraints` on the send side, so the
 * user can see why a rail they expected isn't offered.
 */
export function resolveReceiveRoutes(args: {
  assetFamily: AssetFamily;
  accounts: RouteResolverAccounts;
  isLightningAvailable: boolean;
  sparkLightningEnabled?: boolean;
  /**
   * Solver behind Arkade's Lightning rail, so the route can say when the money
   * crosses a third party. Absent means not read yet; "unknown" means the read
   * failed and the route says so rather than naming nobody.
   */
  arkadeIntentsSolver?: ArkadeIntentsSolverState;
  arkadeIntentsReceive?: "available" | "unavailable";
}): ReceiveRoute[] {
  const { assetFamily, accounts } = args;

  const routes = resolveReceiveAccounts({ assetFamily, accounts }).flatMap((account) => {
    const options = resolveReceiveMethodOptions({ ...args, account });
    const recommendedMethod = (options.find((option) => option.enabled) ?? options[0])?.method;
    return options
      .map(({ method, enabled, disabledReason }) => {
        const meta = METHOD_META[method];
        return {
          account,
          method,
          label: meta.label,
          summary: meta.summary,
          eta: meta.eta,
          feeHint: meta.feeHint,
          destination:
            RECEIVE_DESTINATION_COPY[account][method] ?? ACCOUNT_META[account].description,
          ...receiveThirdParty(account, method, args.arkadeIntentsSolver),
          enabled,
          disabledReason,
          recommended: method === recommendedMethod,
        };
      })
      .sort((a, b) => methodRank(a.method) - methodRank(b.method));
  });

  // A rail nothing can serve was disappearing rather than reporting itself.
  // Every account that answers Lightning is filtered out when it's disconnected,
  // so a wallet with no Lightning node showed no Lightning entry at all — the
  // one rail a sender is most likely to ask for, missing with no explanation.
  // It comes back disabled instead, saying why.
  if (assetFamily === "BTC" && !routes.some((route) => route.method === "lightning")) {
    const meta = METHOD_META.lightning;
    routes.push({
      account: "RGB",
      method: "lightning",
      label: meta.label,
      summary: meta.summary,
      eta: meta.eta,
      feeHint: meta.feeHint,
      destination: RECEIVE_DESTINATION_COPY.RGB.lightning ?? ACCOUNT_META.RGB.description,
      thirdParty: undefined,
      enabled: false,
      disabledReason: "no Lightning node",
      recommended: false,
    });
  }

  return routes;
}

/** A method and every account that can serve it. Used by the "By method" tab. */
export interface ReceiveMethodGroup {
  method: TransferMethod;
  label: string;
  summary: string;
  eta: string;
  feeHint: string;
  routes: ReceiveRoute[];
  /** False when no account can currently serve this method. */
  enabled: boolean;
}

/** An account and every rail it accepts. Used by the "By account" tab. */
export interface ReceiveAccountGroup {
  account: AccountId;
  title: string;
  description: string;
  routes: ReceiveRoute[];
  enabled: boolean;
}

/**
 * Rails that are one question to a sender even though they are separate methods
 * to us. Boarding IS a Bitcoin address — the sender pastes it into any wallet
 * and pays on-chain; that it lands in Arkade rather than staying on L1 is a
 * property of the destination, not of what they are being asked to do. Listing
 * "Bitcoin address" and "Boarding" as rival rails asked them to know that
 * distinction before they could pay.
 */
const METHOD_GROUP_KEY: Partial<Record<TransferMethod, TransferMethod>> = {
  boarding: "bitcoin_l1",
};

/**
 * Row label under a method group, where the group already states the rail and
 * repeating the account name says nothing. Once boarding and plain on-chain
 * share one "Bitcoin address" group, the useful distinction between its rows is
 * what each does with the coins, not which account holds them.
 */
const RECEIVE_METHOD_ROW_LABEL: Partial<Record<`${AccountId}:${TransferMethod}`, string>> = {
  "SPARK:bitcoin_l1": "Spark onboard",
  "ARKADE:boarding": "Arkade onboard",
  "RGB:bitcoin_l1": "BTC on-chain on RGB",
  "RGB_L1:bitcoin_l1": "RGB on-chain wallet",
  "RGB:rgb_l1": "RGB & Lightning wallet",
  "RGB_L1:rgb_l1": "RGB on-chain wallet",
};

export function receiveMethodRowLabel(route: ReceiveRoute): string | undefined {
  return RECEIVE_METHOD_ROW_LABEL[`${route.account}:${route.method}`];
}

export function groupReceiveRoutesByMethod(routes: ReceiveRoute[]): ReceiveMethodGroup[] {
  const groups = new Map<TransferMethod, ReceiveRoute[]>();
  for (const route of routes) {
    const key = METHOD_GROUP_KEY[route.method] ?? route.method;
    const existing = groups.get(key);
    if (existing) existing.push(route);
    else groups.set(key, [route]);
  }

  return [...groups.entries()]
    .map(([method, methodRoutes]) => ({
      method,
      label: METHOD_META[method].label,
      summary: METHOD_META[method].summary,
      eta: METHOD_META[method].eta,
      feeHint: METHOD_META[method].feeHint,
      routes: methodRoutes,
      enabled: methodRoutes.some((route) => route.enabled),
    }))
    .sort((a, b) => methodRank(a.method) - methodRank(b.method));
}

export function groupReceiveRoutesByAccount(routes: ReceiveRoute[]): ReceiveAccountGroup[] {
  const groups = new Map<AccountId, ReceiveRoute[]>();
  for (const route of routes) {
    const existing = groups.get(route.account);
    if (existing) existing.push(route);
    else groups.set(route.account, [route]);
  }

  // Insertion order follows `resolveReceiveAccounts`, which is already the
  // account priority the rest of the wallet uses — don't re-sort.
  return [...groups.entries()].map(([account, accountRoutes]) => ({
    account,
    title: ACCOUNT_META[account].title,
    description: ACCOUNT_META[account].description,
    routes: accountRoutes,
    enabled: accountRoutes.some((route) => route.enabled),
  }));
}

export function resolveBtcReceiveProtocol(args: {
  network: "onchain" | "lightning" | "spark" | "arkade" | "liquid";
  walletChoice: BtcReceiveAccount;
  accounts: RouteResolverAccounts;
}): AccountId | undefined {
  const { network, walletChoice, accounts } = args;

  if (network === "spark") return accounts.SPARK ? "SPARK" : undefined;
  if (network === "arkade") return accounts.ARKADE ? "ARKADE" : undefined;
  // BTC via the Liquid rail receives as L-BTC on the Liquid account. (The
  // regular flow routes Liquid through executeAccountReceive("LIQUID"); this
  // keeps the per-method resolver consistent for completeness.)
  if (network === "liquid") return accounts.LIQUID ? "LIQUID" : undefined;
  if (network === "onchain" || network === "lightning") {
    // Several accounts serve both rails, so the user's pick wins whenever that
    // account is connected. Checking `walletChoice === "SPARK"` alone silently
    // turned a choice of Arkade into an RGB invoice.
    if (accounts[walletChoice]) return walletChoice;
    if (accounts.RGB) return "RGB";
    // The RGB account has two mutually exclusive backings, and the node-less one
    // serves the same on-chain rail. Without this a wallet with no node
    // connected produced no Bitcoin address at all — it fell through to Spark,
    // whose on-chain address onboards into Spark rather than staying on L1.
    // Ordered ahead of Spark deliberately: this is the only self-custodial
    // on-chain destination, and it converts nothing.
    if (network === "onchain" && accounts.RGB_L1) return "RGB_L1";
    if (accounts.SPARK) return "SPARK";
  }

  return undefined;
}
