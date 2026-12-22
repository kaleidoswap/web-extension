import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { log } from "@/lib/log";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  NostrConsentView,
  NwcConnectionView,
  OriginPermissionView,
  SpendingAllowanceView,
  WebAppPermissionsResponse,
} from "@/lib/runtime/background-api-protocol";
import { nostrKindShort } from "@/protocols/nostr/event-kinds";
import { useWalletStore } from "@/store/wallet-store";
import {
  Button,
  DisclosureCard,
  Icon,
  InfoPanel,
  LightningNetworkIcon,
  OptionSelector,
  Input,
  Label,
  PageHeader,
  ScrollArea,
  SwitchRow,
  type SwitchRowProps,
  ToneBadge,
  useToast,
} from "kaleido-ui";
import { confirmAction } from "@/lib/confirm-action";
import { SiteWalletSelector } from "@/components/settings/SiteWalletSelector";
import {
  getNip46ConnectedApps,
  isNip46Scope,
  type Nip46ConnectedAppView,
} from "@/components/settings/nip46-helpers";
import {
  activeTempBlock,
  consentWithoutTempBlock,
  consentWithPatch,
  hasRoutineSigning,
  routineSigningConsent,
} from "@/components/settings/nostr-consent-helpers";

/** Budget renewal periods (Alby parity): the allowance window the cap resets on. */
const BUDGET_PERIODS = [
  { id: String(24 * 3_600_000), label: "Daily" },
  { id: String(7 * 24 * 3_600_000), label: "Weekly" },
  { id: String(30 * 24 * 3_600_000), label: "Monthly" },
] as const;
const DEFAULT_PERIOD_MS = 24 * 3_600_000;

const BTC_ASSET_ID = "BTC";
const NWC_SCOPE_PREFIX = "nwc:";

/** Mirrors the background's GRANTABLE_CAPABILITIES display surface. */
const GRANTABLE_CAPABILITIES = [
  "readWallet",
  "makeInvoice",
  "sendPayment",
  "signMessage",
  "signPsbt",
  "sendBitcoin",
  "trade",
  "nostr",
] as const;

/** Payment capabilities that spend funds — gate the spending-limit section. */
const SPEND_CAPABILITIES = ["sendPayment", "sendBitcoin"] as const;

const KNOWN_NOSTR_CLIENTS: Record<string, string> = {
  "primal.net": "Primal",
  "snort.social": "Snort",
  "coracle.social": "Coracle",
  "ditto.pub": "Ditto",
  "iris.to": "Iris",
  "yakihonne.com": "YakiHonne",
  "highlighter.com": "Highlighter",
  "habla.news": "Habla",
};

/** The encrypt/decrypt operations a user can allow or block individually. */
const NOSTR_OP_KEYS = ["nip04Encrypt", "nip04Decrypt", "nip44Encrypt", "nip44Decrypt"] as const;

type NostrConsentKey = (typeof NOSTR_OP_KEYS)[number];

/** Phrased exactly like the allow switch rows so blocked rows read the same. */
const NOSTR_OP_LABELS: Record<string, string> = {
  nip04Encrypt: "Encrypt messages to peers (legacy)",
  nip04Decrypt: "Decrypt messages from peers (legacy)",
  nip44Encrypt: "Encrypt messages to peers",
  nip44Decrypt: "Decrypt messages from peers",
};

function hostnameFromOrigin(origin: string): string {
  try {
    return new URL(origin).hostname.replace(/^www\./, "");
  } catch {
    return origin;
  }
}

function clientNameForOrigin(origin: string): string {
  const hostname = hostnameFromOrigin(origin);
  return KNOWN_NOSTR_CLIENTS[hostname] ?? hostname;
}

function shortKey(key: string, head = 8, tail = 6): string {
  if (key.length <= head + tail + 3) return key;
  return `${key.slice(0, head)}...${key.slice(-tail)}`;
}

function isNwcScope(origin: string): boolean {
  return origin === "NWC" || origin.startsWith(NWC_SCOPE_PREFIX);
}

function nwcDisplayName(connection: NwcConnectionView, unnamedLabel: string): string {
  if (connection.label) return connection.label;
  if (connection.attributedOrigin) return clientNameForOrigin(connection.attributedOrigin);
  return unnamedLabel;
}

/** True when `capability` is in `perm`'s granted list. */
function hasCapability(perm: OriginPermissionView, capability: string): boolean {
  return Array.isArray(perm.methods) && perm.methods.includes(capability);
}

function hasNostrCapability(perm: OriginPermissionView): boolean {
  return hasCapability(perm, "nostr");
}

/** Whether this origin can move funds — decides if the spending-limit UI shows. */
function canSpend(perm: OriginPermissionView): boolean {
  return SPEND_CAPABILITIES.some((capability) => hasCapability(perm, capability));
}

function assetLabel(assetId: string): string {
  return assetId === BTC_ASSET_ID ? "Bitcoin (sats)" : `${assetId.slice(0, 8)}…`;
}

/**
 * "Elevated" = holds a scope that can move on-chain funds, blind-sign a
 * transaction, or fully trusts Nostr (sign anything). We surface an amber cue
 * for these so the highest-power grants are never invisible.
 */
function isElevated(perm: OriginPermissionView): boolean {
  return (
    hasCapability(perm, "sendBitcoin") ||
    hasCapability(perm, "signPsbt") ||
    perm.nostrConsent?.all === true
  );
}

function allowanceRemaining(allowance: SpendingAllowanceView): number {
  return Math.max(0, allowance.limit - allowanceSpent(allowance));
}

function allowancePercent(allowance: SpendingAllowanceView): number {
  if (allowance.limit <= 0) return 0;
  return Math.min(100, Math.round((allowanceSpent(allowance) / allowance.limit) * 100));
}

/** A rolling window resets `spent` to 0 once elapsed — reflect that in the UI. */
function allowanceExpired(allowance: SpendingAllowanceView): boolean {
  return Date.now() - allowance.windowStart >= allowance.windowMs;
}

function allowanceSpent(allowance: SpendingAllowanceView): number {
  return allowanceExpired(allowance) ? 0 : allowance.spent;
}

function formatResetsIn(allowance: SpendingAllowanceView): string {
  if (allowanceExpired(allowance)) return "resets now";
  const ms = allowance.windowStart + allowance.windowMs - Date.now();
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  if (days >= 1) return `resets in ${days}d ${hours}h`;
  return hours >= 1 ? `resets in ${hours}h ${minutes}m` : `resets in ${minutes}m`;
}

function formatRelativeTime(ts?: number): string {
  if (!ts) return "No recent attempts";
  const minutes = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (minutes < 1) return "Attempted just now";
  if (minutes < 60) return `Attempted ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Attempted ${hours}h ago`;
  return `Attempted ${Math.floor(hours / 24)}d ago`;
}

/** The consent's temporary grant, or undefined once it has expired. */
function activeTempGrant(consent: NostrConsentView): NostrConsentView["temp"] | undefined {
  return consent.temp && consent.temp.expiresAt > Date.now() ? consent.temp : undefined;
}

/** "42m" or "1h 5m" until `expiresAt`. */
function formatRemaining(expiresAt: number): string {
  const minutes = Math.max(1, Math.ceil((expiresAt - Date.now()) / 60_000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
}

/** "Temporary: kind 1 note, Decrypt… · expires in 42m" for a live temp grant. */
function formatTempGrant(temp: NonNullable<NostrConsentView["temp"]>): string {
  const names = [
    ...(temp.signKinds ?? []).map(nostrKindShort),
    ...(temp.ops ?? []).map((op) => NOSTR_OP_LABELS[op] ?? op),
  ].join(", ");
  return `Temporary: ${names} · expires in ${formatRemaining(temp.expiresAt)}`;
}

/** Went through the Nostr connect prompt, or is a Nostr-only (bunker) record. */
function isNostrConnected(perm: OriginPermissionView): boolean {
  return (
    perm.nostrConsent !== undefined ||
    (Array.isArray(perm.methods) && perm.methods.length === 1 && perm.methods[0] === "nostr")
  );
}

function nostrConsent(perm: OriginPermissionView): NostrConsentView {
  return perm.nostrConsent ?? {};
}

export function ConnectedSites() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const unnamedNwc = t("connectedNwc.unnamed");
  const goBack = useWalletStore((state) => state.goBack);
  const [data, setData] = useState<WebAppPermissionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [expandedOrigin, setExpandedOrigin] = useState<string | null>(null);
  // "Granular permissions" disclosure inside the expanded card — collapsed by
  // default so casual users see only the budget and the coarse trust switches.
  const [granularOpen, setGranularOpen] = useState(false);
  const [blockInput, setBlockInput] = useState("");
  // Draft BTC spending budget being edited, keyed by origin.
  const [allowanceDraft, setAllowanceDraft] = useState<{
    origin: string;
    value: string;
    windowMs: number;
  } | null>(null);
  const [nwcDraft, setNwcDraft] = useState<{
    pubkey: string;
    label: string;
    attributedOrigin: string;
  } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await backgroundApi.getWebAppPermissions();
      setData(result);
    } catch (err) {
      log.error("Failed to load dApp permissions:", err);
      toast({
        title: "Failed to load",
        description: (err as Error).message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Every approved origin — a pure payment dApp (no Nostr) must appear here too
  // so its spending limit and capabilities are manageable.
  const connectedApps = useMemo(
    () =>
      (data?.approved ?? [])
        .filter((permission) => !isNwcScope(permission.origin) && !isNip46Scope(permission.origin))
        .slice()
        .sort((a, b) => clientNameForOrigin(a.origin).localeCompare(clientNameForOrigin(b.origin))),
    [data],
  );

  // One row per site: a site can be held back on more than one connect prompt.
  const connectBackoffs = useMemo(() => {
    const bySite = new Map<string, NonNullable<WebAppPermissionsResponse["connectBackoffs"]>>();
    for (const backoff of data?.connectBackoffs ?? []) {
      bySite.set(backoff.origin, [...(bySite.get(backoff.origin) ?? []), backoff]);
    }
    return [...bySite.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [data]);

  const nip46Connections = useMemo(() => getNip46ConnectedApps(data?.approved ?? []), [data]);

  const permissionByOrigin = useMemo(() => {
    const map = new Map<string, OriginPermissionView>();
    for (const permission of data?.approved ?? []) map.set(permission.origin, permission);
    return map;
  }, [data]);

  const nwcConnections = useMemo(
    () =>
      (data?.nwcConnections ?? [])
        .slice()
        .sort((a, b) => nwcDisplayName(a, unnamedNwc).localeCompare(nwcDisplayName(b, unnamedNwc))),
    [data, unnamedNwc],
  );

  const guarded = async (key: string, fn: () => Promise<unknown>, success: string) => {
    if (pending) return;
    setPending(key);
    try {
      await fn();
      await refresh();
      toast({ title: success });
    } catch (err) {
      toast({
        title: "Action failed",
        description: (err as Error).message,
        variant: "destructive",
      });
    } finally {
      setPending(null);
    }
  };

  const handleRevoke = async (origin: string) => {
    if (
      !(await confirmAction(`Disconnect ${origin}? It loses its permissions and spending limit.`))
    ) {
      return;
    }
    await guarded(
      `revoke:${origin}`,
      () => backgroundApi.revokeWebAppOrigin(origin),
      "App disconnected",
    );
  };

  const handleBlock = (origin: string) =>
    guarded(`block:${origin}`, () => backgroundApi.blockWebAppOrigin(origin), "Site blocked");

  const handleUnblock = (origin: string) =>
    guarded(`unblock:${origin}`, () => backgroundApi.unblockWebAppOrigin(origin), "Site unblocked");

  const handleClearBackoff = (origin: string) =>
    guarded(
      `backoff:${origin}`,
      () => backgroundApi.clearConnectBackoff(origin),
      t("connectBackoff.cleared", { site: origin }),
    );

  // Sever every connection at once. Mirrors MetaMask/Phantom "Disconnect all" —
  // and because revoke deletes the whole origin record, spending authority and
  // Nostr consent go with it (no dangling grants).
  const handleDisconnectAll = async () => {
    const apps = connectedApps;
    if (apps.length === 0) return;
    if (
      !(await confirmAction(
        `Disconnect all ${apps.length} app(s)? This revokes every permission and spending limit. Apps can reconnect and ask again.`,
      ))
    ) {
      return;
    }
    void guarded(
      "disconnect-all",
      async () => {
        for (const app of apps) await backgroundApi.revokeWebAppOrigin(app.origin);
      },
      "All apps disconnected",
    );
  };

  const handleSaveNwcConnection = (connection: NwcConnectionView) => {
    if (nwcDraft?.pubkey !== connection.pubkey) return;
    const attributedOrigin = nwcDraft.attributedOrigin || null;
    void guarded(
      `nwc:${connection.pubkey}`,
      async () => {
        await backgroundApi.nwcUpdateConnection({
          pubkey: connection.pubkey,
          label: nwcDraft.label,
          attributedOrigin,
        });
        setNwcDraft(null);
      },
      "NWC connection updated",
    );
  };

  const handleBlockNew = () => {
    const origin = blockInput.trim();
    if (!origin) return;
    void guarded(
      `block:${origin}`,
      async () => {
        await backgroundApi.blockWebAppOrigin(origin);
        setBlockInput("");
      },
      "Site blocked",
    );
  };

  // Grant/revoke a single capability. Materialises an explicit allowlist from
  // full access (undefined) the first time one is turned off, so revoking one
  // ability doesn't silently drop the rest.
  const handleToggleCapability = (
    perm: OriginPermissionView,
    capability: (typeof GRANTABLE_CAPABILITIES)[number],
    enable: boolean,
  ) => {
    const current = Array.isArray(perm.methods) ? perm.methods : [...GRANTABLE_CAPABILITIES];
    const next = enable
      ? [...new Set([...current, capability])]
      : current.filter((entry) => entry !== capability);

    const label = t(`confirmation.capabilities.${capability}.label`);
    return guarded(
      `methods:${perm.origin}`,
      () => backgroundApi.setWebAppMethods(perm.origin, next),
      enable ? t("toasts.capabilityGranted", { label }) : t("toasts.capabilityRevoked", { label }),
    );
  };

  const handleSaveAllowance = (origin: string) => {
    if (allowanceDraft?.origin !== origin) return;
    const limit = Number(allowanceDraft.value);
    if (!Number.isFinite(limit) || limit < 0) {
      toast({
        title: "Invalid amount",
        description: "Enter 0 or more sats.",
        variant: "destructive",
      });
      return;
    }
    void guarded(
      `allowance:${origin}`,
      async () => {
        await backgroundApi.setSpendingAllowance({
          origin,
          assetId: BTC_ASSET_ID,
          limit,
          windowMs: allowanceDraft.windowMs,
        });
        setAllowanceDraft(null);
      },
      limit > 0 ? "Budget set" : "Budget removed",
    );
  };

  const handleRemoveAllowance = (origin: string, assetId: string) =>
    guarded(
      `allowance:${origin}`,
      () => backgroundApi.setSpendingAllowance({ origin, assetId, limit: 0 }),
      "Limit removed",
    );

  // Off removes only the kinds the switch added; other per-kind grants stay.
  const handleToggleRoutineSigning = (perm: OriginPermissionView, enabled: boolean) => {
    const next = routineSigningConsent(nostrConsent(perm), enabled);

    return guarded(
      `nostr:${perm.origin}`,
      () => backgroundApi.setNostrConsent(perm.origin, next),
      enabled ? "Routine signing allowed" : "Routine signing will ask",
    );
  };

  const handleToggleConsentField = (
    perm: OriginPermissionView,
    field: NostrConsentKey,
    enabled: boolean,
  ) => {
    const next = consentWithPatch({ ...nostrConsent(perm), all: false }, { [field]: enabled });
    return guarded(
      `nostr:${perm.origin}`,
      () => backgroundApi.setNostrConsent(perm.origin, next),
      enabled ? "Permission allowed" : "Permission will ask",
    );
  };

  // Revoke a single granted sign kind (chip ✕) — that kind prompts again.
  const handleRemoveSignKind = (perm: OriginPermissionView, kind: number) => {
    const consent = nostrConsent(perm);
    const next = consentWithPatch(consent, {
      signKinds: (consent.signKinds ?? []).filter((entry) => entry !== kind),
    });
    return guarded(
      `nostr:${perm.origin}`,
      () => backgroundApi.setNostrConsent(perm.origin, next),
      t("toasts.signKindWillAsk", { kind: nostrKindShort(kind) }),
    );
  };

  // Lift a standing "always reject" on one sign kind — it prompts again.
  const handleUnblockSignKind = (perm: OriginPermissionView, kind: number) => {
    const consent = nostrConsent(perm);
    const next = consentWithPatch(consent, {
      blockedSignKinds: (consent.blockedSignKinds ?? []).filter((entry) => entry !== kind),
    });
    return guarded(
      `nostr:${perm.origin}`,
      () => backgroundApi.setNostrConsent(perm.origin, next),
      t("toasts.signKindWillAskAgain", { kind: nostrKindShort(kind) }),
    );
  };

  // Raw Schnorr signing is off unless turned on here; each request still asks.
  const handleToggleSchnorr = (perm: OriginPermissionView, enabled: boolean) => {
    const next = consentWithPatch(nostrConsent(perm), { schnorr: enabled });
    return guarded(
      `nostr:${perm.origin}`,
      () => backgroundApi.setNostrConsent(perm.origin, next),
      enabled ? "Permission allowed" : "Permission turned off",
    );
  };

  // Lift a "reject for 1 hour" before it expires — it prompts again.
  const handleClearTempBlock = (
    perm: OriginPermissionView,
    entry: { kind: number } | { op: string },
  ) => {
    const next = consentWithoutTempBlock(nostrConsent(perm), entry);
    return guarded(
      `nostr:${perm.origin}`,
      () => backgroundApi.setNostrConsent(perm.origin, next),
      "Will ask again",
    );
  };

  // Lift a standing "always reject" on an encrypt/decrypt op — it prompts again.
  const handleUnblockOp = (perm: OriginPermissionView, op: NostrConsentKey) => {
    const consent = nostrConsent(perm);
    const nextOps = { ...consent.blockedOps };
    delete nextOps[op];
    const next = consentWithPatch(consent, { blockedOps: nextOps });
    return guarded(
      `nostr:${perm.origin}`,
      () => backgroundApi.setNostrConsent(perm.origin, next),
      "Will ask again",
    );
  };

  // Canonical toggle row from kaleido-ui — keeps every permission row on the
  // shared borderless shape.
  const renderSwitchRow = (params: SwitchRowProps) => <SwitchRow {...params} />;

  /**
   * Budget at a glance on the collapsed card — the one thing worth seeing
   * without expanding: how much silent-spend headroom the app has left.
   */
  const renderBudgetIndicator = (perm: OriginPermissionView) => {
    if (!canSpend(perm)) return null;
    const btc = perm.allowances?.[BTC_ASSET_ID];
    if (!btc || btc.limit <= 0) {
      return (
        <p className="mt-2 text-xs text-muted-foreground">
          No spending budget — every payment asks
        </p>
      );
    }
    return (
      <div className="mt-2 space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${allowancePercent(btc)}%` }}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {allowanceRemaining(btc).toLocaleString()} of {btc.limit.toLocaleString()} sats left ·{" "}
          {formatResetsIn(btc)}
        </p>
      </div>
    );
  };

  const renderSpendingLimit = (perm: OriginPermissionView) => {
    const editing = allowanceDraft?.origin === perm.origin;
    const btc = perm.allowances?.[BTC_ASSET_ID];
    const busy = pending === `allowance:${perm.origin}`;
    const period = BUDGET_PERIODS.find((entry) => entry.id === String(btc?.windowMs))?.label;
    // Rare non-BTC (RGB asset) allowances still need a remove affordance.
    const otherAllowances = Object.values(perm.allowances ?? {}).filter(
      (allowance) => allowance.assetId !== BTC_ASSET_ID,
    );
    const startEditing = () =>
      setAllowanceDraft({
        origin: perm.origin,
        value: btc ? String(btc.limit) : "",
        windowMs: btc?.windowMs ?? DEFAULT_PERIOD_MS,
      });
    return (
      <div className="space-y-2">
        <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Spending budget
        </p>
        {editing ? (
          <div className="space-y-2 px-1">
            <OptionSelector
              compact
              label="Renews"
              value={String(allowanceDraft.windowMs)}
              options={[...BUDGET_PERIODS]}
              onChange={(id) => setAllowanceDraft({ ...allowanceDraft, windowMs: Number(id) })}
            />
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={0}
                inputMode="numeric"
                value={allowanceDraft.value}
                onChange={(e) => setAllowanceDraft({ ...allowanceDraft, value: e.target.value })}
                placeholder="Sats (0 = remove)"
                className="flex-1"
              />
              <Button size="sm" onClick={() => handleSaveAllowance(perm.origin)} disabled={busy}>
                Save
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setAllowanceDraft(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : btc && btc.limit > 0 ? (
          <div className="flex items-center justify-between gap-2 px-1">
            <p className="text-sm text-foreground">
              {btc.limit.toLocaleString()} sats · {period ?? "Custom"}
            </p>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={startEditing} disabled={busy}>
                Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleRemoveAllowance(perm.origin, BTC_ASSET_ID)}
                disabled={busy}
              >
                Remove
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 px-1">
            <p className="min-w-0 text-xs leading-snug text-muted-foreground">
              Auto-approve payments and zaps up to a cap; over it, one confirm per payment.
            </p>
            <Button variant="ghost" size="sm" onClick={startEditing} disabled={busy}>
              Set budget
            </Button>
          </div>
        )}
        {otherAllowances.map((allowance) => (
          <div key={allowance.assetId} className="flex items-center justify-between gap-2 px-1">
            <p className="min-w-0 truncate text-sm text-foreground">
              {assetLabel(allowance.assetId)} · {allowance.limit.toLocaleString()}
            </p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleRemoveAllowance(perm.origin, allowance.assetId)}
              disabled={busy}
            >
              Remove
            </Button>
          </div>
        ))}
      </div>
    );
  };

  const renderConnectedApp = (perm: OriginPermissionView) => {
    const expanded = expandedOrigin === perm.origin;
    const consent = nostrConsent(perm);
    const trusted = consent.all === true;
    const grantedKinds = consent.signKinds ?? [];
    const blockedKinds = consent.blockedSignKinds ?? [];
    const blockedOps = NOSTR_OP_KEYS.filter((op) => consent.blockedOps?.[op] === true);
    const temp = activeTempGrant(consent);
    const tempBlock = activeTempBlock(consent);
    const permissionPending =
      pending === `nostr:${perm.origin}` || pending === `methods:${perm.origin}`;

    return (
      <div key={perm.origin} className="rounded-2xl bg-card p-4">
        <button
          type="button"
          className="flex w-full items-center gap-3 text-left"
          onClick={() => {
            setExpandedOrigin(expanded ? null : perm.origin);
            setGranularOpen(false);
          }}
          aria-expanded={expanded}
        >
          {isNostrConnected(perm) ? (
            <img src="/icons/nostr-icon.svg" alt="" className="size-5 shrink-0 object-contain" />
          ) : (
            <Icon name="link" className="text-icon-sm shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-body font-bold text-foreground">
              {clientNameForOrigin(perm.origin)}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {hostnameFromOrigin(perm.origin)}
            </p>
          </div>
          {isElevated(perm) && <ToneBadge tone="warning">Elevated</ToneBadge>}
          <Icon
            name="expand_more"
            className={`text-icon-sm shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`}
          />
        </button>

        {/* Budget headroom stays visible on the collapsed card. */}
        {renderBudgetIndicator(perm)}

        {expanded && (
          <div className="mt-4 space-y-4 pt-1">
            {/* Budget controls lead — the setting people actually come here for. */}
            {canSpend(perm) && renderSpendingLimit(perm)}

            {/* Coarse Nostr permission — the switch most users need. */}
            {hasNostrCapability(perm) && (
              <div className="space-y-2">
                <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Nostr signing
                </p>
                {trusted && (
                  <InfoPanel tone="warning">
                    This site has a legacy full-trust grant. Change routine signing below to replace
                    it with scoped permissions.
                  </InfoPanel>
                )}
                {renderSwitchRow({
                  label: "Routine event signing",
                  description:
                    "Auto-approve common social events; unusual event kinds still prompt.",
                  checked: hasRoutineSigning(consent),
                  disabled: permissionPending,
                  onCheckedChange: (checked) => handleToggleRoutineSigning(perm, checked),
                })}
              </div>
            )}

            {/* Everything fine-grained hides behind one disclosure so the
                default view stays simple: per-capability switches, encrypt/
                decrypt consent, per-kind grants and standing denials. */}
            <DisclosureCard
              title="Granular permissions"
              open={granularOpen}
              onOpenChange={setGranularOpen}
              contentClassName="space-y-4 py-1"
            >
              {/* Capabilities — what this app may request. Turn one off to
                  revoke just that ability (others stay). */}
              <div className="space-y-2">
                <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Capabilities
                </p>
                {GRANTABLE_CAPABILITIES.map((capability) =>
                  renderSwitchRow({
                    label: t(`confirmation.capabilities.${capability}.label`),
                    description: t(`confirmation.capabilities.${capability}.desc`),
                    checked: hasCapability(perm, capability),
                    disabled: permissionPending,
                    onCheckedChange: (checked) => handleToggleCapability(perm, capability, checked),
                  }),
                )}
              </div>

              {hasNostrCapability(perm) && (
                <div className="space-y-2">
                  <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Nostr messages
                  </p>
                  {renderSwitchRow({
                    label: "Encrypt messages to peers (legacy)",
                    description: "Write encrypted DMs in the older NIP-04 format without asking.",
                    checked: trusted || consent.nip04Encrypt === true,
                    disabled: trusted || permissionPending,
                    onCheckedChange: (checked) =>
                      handleToggleConsentField(perm, "nip04Encrypt", checked),
                  })}
                  {renderSwitchRow({
                    label: "Decrypt messages from peers (legacy)",
                    description: "Reveals your private NIP-04 messages to this app without asking.",
                    checked: trusted || consent.nip04Decrypt === true,
                    disabled: trusted || permissionPending,
                    onCheckedChange: (checked) =>
                      handleToggleConsentField(perm, "nip04Decrypt", checked),
                  })}
                  {renderSwitchRow({
                    label: "Encrypt messages to peers",
                    description: "Write encrypted DMs in the modern NIP-44 format without asking.",
                    checked: trusted || consent.nip44Encrypt === true,
                    disabled: trusted || permissionPending,
                    onCheckedChange: (checked) =>
                      handleToggleConsentField(perm, "nip44Encrypt", checked),
                  })}
                  {renderSwitchRow({
                    label: "Decrypt messages from peers",
                    description: "Reveals your private NIP-44 messages to this app without asking.",
                    checked: trusted || consent.nip44Decrypt === true,
                    disabled: trusted || permissionPending,
                    onCheckedChange: (checked) =>
                      handleToggleConsentField(perm, "nip44Decrypt", checked),
                  })}
                  {renderSwitchRow({
                    label: "Raw Schnorr signatures",
                    description:
                      "Let this app request signatures over raw hashes. Each request still asks you.",
                    checked: consent.schnorr === true,
                    disabled: permissionPending,
                    onCheckedChange: (checked) => handleToggleSchnorr(perm, checked),
                  })}

                  {/* Granted kinds — one removable chip per auto-approved event
                      kind. Legacy all-consent grants hide these until replaced. */}
                  {!trusted && grantedKinds.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 px-1 pt-1">
                      {grantedKinds.map((kind) => (
                        <span
                          key={kind}
                          className="flex items-center gap-1 rounded-full bg-muted/40 px-2 py-0.5 text-xs text-foreground"
                        >
                          {nostrKindShort(kind)}
                          <button
                            type="button"
                            aria-label={`Stop auto-approving ${nostrKindShort(kind)}`}
                            className="text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                            disabled={permissionPending}
                            onClick={() => handleRemoveSignKind(perm, kind)}
                          >
                            ✕
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Standing denials — requests silently rejected without a
                      prompt; "Ask again" lifts the block. */}
                  {(blockedKinds.length > 0 || blockedOps.length > 0) && (
                    <div className="space-y-2 pt-2">
                      <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Always rejected
                      </p>
                      {blockedKinds.map((kind) => (
                        <div
                          key={`kind-${kind}`}
                          className="flex items-center justify-between gap-2 px-1"
                        >
                          <p className="min-w-0 truncate text-sm text-foreground">
                            {nostrKindShort(kind)}
                          </p>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={permissionPending}
                            onClick={() => handleUnblockSignKind(perm, kind)}
                          >
                            Ask again
                          </Button>
                        </div>
                      ))}
                      {blockedOps.map((op) => (
                        <div key={op} className="flex items-center justify-between gap-2 px-1">
                          <p className="min-w-0 truncate text-sm text-foreground">
                            {NOSTR_OP_LABELS[op]}
                          </p>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={permissionPending}
                            onClick={() => handleUnblockOp(perm, op)}
                          >
                            Ask again
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* "Reject for 1 hour" decisions — auto-rejected until they
                      expire; "Ask again" lifts one early. */}
                  {tempBlock && (
                    <div className="space-y-2 pt-2">
                      <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Temporarily rejected
                      </p>
                      {[
                        ...(tempBlock.signKinds ?? []).map((kind) => ({
                          key: `kind-${kind}`,
                          name: nostrKindShort(kind),
                          entry: { kind },
                        })),
                        ...(tempBlock.ops ?? []).map((op) => ({
                          key: op,
                          name: NOSTR_OP_LABELS[op] ?? op,
                          entry: { op },
                        })),
                      ].map(({ key, name, entry }) => (
                        <div key={key} className="flex items-center justify-between gap-2 px-1">
                          <p className="min-w-0 truncate text-sm text-foreground">
                            {name} · {formatRemaining(tempBlock.expiresAt)}
                          </p>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={permissionPending}
                            onClick={() => handleClearTempBlock(perm, entry)}
                          >
                            Ask again
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Live temporary grant, if any — auto-expires on its own. */}
                  {temp && (
                    <p className="px-1 text-xs text-muted-foreground">{formatTempGrant(temp)}</p>
                  )}
                </div>
              )}
            </DisclosureCard>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleRevoke(perm.origin)}
                disabled={pending === `revoke:${perm.origin}`}
              >
                Revoke
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => handleBlock(perm.origin)}
                disabled={pending === `block:${perm.origin}`}
              >
                Block
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderNip46Connection = (connection: Nip46ConnectedAppView) => (
    <div key={connection.origin} data-testid="nip46-connection" className="rounded-2xl bg-card p-4">
      <div className="flex items-center gap-3">
        <Icon name="key" className="text-icon-sm shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-bold text-foreground">Nostr Connect client</p>
          <p className="truncate text-xs text-muted-foreground">
            Connected {new Date(connection.approvedAt).toLocaleString()}
          </p>
        </div>
        <ToneBadge tone="primary">NIP-46</ToneBadge>
      </div>
      <div className="mt-3 border-t border-border pt-3">
        <p className="truncate font-mono text-xs text-muted-foreground">
          {shortKey(connection.clientPubkey)}
        </p>
      </div>
    </div>
  );

  const renderNwcConnection = (connection: NwcConnectionView) => {
    const expanded = expandedOrigin === `nwc:${connection.pubkey}`;
    const scopePermission = permissionByOrigin.get(connection.permissionScope);
    const standalonePermission = permissionByOrigin.get(
      `${NWC_SCOPE_PREFIX}${connection.clientPubkey}`,
    );
    const permission =
      scopePermission ??
      standalonePermission ??
      ({
        origin: connection.permissionScope,
        approvedAt: connection.connectedAt,
        methods: ["sendPayment", "makeInvoice", "signMessage"],
      } satisfies OriginPermissionView);
    const editing = nwcDraft?.pubkey === connection.pubkey;
    const busy = pending === `nwc:${connection.pubkey}`;
    const browserOrigins = connectedApps.map((app) => app.origin);

    return (
      <div key={connection.pubkey} className="rounded-2xl bg-card p-4">
        <button
          type="button"
          className="flex w-full items-center gap-3 text-left"
          onClick={() => {
            setExpandedOrigin(expanded ? null : `nwc:${connection.pubkey}`);
            setGranularOpen(false);
          }}
          aria-expanded={expanded}
        >
          <LightningNetworkIcon className="size-5 shrink-0" alt="" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-body font-bold text-foreground">
              {nwcDisplayName(connection, unnamedNwc)}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {connection.attributedOrigin
                ? t("connectedNwc.usesBudget", {
                    site: hostnameFromOrigin(connection.attributedOrigin),
                  })
                : t("connectedNwc.standaloneBudget")}
            </p>
          </div>
          <ToneBadge tone="primary">NWC</ToneBadge>
          <Icon
            name="expand_more"
            className={`text-icon-sm shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`}
          />
        </button>

        {renderBudgetIndicator(permission)}

        {expanded && (
          <div className="mt-4 space-y-4 pt-1">
            <div className="space-y-2 rounded-xl bg-muted/30 p-3">
              <div className="grid gap-1 text-xs text-muted-foreground">
                <p>
                  Client{" "}
                  <span className="text-foreground">{shortKey(connection.clientPubkey)}</span>
                </p>
                <p>
                  Relay <span className="text-foreground">{connection.relay}</span>
                </p>
              </div>

              {editing ? (
                <div className="space-y-2 pt-2">
                  <Label htmlFor={`nwc-label-${connection.pubkey}`}>Name</Label>
                  <Input
                    id={`nwc-label-${connection.pubkey}`}
                    value={nwcDraft.label}
                    onChange={(e) => setNwcDraft({ ...nwcDraft, label: e.target.value })}
                    placeholder="Primal mobile"
                  />
                  <Label htmlFor={`nwc-origin-${connection.pubkey}`}>Use budget from</Label>
                  <select
                    id={`nwc-origin-${connection.pubkey}`}
                    value={nwcDraft.attributedOrigin}
                    onChange={(event) =>
                      setNwcDraft({ ...nwcDraft, attributedOrigin: event.target.value })
                    }
                    className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
                  >
                    <option value="">Standalone NWC connection</option>
                    {browserOrigins.map((origin) => (
                      <option key={origin} value={origin}>
                        {clientNameForOrigin(origin)} ({hostnameFromOrigin(origin)})
                      </option>
                    ))}
                  </select>
                  <div className="flex items-center justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setNwcDraft(null)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => handleSaveNwcConnection(connection)}
                      disabled={busy}
                    >
                      Save
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 pt-2">
                  <p className="min-w-0 text-xs leading-snug text-muted-foreground">
                    {t("connectedNwc.attribution")}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setNwcDraft({
                        pubkey: connection.pubkey,
                        label: connection.label ?? "",
                        attributedOrigin: connection.attributedOrigin ?? "",
                      })
                    }
                    disabled={busy}
                  >
                    Edit
                  </Button>
                </div>
              )}
            </div>

            {renderSpendingLimit(permission)}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                variant="destructive"
                size="sm"
                onClick={() =>
                  guarded(
                    `nwc:${connection.pubkey}`,
                    () => backgroundApi.nwcDisconnect(connection.pubkey),
                    "NWC connection disconnected",
                  )
                }
                disabled={busy}
              >
                Disconnect
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="h-screen bg-background text-foreground font-display flex flex-col overflow-hidden">
      <PageHeader title="Connected Apps" onBack={() => goBack("settings")} />
      <ScrollArea
        className="flex-1"
        viewportAs="main"
        viewportClassName="space-y-6 px-5 pb-10 pt-5"
      >
        {loading && <p className="text-sm text-muted-foreground">Loading...</p>}

        {!loading && (
          <>
            <SiteWalletSelector />

            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Connected apps ({connectedApps.length})
                </h2>
                {connectedApps.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleDisconnectAll}
                    disabled={pending === "disconnect-all"}
                  >
                    Disconnect all
                  </Button>
                )}
              </div>

              {connectedApps.length === 0 && (
                <div
                  data-testid="connected-apps-empty"
                  className="space-y-3 rounded-2xl border border-dashed border-white/10 bg-transparent p-5 text-center"
                >
                  <Icon name="apps" className="mx-auto text-icon-2xl text-muted-foreground" />
                  <p className="text-sm font-medium text-foreground">No apps connected yet</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Apps you connect appear here.
                  </p>
                  <div className="space-y-1 pt-1 text-left text-xs text-muted-foreground">
                    <p className="flex items-center gap-1.5">
                      <Icon name="check" className="text-icon-xs text-primary" /> You set the budget
                    </p>
                    <p className="flex items-center gap-1.5">
                      <Icon name="check" className="text-icon-xs text-primary" /> Revoke any
                      ability, anytime
                    </p>
                    <p className="flex items-center gap-1.5">
                      <Icon name="check" className="text-icon-xs text-primary" /> You choose what
                      each app can auto-approve
                    </p>
                  </div>
                </div>
              )}

              {connectedApps.map(renderConnectedApp)}
            </section>

            {connectBackoffs.length > 0 && (
              <section className="space-y-3" data-testid="connect-backoffs">
                <div className="px-1">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    {t("connectBackoff.title", { count: connectBackoffs.length })}
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {t("connectBackoff.description")}
                  </p>
                </div>
                {connectBackoffs.map(([origin, entries]) => (
                  <div
                    key={origin}
                    className="flex items-center justify-between gap-3 rounded-2xl bg-card p-4"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body font-medium text-foreground">{origin}</p>
                      {entries.map((entry) => (
                        <p key={entry.provider} className="truncate text-xs text-muted-foreground">
                          {t("connectBackoff.entry", {
                            provider: t(`connectBackoff.provider.${entry.provider}`),
                            reason: t(`connectBackoff.reason.${entry.reason}`),
                            time: new Date(entry.until).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            }),
                          })}
                        </p>
                      ))}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleClearBackoff(origin)}
                      disabled={pending === `backoff:${origin}`}
                    >
                      {t("connectBackoff.allow")}
                    </Button>
                  </div>
                ))}
              </section>
            )}

            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Nostr Connect ({nip46Connections.length})
                </h2>
              </div>

              {nip46Connections.length === 0 ? (
                <div
                  data-testid="nip46-connections-empty"
                  className="rounded-2xl border border-dashed border-white/10 bg-transparent p-4"
                >
                  <p className="text-sm font-medium text-foreground">No clients connected yet</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Clients you connect with a bunker connection string appear here.
                  </p>
                </div>
              ) : (
                nip46Connections.map(renderNip46Connection)
              )}
            </section>

            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Nostr Wallet Connect ({nwcConnections.length})
                </h2>
              </div>

              {nwcConnections.length === 0 ? (
                <div
                  data-testid="nwc-connections-empty"
                  className="rounded-2xl border border-dashed border-white/10 bg-transparent p-4"
                >
                  <p className="text-sm font-medium text-foreground">No NWC connections</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {t("connectedNwc.emptyDescription")}
                  </p>
                </div>
              ) : (
                nwcConnections.map(renderNwcConnection)
              )}
            </section>

            <section className="space-y-3">
              <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-1">
                Blocked ({data?.blocked.length ?? 0})
              </h2>

              <div className="rounded-2xl bg-card p-4 space-y-3">
                <Label htmlFor="block-origin-input">Block a site</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="block-origin-input"
                    value={blockInput}
                    onChange={(e) => setBlockInput(e.target.value)}
                    placeholder="https://example.com"
                    className="flex-1"
                  />
                  <Button
                    size="sm"
                    onClick={handleBlockNew}
                    disabled={!blockInput.trim() || pending?.startsWith("block:")}
                  >
                    Block
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Blocking rejects future requests before any prompt and removes an existing
                  connection.
                </p>
              </div>

              {data?.blocked.map((origin) => {
                const attempt = data.blockedAttempts?.[origin];
                return (
                  <div
                    key={origin}
                    className="flex items-center justify-between gap-3 rounded-2xl bg-card p-4"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body font-medium text-foreground">{origin}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {formatRelativeTime(attempt?.lastAttemptAt)}
                        {attempt?.type ? ` - ${attempt.type}` : ""}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleUnblock(origin)}
                      disabled={pending === `unblock:${origin}`}
                    >
                      <Icon name="close" className="text-icon-sm" /> Unblock
                    </Button>
                  </div>
                );
              })}
            </section>
          </>
        )}
      </ScrollArea>
    </div>
  );
}
