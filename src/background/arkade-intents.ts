/**
 * Arkade Intents wiring — the RFQ swap routes (`arkade:BTC ↔ lightning:BTC`
 * plus intra-Arkade asset swaps) served by the network's solver, behind a
 * flag that is on unless the user turns it off.
 *
 * Everything long-lived here is alarm-driven, matching the VTXO lifecycle:
 * the venue owns no timers, MV3 can evict the worker at any moment, and the
 * venue's `reconcile()` is exactly the resumable, evidence-driven pass an
 * alarm tick wants — it claims funded receives, refunds matured sends, and
 * resolves records from chain evidence, treating relay silence as unknown.
 *
 * The venue module (`kaleidoswap/arkade`) is registered with the
 * engine's WDK module loader here, where the bundler can see a literal
 * import — the engine itself deliberately uses a non-literal fallback.
 */

import {
  arkadeClientManager,
  arkadeIntentsClientManager,
} from "@kaleidoswap/wallet-engine/adapters/arkade";
import { hasArkadeIntentsVenue, requireArkadeIntentsVenue } from "./arkade-intents-session";
import {
  ARKADE_INTENTS_DEFAULT_RELAYS,
  ARKADE_INTENTS_DEFAULT_SOLVER_PUBKEY,
  ARKADE_INTENTS_SOLVERS,
  DEFAULT_ARKADE_SERVER_URL,
  type ArkadeIntentsSolverSpec,
  inferArkadeNetwork,
  isTestNetworkArkadeServerUrl,
} from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { log } from "@/lib/log";
import { MultiSolverTransport, transportForSolver } from "@/background/arkade-intents-solvers";

export const ARKADE_INTENTS_ALARM = "arkadeIntentsWatch";
/** Claim windows are minutes-scale (invoice expiry) — poll faster than VTXO renewal. */
const INTENTS_INTERVAL_MINUTES = 2;

export interface ArkadeIntentsConfig {
  /**
   * Master switch. Default **true**: the corridor is how an Arkade balance
   * reaches Lightning, so shipping it off would leave such a wallet with no
   * Lightning route at all.
   *
   * Mainnet resolves to Ark Labs' solver, the only corridor serving it — so
   * on there means real sats through a third party, within that solver's
   * per-swap bounds. The rail says so where the user picks it.
   */
  enabled: boolean;
  /** The pinned solver's RFQ rendezvous, from its card. */
  relays: string[];
  solverPubkey: string;
  /**
   * The solver's claim-daemon key (33-byte compressed hex), from its own info
   * endpoint. Receives seal the preimage to it so the daemon can claim while
   * the wallet is offline. No default: a wrong key here would hand the
   * preimage to the wrong party, so the receive route stays unavailable
   * until an operator sets it deliberately.
   */
  covclaimdPubkey?: string;
  /**
   * Which solver serves this wallet. `undefined` means "the sensible default
   * for the network" — see {@link resolveSolverEndpoint}.
   *
   * `none` is a first-class choice, not a failure: with no solver the
   * Arkade↔Lightning routes are simply not offered. That is the
   * honest outcome of declining every provider, and better than a hidden
   * fallback nobody prices or monitors.
   */
  provider?: SolverProvider;
  /** Overrides the provider's URL — a self-hosted or staging solver. */
  solverUrl?: string;
}

/**
 * `kaleidoswap` = our own corridor solver. `arkade-labs` = their pinned
 * developer preview over Nostr. `none` = no corridor; routes not offered.
 */
export type SolverProvider = "kaleidoswap" | "arkade-labs" | "none";

const SOLVER_PROVIDERS: readonly SolverProvider[] = ["kaleidoswap", "arkade-labs", "none"] as const;

/**
 * Which solver to talk to, and over what.
 *
 * The RFQ wire is the same on both transports, so this is purely a routing
 * decision — but a consequential one: it is the only thing standing between
 * an Arkade balance and Lightning.
 *
 * Defaults are per network, not per build: we run a corridor on signet, and
 * Ark Labs runs the only mainnet one. Either is overridable, `none` included.
 * Ours is reached over HTTP because the RFQ kinds are ephemeral, which makes
 * relay latency a liveness property, and ours takes ~16s to accept a socket.
 */
/**
 * Which solver actually serves this network, defaults applied. The UI needs
 * this rather than `config.provider`: unset means "the network's default",
 * and on mainnet that default is somebody else's solver — the one case where
 * the receive rail has a third party to name.
 */
export function resolveEffectiveProvider(
  target: SolverTarget,
  config: ArkadeIntentsConfig,
): "kaleidoswap" | "arkade-labs" | "none" {
  const solvers = resolveSolvers(target, config);
  if (solvers.length === 0) return "none";
  // Any third party in the set can end up holding the funds, so the rail
  // discloses one whenever it is there.
  return solvers.some((solver) => solver.thirdParty) ? "arkade-labs" : "kaleidoswap";
}

/**
 * Where the wallet is: its network, and the server URL when known. A bare
 * string is a server URL (kept for callers that only have that).
 */
export type SolverTarget =
  string | { network?: "signet" | "mainnet" | string; arkServerUrl?: string };

/**
 * The wallet's actual network. A connected client knows it outright; a cold
 * one (locked, or the popup opened before auto-connect finished) is read from
 * storage — never assumed to be mainnet, which is what used to route signet
 * wallets to the mainnet solver while the client was still starting.
 */
export async function currentArkadeNetwork(): Promise<{
  network: "signet" | "mainnet";
  arkServerUrl?: string;
}> {
  const live = arkadeClientManager.getConfig();
  if (live) {
    return {
      network: inferArkadeNetwork(live.network, live.arkServerUrl),
      arkServerUrl: live.arkServerUrl,
    };
  }
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.ARKADE_SERVER_URL,
    STORAGE_KEYS.PROTOCOLS,
  ]);
  const arkade = (
    stored[STORAGE_KEYS.PROTOCOLS] as Record<string, Record<string, unknown>> | undefined
  )?.arkade;
  const topLevelUrl = stored[STORAGE_KEYS.ARKADE_SERVER_URL];
  return {
    network: inferArkadeNetwork(arkade?.network, topLevelUrl, arkade?.arkServerUrl),
    ...(typeof topLevelUrl === "string" ? { arkServerUrl: topLevelUrl } : {}),
  };
}

/** The same answer for whichever network the Arkade wallet is on right now. */
export async function resolveEffectiveProviderForCurrentNetwork(
  config: ArkadeIntentsConfig,
): Promise<"kaleidoswap" | "arkade-labs" | "none"> {
  return resolveEffectiveProvider(await currentArkadeNetwork(), config);
}

function isSignetTarget(target: SolverTarget): boolean {
  if (typeof target === "string") return isTestNetworkArkadeServerUrl(target);
  return inferArkadeNetwork(target.network, target.arkServerUrl) === "signet";
}

/**
 * Every solver asked to quote on this wallet's network, in priority order
 * (ties between quotes go to the earlier one). Derived from the wallet's
 * network, not from string-matching one server URL: a legacy signet server
 * (`signet.arkade.sh`) or a cold client must never fall through to mainnet's.
 *
 * `provider` pins a single solver, `none` included. Unset means the network's
 * full list from {@link ARKADE_INTENTS_SOLVERS}, with `solverUrl` and the
 * relay/key overrides applied to the solvers they belong to.
 */
export function resolveSolvers(
  target: SolverTarget,
  config: ArkadeIntentsConfig,
): ArkadeIntentsSolverSpec[] {
  const isSignet = isSignetTarget(target);
  const nostr = {
    kind: "nostr" as const,
    relays: config.relays,
    solverPubkey: config.solverPubkey,
  };
  const withOverrides = (spec: ArkadeIntentsSolverSpec): ArkadeIntentsSolverSpec =>
    spec.id === "kaleidoswap" && config.solverUrl
      ? { ...spec, transport: { kind: "http", url: config.solverUrl } }
      : spec.id === "arkade-labs"
        ? { ...spec, transport: nostr }
        : spec;
  const known = (id: string) =>
    [...ARKADE_INTENTS_SOLVERS.signet, ...ARKADE_INTENTS_SOLVERS.mainnet].find((s) => s.id === id);

  switch (config.provider) {
    case "none":
      return [];
    case "arkade-labs":
      return [withOverrides(known("arkade-labs")!)];
    case "kaleidoswap": {
      // We run no mainnet corridor yet, so asking for us there is answered
      // with nothing rather than by silently borrowing someone else's
      // solver: which counterparty holds the funds is not a detail to guess.
      if (config.solverUrl) return [withOverrides(known("kaleidoswap")!)];
      return isSignet ? [known("kaleidoswap")!] : [];
    }
    default:
      return ARKADE_INTENTS_SOLVERS[isSignet ? "signet" : "mainnet"].map(withOverrides);
  }
}

/** The first solver's endpoint — what single-solver callers and tests read. */
export function resolveSolverEndpoint(
  target: SolverTarget,
  config: ArkadeIntentsConfig,
): { kind: "http"; url: string } | { kind: "nostr" } | { kind: "none" } {
  const first = resolveSolvers(target, config)[0];
  if (!first) return { kind: "none" };
  return first.transport.kind === "http"
    ? { kind: "http", url: first.transport.url }
    : { kind: "nostr" };
}

/** Exported for tests: the defaulting rules are the contract, not an
 * implementation detail — "on unless explicitly off" has to stay pinned. */
export function sanitizeConfig(raw: unknown): ArkadeIntentsConfig {
  const stored = (raw ?? {}) as Record<string, unknown>;
  const relays = Array.isArray(stored.relays)
    ? stored.relays.filter((r): r is string => typeof r === "string" && r.startsWith("wss://"))
    : [];
  const solverPubkey =
    typeof stored.solverPubkey === "string" && /^[0-9a-f]{64}$/i.test(stored.solverPubkey)
      ? stored.solverPubkey
      : ARKADE_INTENTS_DEFAULT_SOLVER_PUBKEY;
  const covclaimdPubkey =
    typeof stored.covclaimdPubkey === "string" && /^[0-9a-f]{66}$/i.test(stored.covclaimdPubkey)
      ? stored.covclaimdPubkey
      : undefined;
  // https only, and parsed rather than pattern-matched: a solver URL is where
  // funding instructions come from, so a malformed one must not survive to the
  // transport as a relative or cleartext fetch.
  let solverUrl: string | undefined;
  if (typeof stored.solverUrl === "string" && stored.solverUrl.length > 0) {
    try {
      const parsed = new URL(stored.solverUrl);
      if (parsed.protocol === "https:") solverUrl = parsed.origin;
    } catch {
      solverUrl = undefined;
    }
  }
  const provider = SOLVER_PROVIDERS.includes(stored.provider as SolverProvider)
    ? (stored.provider as SolverProvider)
    : undefined;
  return {
    // Absent means never set → on. Only an explicit `false` is off, so a user
    // who opted out stays opted out across upgrades.
    enabled: stored.enabled !== false,
    ...(provider ? { provider } : {}),
    relays: relays.length > 0 ? relays : [...ARKADE_INTENTS_DEFAULT_RELAYS],
    solverPubkey,
    ...(covclaimdPubkey ? { covclaimdPubkey } : {}),
    ...(solverUrl ? { solverUrl } : {}),
  };
}

export async function getArkadeIntentsConfig(): Promise<ArkadeIntentsConfig> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.ARKADE_INTENTS_CONFIG);
  return sanitizeConfig(stored[STORAGE_KEYS.ARKADE_INTENTS_CONFIG]);
}

export async function setArkadeIntentsConfig(
  update: Partial<ArkadeIntentsConfig>,
): Promise<ArkadeIntentsConfig> {
  const current = await getArkadeIntentsConfig();
  const next = sanitizeConfig({ ...current, ...update });
  await chrome.storage.local.set({ [STORAGE_KEYS.ARKADE_INTENTS_CONFIG]: next });
  if (!next.enabled || solverSelection(next) !== solverSelection(current)) {
    // The live client keeps quoting through the solvers it was built with.
    await arkadeIntentsClientManager.dispose();
    transports = new WeakMap();
  }
  if (next.enabled) startArkadeIntentsAlarm();
  else stopArkadeIntentsAlarm();
  return next;
}

/** The settings a live client's transport is built from. */
function solverSelection(config: ArkadeIntentsConfig): string {
  return JSON.stringify([
    config.provider,
    config.solverUrl,
    config.relays,
    config.solverPubkey,
    config.covclaimdPubkey,
  ]);
}

/** Cheap keepalive predicate: true while the last reconcile saw live swaps. */
let pendingIntents = 0;
export function hasPendingIntents(): boolean {
  return pendingIntents > 0;
}

export function startArkadeIntentsAlarm(): void {
  chrome.alarms.create(ARKADE_INTENTS_ALARM, {
    // First tick immediately: a receive funded just before an SW restart
    // must not wait a full period for its claim.
    delayInMinutes: 0,
    periodInMinutes: INTENTS_INTERVAL_MINUTES,
  });
  log.info(`[ArkadeIntents] Alarm started (every ${INTENTS_INTERVAL_MINUTES}m)`);
}

function stopArkadeIntentsAlarm(): void {
  chrome.alarms.clear(ARKADE_INTENTS_ALARM);
  log.info("[ArkadeIntents] Alarm stopped");
}

/**
 * Initialize the engine's intents manager when the flag is on and the Arkade
 * wallet is connected. Safe to call repeatedly (the manager dedupes); a
 * disabled flag or cold wallet is a quiet no-op so alarm ticks stay cheap.
 */
/** The transport the live venue quotes through; unset until initialized. */
let transports = new WeakMap<ReturnType<typeof requireArkadeIntentsVenue>, MultiSolverTransport>();

/**
 * The live multi-solver transport. Quote flows go through its `withFallback`
 * and read `servedBy` to name who quoted.
 */
export function getActiveSolverTransport(): MultiSolverTransport | undefined {
  return hasArkadeIntentsVenue() ? transports.get(requireArkadeIntentsVenue()) : undefined;
}

/** Who quoted a swap, for the screens that show the counterparty. */
export interface QuotingSolver {
  solverName?: string;
  solverThirdParty?: boolean;
}

/**
 * Run a venue prepare through the live transport's fallback (see
 * {@link MultiSolverTransport.withFallback}) and name the solver whose quote
 * it used.
 */
export async function prepareWithSolvers<T>(
  run: () => Promise<T>,
  rfqIdOf: (result: T) => string,
): Promise<{ result: T; solver: QuotingSolver }> {
  const transport = getActiveSolverTransport();
  const result = transport ? await transport.withFallback(run) : await run();
  const spec = transport?.servedBy(rfqIdOf(result));
  return {
    result,
    solver: spec ? { solverName: spec.name, solverThirdParty: spec.thirdParty } : {},
  };
}

export async function ensureArkadeIntentsInitialized(): Promise<boolean> {
  const config = await getArkadeIntentsConfig();
  if (!config.enabled) return false;
  if (!arkadeClientManager.isInitialized()) {
    log.info("[ArkadeIntents] Skipping — Arkade wallet not initialized");
    return false;
  }
  const wallet = arkadeClientManager.getWallet();
  if (arkadeIntentsClientManager.isInitialized(wallet)) return true;
  const live = arkadeClientManager.getConfig();
  const arkServerUrl = live?.arkServerUrl ?? DEFAULT_ARKADE_SERVER_URL;
  const solvers = resolveSolvers({ network: live?.network, arkServerUrl }, config);
  if (solvers.length === 0) {
    log.info("[ArkadeIntents] No solver selected — corridor routes stay unavailable");
    return false;
  }
  const transport = new MultiSolverTransport(
    solvers.map((spec) => ({ spec, transport: transportForSolver(spec) })),
  );
  await arkadeIntentsClientManager.initialize(wallet, { arkServerUrl, transport });
  if (
    !arkadeClientManager.isInitialized() ||
    arkadeClientManager.getWallet() !== wallet ||
    !arkadeIntentsClientManager.isInitialized(wallet)
  )
    return false;
  const venue = requireArkadeIntentsVenue(wallet);
  if (!transports.has(venue)) transports.set(venue, transport);
  log.info(
    `[ArkadeIntents] Initialized against ${solvers.map((solver) => solver.name).join(", ")}`,
  );
  return true;
}

/**
 * Alarm handler: one reconcile pass. Never throws — an indexer or relay
 * hiccup is unknown-not-failed, and the next tick retries.
 */
export async function handleArkadeIntentsAlarm(): Promise<void> {
  try {
    if (!(await ensureArkadeIntentsInitialized())) return;
    const report = await requireArkadeIntentsVenue().reconcile();
    pendingIntents = report.pending.length;
    const resolved =
      report.settled.length +
      report.refunded.length +
      report.cancelled.length +
      report.needsRecovery.length;
    if (resolved > 0 || report.errors.length > 0) {
      log.info(
        `[ArkadeIntents] Reconcile: ${report.settled.length} settled, ` +
          `${report.refunded.length} refunded, ${report.cancelled.length} cancelled, ` +
          `${report.needsRecovery.length} need recovery, ${report.pending.length} pending, ` +
          `${report.errors.length} errors`,
      );
    }
  } catch (error) {
    log.warn("[ArkadeIntents] Reconcile pass failed:", error);
  }
}

/**
 * What the solver advertises right now — its card's limits and fee — so the
 * Send/Receive screens can show an indicative Arkade↔Lightning quote before
 * there is an invoice to price.
 *
 * `paused` is its own answer, not an error: our maker serves `404` on
 * `/v1/card` while trading is halted or a corridor venue is suspended, and
 * the same state makes every RFQ come back `pricing_unavailable`. The UI
 * says "the solver is paused, try later" for it rather than a raw failure.
 */
export type ArkadeIntentsCardState =
  | {
      status: "live";
      solverUrl: string;
      feeBps: number;
      send?: { minSats: number; maxSats: number };
      receive?: { minSats: number; maxSats: number };
    }
  | { status: "paused"; solverUrl: string }
  | { status: "unreachable"; solverUrl: string }
  /** The solver serves no HTTP card (Ark Labs over Nostr) — nothing to read. */
  | { status: "unknown" }
  | { status: "none" };

const toSats = (value: unknown): number => {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
};

const assetId = (side: unknown): unknown => (side as { id?: unknown } | undefined)?.id;

/**
 * The BTC Arkade↔Lightning market in the registry's canonical card shape:
 * CAIP-19-shaped asset ids whose chain namespace is the corridor, Arkade on the
 * base side (`arkade:<net>/slip44:<n>` against `bolt11:<net>/slip44:<n>`).
 */
function isLightningCorridorMarket(market: unknown): boolean {
  const m = market as { base_asset?: unknown; quote_asset?: unknown } | undefined;
  const base = assetId(m?.base_asset);
  const quote = assetId(m?.quote_asset);
  return (
    typeof base === "string" &&
    typeof quote === "string" &&
    /^arkade:[a-z]+\/slip44:\d+$/.test(base) &&
    /^bolt11:[a-z]+\/slip44:\d+$/.test(quote)
  );
}

/** Exported for tests: parse the maker's signed card into limits. */
export function parseSolverCard(card: unknown, solverUrl: string): ArkadeIntentsCardState {
  const markets = (card as { markets?: unknown })?.markets;
  if (!Array.isArray(markets) || markets.length === 0) return { status: "paused", solverUrl };
  const market = markets.find(isLightningCorridorMarket) as Record<string, unknown> | undefined;
  if (!market) return { status: "paused", solverUrl };
  const send = {
    minSats: toSats(market.min_quote_amount),
    maxSats: toSats(market.max_quote_amount),
  };
  const receive = {
    minSats: toSats(market.min_base_amount),
    maxSats: toSats(market.max_base_amount),
  };
  return {
    status: "live",
    solverUrl,
    feeBps: toSats(market.fee_bps),
    ...(send.maxSats > 0 ? { send } : {}),
    ...(receive.maxSats > 0 ? { receive } : {}),
  };
}

async function fetchSolverCard(
  solverUrl: string,
  fetchImpl: typeof fetch,
): Promise<ArkadeIntentsCardState> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetchImpl(`${solverUrl}/v1/card`, { signal: controller.signal });
    if (response.status === 404) return { status: "paused", solverUrl };
    if (!response.ok) return { status: "unreachable", solverUrl };
    return parseSolverCard(await response.json(), solverUrl);
  } catch (error) {
    log.warn("[ArkadeIntents] Solver card unreachable:", error);
    return { status: "unreachable", solverUrl };
  } finally {
    clearTimeout(timer);
  }
}

type Bounds = { minSats: number; maxSats: number };
const widen = (all: (Bounds | undefined)[]): Bounds | undefined => {
  const present = all.filter((b): b is Bounds => b !== undefined);
  if (present.length === 0) return undefined;
  return {
    minSats: Math.min(...present.map((b) => b.minSats)),
    maxSats: Math.max(...present.map((b) => b.maxSats)),
  };
};

/**
 * Exported for tests. Several live cards make one indicative card: the
 * cheapest fee and the widest bounds any solver offers, since the swap goes
 * to whichever quotes best. Ark Labs serves no HTTP card, so with no
 * live card but a card-less solver in the set the answer is `unknown`
 * (the invoice request is the probe), not the HTTP solver's pause.
 */
export function mergeSolverCards(
  cards: ArkadeIntentsCardState[],
  hasNostrSolver: boolean,
): ArkadeIntentsCardState {
  const live = cards.filter(
    (card): card is Extract<ArkadeIntentsCardState, { status: "live" }> => card.status === "live",
  );
  if (live.length === 0)
    return hasNostrSolver || cards.length === 0 ? { status: "unknown" } : cards[0];
  const send = widen(live.map((card) => card.send));
  const receive = widen(live.map((card) => card.receive));
  return {
    status: "live",
    solverUrl: live[0].solverUrl,
    feeBps: Math.min(...live.map((card) => card.feeBps)),
    ...(send ? { send } : {}),
    ...(receive ? { receive } : {}),
  };
}

export async function getArkadeIntentsCard(
  fetchImpl: typeof fetch = fetch,
): Promise<ArkadeIntentsCardState> {
  const config = await getArkadeIntentsConfig();
  if (!config.enabled) return { status: "none" };
  const solvers = resolveSolvers(await currentArkadeNetwork(), config);
  if (solvers.length === 0) return { status: "none" };
  const cardUrl = (solver: ArkadeIntentsSolverSpec) =>
    solver.transport.kind === "http" ? solver.transport.url : solver.cardUrl;
  const urls = solvers.flatMap((solver) => cardUrl(solver) ?? []);
  const cards = await Promise.all(urls.map((url) => fetchSolverCard(url, fetchImpl)));
  return mergeSolverCards(
    cards,
    solvers.some((solver) => !cardUrl(solver)),
  );
}
