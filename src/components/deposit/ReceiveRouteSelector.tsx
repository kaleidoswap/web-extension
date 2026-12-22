import { useTranslation } from "react-i18next";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { BottomSheet, cn, Icon, type NetworkBadgeProps } from "kaleido-ui";

import {
  groupReceiveRoutesByAccount,
  groupReceiveRoutesByMethod,
  receiveMethodRowLabel,
  type ReceiveRoute,
} from "@/lib/transfers/route-resolver";
import { METHOD_META, type AccountId, type TransferMethod } from "@/lib/wallet/routing";
import { NetworkBadgeWrapper } from "@/components/shared/NetworkBadgeWrapper";

type Axis = "method" | "account";

/**
 * Per-account display names that only the screen knows. `ACCOUNT_META` has one
 * fixed title per account, but the RGB account is whichever Lightning node the
 * wallet is actually pointed at — ours, or a node the user runs — and calling
 * both "Lightning node" hides which one is about to receive the money.
 */
export type AccountTitleOverrides = Partial<Record<AccountId, string>>;

const METHOD_BADGE: Record<TransferMethod, NetworkBadgeProps["network"]> = {
  lightning: "LN",
  submarine_swap: "LN",
  maker_submarine: "LN",
  bitcoin_l1: "L1",
  boarding: "L1",
  spark: "Spark",
  arkade: "Arkade",
  // No bark badge in kaleido-ui yet — both Arks share the badge for now.
  bark: "Arkade",
  liquid: "Liquid",
  rgb_l1: "RGB-L1",
};

const ACCOUNT_BADGE: Record<AccountId, NetworkBadgeProps["network"]> = {
  RGB: "RGB-LN",
  RGB_L1: "RGB-L1",
  SPARK: "Spark",
  ARKADE: "Arkade",
  BARK: "Arkade",
  LIQUID: "Liquid",
};

function isSame(a: ReceiveRoute, b?: { account: AccountId; method: TransferMethod }): boolean {
  return b !== undefined && a.account === b.account && a.method === b.method;
}

/**
 * The line under a route that says what actually happens to the money, plus the
 * third-party disclosure when one is involved. Rendered both as the body of a
 * single-route group and inside each row of a multi-route one.
 */
function RouteConsequence({ route }: { route: ReceiveRoute }) {
  return (
    <>
      <p className="text-xxs leading-snug text-white/45">{route.destination}</p>
      {route.thirdParty && (
        <p className="mt-0.5 flex items-start gap-1 text-xxs leading-snug text-warning/70">
          <Icon name="swap_horiz" className="mt-[1px] flex-shrink-0 text-icon-xxs" />
          <span>Routed through {route.thirdParty}, a third-party swap service.</span>
        </p>
      )}
      {route.thirdPartyUnknown && (
        <p className="mt-0.5 flex items-start gap-1 text-xxs leading-snug text-warning/70">
          <Icon name="swap_horiz" className="mt-[1px] flex-shrink-0 text-icon-xxs" />
          <span>Solver unknown. May route through a third-party swap service.</span>
        </p>
      )}
    </>
  );
}

/** ETA and fee, the two facts a sender weighs before picking a rail. */
function RouteFacts({ eta, feeHint }: { eta: string; feeHint: string }) {
  return (
    <p className="text-xxs text-white/35">
      {eta} · {feeHint}
    </p>
  );
}

/**
 * Collapses an account group into the single row the account axis shows: the
 * route that carries the pick, and a plain list of the rails that come with it.
 *
 * The carried route is the account's recommended (native) rail, so the screen
 * below still resolves a concrete destination — the user just isn't asked for
 * it. `data-method` stays on the row for the same reason, which also keeps the
 * e2e page object's `[data-account][data-method]` selector working.
 */
function accountRow(group: ReturnType<typeof groupReceiveRoutesByAccount>[number]) {
  const carrier =
    group.routes.find((route) => route.enabled && route.recommended) ??
    group.routes.find((route) => route.enabled) ??
    group.routes[0];
  if (!carrier) return null;
  const usable = group.routes.filter((route) => route.enabled);
  const rails = (usable.length > 0 ? usable : group.routes).map(
    (route) => METHOD_META[route.method].label,
  );
  return { route: carrier, rails };
}

function RouteRow({
  route,
  badge,
  primary,
  secondary,
  selected,
  onSelect,
}: {
  route: ReceiveRoute;
  /** Shown instead of the radio when the row stands alone rather than in a group. */
  badge?: NetworkBadgeProps["network"];
  /** Row title — the counterpart of whichever axis the group is keyed on. */
  primary: string;
  secondary?: ReactNode;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      data-testid="receive-route-row"
      data-account={route.account}
      data-method={route.method}
      data-disabled={!route.enabled}
      disabled={!route.enabled}
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-all",
        route.enabled
          ? selected
            ? "bg-primary/10 ring-1 ring-primary/25"
            : "bg-white/3 hover:bg-white/6 active:scale-[0.99]"
          : "cursor-not-allowed bg-white/2 opacity-45",
      )}
    >
      <span className="mt-[1px] flex-shrink-0">
        {badge ? (
          <NetworkBadgeWrapper network={badge} size="sm" />
        ) : (
          <Icon
            name={selected ? "check_circle" : "radio_button_unchecked"}
            className={cn("text-icon-xs", selected ? "text-primary" : "text-white/25")}
          />
        )}
      </span>
      <span className="min-w-0 flex-1">
        {/* Title gets its own line: at popup width, pairing it with the
            eta/fee on one line truncated both. */}
        <span className="block text-xs font-bold text-white/85">{primary}</span>
        {route.enabled ? (
          <>
            <RouteConsequence route={route} />
            {secondary && <span className="block text-xxs text-white/30">{secondary}</span>}
          </>
        ) : (
          <span className="block text-xxs leading-snug text-warning/70">
            Unavailable — {route.disabledReason ?? "not supported"}
          </span>
        )}
      </span>
      {badge && selected && (
        <Icon name="check_circle" className="mt-0.5 shrink-0 text-icon-sm text-primary" />
      )}
    </button>
  );
}

function GroupCard({
  badge,
  title,
  subtitle,
  facts,
  expanded,
  enabled,
  disabledReason,
  onToggle,
  children,
}: {
  badge: NetworkBadgeProps["network"];
  title: string;
  subtitle: string;
  facts?: ReactNode;
  expanded: boolean;
  enabled: boolean;
  disabledReason?: string;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-xl transition-all",
        expanded ? "bg-primary/5 ring-1 ring-primary/30" : "bg-white/3 hover:bg-white/5",
        !enabled && "opacity-50",
      )}
    >
      <button
        type="button"
        data-testid="receive-route-group"
        data-expanded={expanded}
        aria-expanded={expanded}
        disabled={!enabled}
        onClick={onToggle}
        className={cn(
          "flex w-full items-center gap-2.5 px-3 py-2.5 text-left",
          enabled ? "active:scale-[0.99]" : "cursor-not-allowed",
        )}
      >
        <NetworkBadgeWrapper network={badge} size="sm" className="flex-shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-bold text-white/90">{title}</span>
          <span className="block truncate text-xs text-white/45">
            {enabled ? subtitle : (disabledReason ?? subtitle)}
          </span>
        </span>
        {enabled &&
          (expanded ? (
            <Icon name="check_circle" className="flex-shrink-0 text-icon-sm text-primary" />
          ) : (
            <Icon name="expand_more" className="flex-shrink-0 text-icon-sm text-white/30" />
          ))}
      </button>
      {expanded && (
        <div className="space-y-1.5 px-3 pb-3">
          {facts}
          {children}
        </div>
      )}
    </div>
  );
}

export interface ReceiveRouteSelectorProps {
  routes: ReceiveRoute[];
  selected?: { account: AccountId; method: TransferMethod };
  /**
   * `source` says whether the pick settled the choice. Expanding a group with
   * several rails commits to its first usable route ("group") so the screen is
   * never in a half-made state, but the user is still mid-comparison; picking a
   * row, or a group that only has one rail, is final ("route").
   *
   * "account" is also final, but says the user chose a destination and not a
   * rail: the route carries the account's native rail only so the screen can
   * resolve a destination, and the QR must stay on the unified URI covering
   * every rail rather than narrowing to that one.
   */
  onSelect: (route: ReceiveRoute, source: "group" | "route" | "account") => void;
  /** Display names for accounts whose title depends on runtime state. */
  accountTitles?: AccountTitleOverrides;
}

/**
 * One routing matrix, entered from either side.
 *
 * "By method" answers "how is the sender paying?" — which is how a sender
 * describes it ("I'll pay you over Lightning"), so it leads. "By account"
 * answers "top up this balance", for someone who already knows which balance
 * they're filling and shouldn't have to work backwards from a rail.
 *
 * Both tabs render the same `ReceiveRoute[]` from `resolveReceiveRoutes` — only
 * the grouping axis differs. Unavailable routes stay visible with their reason.
 */
export function ReceiveRouteSelector({
  routes,
  selected,
  onSelect,
  accountTitles,
}: ReceiveRouteSelectorProps) {
  const { t } = useTranslation();
  const [axis, setAxis] = useState<Axis>("method");

  const methodGroups = groupReceiveRoutesByMethod(routes);
  const accountGroups = groupReceiveRoutesByAccount(routes);

  // Picking a group header commits to that group by selecting its first usable
  // route, so the screen below always reflects an actual rail — never a
  // half-made choice the user then has to complete.
  //
  // `isSingleOffered` must come from the caller's *enabled-only* count, not
  // `groupRoutes.length` — a group can hold a disabled route (e.g. "no
  // Lightning node") alongside the one usable account, which made this look
  // like a multi-way choice ("group") and left the panel open after the tap.
  // The user then saw an unfinished-looking screen and the very next tap on
  // what still read "Change" actually closed an already-open panel instead of
  // opening it — reported as "pressing Change doesn't show my selection".
  const selectGroup = (groupRoutes: ReceiveRoute[], isSingleOffered: boolean) => {
    const next = groupRoutes.find((route) => route.enabled);
    if (next) onSelect(next, isSingleOffered ? "route" : "group");
  };

  return (
    <div className="space-y-3">
      <div className="flex rounded-full bg-white/5 p-0.5">
        {(
          [
            ["method", "By method"],
            ["account", "By account"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            data-testid={`receive-axis-${value}`}
            aria-pressed={axis === value}
            onClick={() => setAxis(value)}
            className={cn(
              "flex-1 rounded-full px-3 py-1.5 text-xxs font-bold uppercase tracking-widest transition-all",
              axis === value
                ? "bg-white/10 text-white"
                : "text-muted-foreground hover:text-white/70",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="space-y-2">
        {axis === "method"
          ? methodGroups.map((group) => {
              const expanded = group.routes.some((route) => isSame(route, selected));
              // Only destinations that can actually take the money. A rail the
              // wallet cannot serve is still named — as a disabled group, so the
              // sender's question gets an answer — but offering the individual
              // destination behind it advertises somewhere the coins can't go.
              const offered = group.routes.filter((route) => route.enabled);
              const single = offered.length === 1;
              if (single) {
                const route = offered[0];
                return (
                  <RouteRow
                    key={group.method}
                    route={route}
                    badge={METHOD_BADGE[group.method]}
                    primary={group.label}
                    secondary={<RouteFacts eta={route.eta} feeHint={route.feeHint} />}
                    selected={isSame(route, selected)}
                    onSelect={() => onSelect(route, "route")}
                  />
                );
              }
              return (
                <GroupCard
                  key={group.method}
                  badge={METHOD_BADGE[group.method]}
                  title={group.label}
                  subtitle={group.summary}
                  enabled={group.enabled}
                  disabledReason={group.routes.find((r) => r.disabledReason)?.disabledReason}
                  expanded={expanded}
                  onToggle={() => selectGroup(group.routes, single)}
                  facts={<RouteFacts eta={group.eta} feeHint={group.feeHint} />}
                >
                  {offered.map((route) => (
                    <RouteRow
                      key={`${route.account}-${route.method}`}
                      route={route}
                      badge={ACCOUNT_BADGE[route.account]}
                      primary={
                        receiveMethodRowLabel(route) ??
                        `${t("arkadeLive.intoPrefix")} ${accountTitle(accountGroups, route.account, accountTitles)}`
                      }
                      selected={isSame(route, selected)}
                      onSelect={() => onSelect(route, "route")}
                    />
                  ))}
                </GroupCard>
              );
            })
          : accountGroups.map((group) => {
              // One row, no rails. Picking a destination generates every rail
              // that destination can accept at once — the QR is a single URI
              // carrying all of them, and the rails are listed below it.
              const account = accountRow(group);
              if (!account) return null;
              const { route, rails } = account;
              return (
                <RouteRow
                  key={group.account}
                  route={route}
                  badge={ACCOUNT_BADGE[group.account]}
                  primary={accountTitle(accountGroups, group.account, accountTitles)}
                  secondary={rails.map((rail, index) => (
                    // One text node per rail so each label localises.
                    <Fragment key={rail}>
                      {index > 0 && " · "}
                      <span>{rail}</span>
                    </Fragment>
                  ))}
                  selected={selected?.account === group.account}
                  onSelect={() => onSelect(route, "account")}
                />
              );
            })}
      </div>
    </div>
  );
}

function accountTitle(
  groups: ReturnType<typeof groupReceiveRoutesByAccount>,
  account: AccountId,
  overrides?: AccountTitleOverrides,
): string {
  return (
    overrides?.[account] ?? groups.find((group) => group.account === account)?.title ?? account
  );
}

/**
 * The selector, folded behind a one-line summary of the current rail.
 *
 * A receive screen's primary artifact is the QR; in a 360×600 popup an
 * always-open matrix would push it below the fold, and expanding it in place
 * shoved the QR and amount field around. The summary keeps the active choice —
 * and its consequence — permanently visible, and opens the full two-axis picker
 * in a bottom sheet over the screen, which leaves the layout underneath still.
 */
export function ReceiveRoutePicker({
  routes,
  selected,
  onSelect,
  accountTitles,
}: {
  routes: ReceiveRoute[];
  selected?: { account: AccountId; method: TransferMethod };
  onSelect: (route: ReceiveRoute, source: "group" | "route" | "account") => void;
  accountTitles?: AccountTitleOverrides;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const active = routes.find((route) => isSame(route, selected));
  const accountGroups = groupReceiveRoutesByAccount(routes);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <>
      <button
        type="button"
        data-testid="receive-route-summary"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="group flex w-full items-center gap-3 rounded-2xl bg-white/4 px-3 py-2.5 text-left ring-1 ring-white/8 transition-all hover:bg-white/6 hover:ring-white/15 active:scale-[0.99]"
      >
        {active ? (
          <NetworkBadgeWrapper
            network={METHOD_BADGE[active.method]}
            size="sm"
            className="flex-shrink-0"
          />
        ) : (
          <span className="flex size-6 flex-shrink-0 items-center justify-center rounded-full bg-white/8">
            <Icon name="call_received" className="text-icon-xs text-white/60" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block text-xxs font-bold uppercase tracking-widest text-white/40">
            {t("rgbUx.receiveMethodLabel")}
          </span>
          <span className="mt-0.5 block truncate text-xs font-bold text-white/95">
            {active ? active.label : "Choose how to receive"}
          </span>
          <span className="block truncate text-xxs text-white/55">
            {active
              ? t("rgbUx.landsInAccount", {
                  account: accountTitle(accountGroups, active.account, accountTitles),
                })
              : "Pick a payment method or an account"}
          </span>
        </span>
        <span className="flex flex-shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xxs font-bold uppercase tracking-widest text-primary transition-colors group-hover:bg-primary/15">
          <Icon name="tune" className="text-icon-xs" />
          Change
        </span>
      </button>

      <BottomSheet
        open={open}
        onClose={() => setOpen(false)}
        title="How do you want to receive?"
        icon={<Icon name="tune" className="text-icon-sm text-primary" />}
        className="z-[var(--z-modal)]"
        actions={[{ label: "Done", variant: "outline", onClick: () => setOpen(false) }]}
      >
        <div
          role="dialog"
          aria-label="How do you want to receive?"
          data-testid="receive-route-sheet"
        >
          <ReceiveRouteSelector
            routes={routes}
            selected={selected}
            accountTitles={accountTitles}
            onSelect={(route, source) => {
              onSelect(route, source);
              // Close only once the choice is settled — opening a multi-rail
              // group must leave the sheet up to compare them.
              if (source === "route" || source === "account") setOpen(false);
            }}
          />
        </div>
      </BottomSheet>
    </>
  );
}
