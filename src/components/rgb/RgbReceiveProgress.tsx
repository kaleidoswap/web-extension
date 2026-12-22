import { useEffect, useState, type Ref, type ReactNode } from "react";
import { AssetIcon, Icon } from "kaleido-ui";
import { Spinner } from "@/components/shared/spinner";
import {
  checkRgbProxy,
  hostOf,
  readRgbL1Endpoints,
  type RgbL1Endpoints,
  type RgbProxyHealth,
} from "@/lib/transfers/rgb-connection";
import { trustedAssetLogo } from "@/lib/assets/known-assets";
import type { RgbReceiveRequest } from "@/lib/transfers/rgb-requests";
import {
  formatRgbReceivedAmount,
  rgbReceiveNetworkLabel,
} from "@/lib/transfers/rgb-receive-progress";
import { qrNetworkLogo } from "@/components/shared/qr-network-logo";

/** Wallet settlement is authoritative; Bitcoin confirmations alone cannot mark RGB spendable. */
export function RgbReceiveProgress({
  request,
  network,
  headingRef,
  stale,
  actions,
  lastSyncedAt = null,
}: {
  request: RgbReceiveRequest;
  network: string;
  headingRef: Ref<HTMLHeadingElement>;
  stale: boolean;
  actions?: ReactNode;
  /** When the wallet last asked the network about this request (ms). */
  lastSyncedAt?: number | null;
}) {
  const complete = request.status === "received";
  const amount = formatRgbReceivedAmount(request.receivedAmount, request.precision);
  const confirmations = stale ? null : request.confirmations;
  const target = request.minConfirmations > 0 ? request.minConfirmations : null;
  return (
    <div className="space-y-5" data-testid="rgb-receive-progress">
      <div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-white/75">
          <span>RGB on-chain</span>
          <span
            className="rounded-md border border-white/15 px-2 py-0.5 text-white/90"
            data-testid="rgb-receive-network"
          >
            {rgbReceiveNetworkLabel(network)}
          </span>
          {actions && <span className="ml-auto">{actions}</span>}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <AssetIcon
            ticker={request.ticker ?? "RGB"}
            logoUri={trustedAssetLogo("RGB_L1", network, request.assetId)}
            networkLogoSrc={qrNetworkLogo("rgb")}
            size={44}
          />
          <div className="min-w-0">
            <h2
              ref={headingRef}
              tabIndex={-1}
              className="break-words text-2xl font-semibold tracking-tight outline-none"
              data-testid="rgb-received-amount"
            >
              {amount !== null
                ? `${amount} ${request.ticker ?? ""}`
                : (request.ticker ?? "RGB asset")}
            </h2>
            <p className="mt-1 text-sm text-white/75">
              {amount !== null
                ? complete
                  ? "Amount received"
                  : "Amount detected"
                : "Amount being verified"}
            </p>
          </div>
        </div>
      </div>
      <div
        className="rounded-2xl border border-white/10 bg-white/[0.03] p-4"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <h3 className="flex items-center gap-2 text-base font-semibold">
          {complete ? (
            <Icon name="check_circle" className="text-icon-md text-primary shrink-0" />
          ) : (
            // Moving, so a wait reads as work in progress rather than a stall.
            <Spinner size="sm" />
          )}
          {complete ? "Received · available" : "Receiving asset"}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-white/75">
          {complete
            ? "The asset is available in your wallet. You can use it now."
            : "You can close this screen. The asset appears in your wallet once it’s confirmed."}
        </p>
        <ol className="mt-5 space-y-4" aria-label="Receive progress">
          <li className="flex gap-3" data-state="done">
            <span
              className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
              aria-hidden="true"
            >
              ✓
            </span>
            <p className="text-sm font-medium">Transfer detected</p>
          </li>
          <li
            className="flex gap-3"
            data-state={complete ? "done" : "current"}
            aria-current={complete ? undefined : "step"}
          >
            {complete ? (
              <span
                className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
                aria-hidden="true"
              >
                ✓
              </span>
            ) : (
              <span className="flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
                <Spinner size="md" />
              </span>
            )}
            <div className="min-w-0">
              <p className="text-sm font-medium">
                {complete
                  ? "Verification completed"
                  : request.receivePhase === "broadcast"
                    ? "Waiting for broadcast"
                    : "Verification in progress"}
              </p>
              <p className="mt-0.5 text-sm text-white/75" data-testid="rgb-receive-confirmations">
                <span>Bitcoin confirmations</span>
                {" · "}
                {confirmations != null ? (
                  <span className="tabular-nums">
                    {confirmations}
                    {target !== null ? ` / ${target}` : ""}
                  </span>
                ) : (
                  <span>Not available yet</span>
                )}
              </p>
              {!complete && confirmations != null && target !== null && confirmations >= target && (
                <p className="mt-1 text-sm text-white/75">Waiting for RGB validation</p>
              )}
            </div>
          </li>
          <li className="flex gap-3" data-state={complete ? "done" : "pending"}>
            <span
              className={`flex size-6 shrink-0 items-center justify-center rounded-full ${complete ? "bg-primary/10 text-primary" : "bg-white/10 text-white/70"}`}
              aria-hidden="true"
            >
              {complete ? "✓" : "3"}
            </span>
            <p className="text-sm font-medium">Available in wallet</p>
          </li>
        </ol>
      </div>
      {!complete && stale && (
        <p className="flex items-center gap-2 text-sm text-white/70">
          <Icon name="autorenew" className="text-icon-sm shrink-0" />
          Updates paused. Retry when connected.
        </p>
      )}
      <RgbConnectionDetails
        request={request}
        network={network}
        stale={stale}
        lastSyncedAt={lastSyncedAt}
      />
    </div>
  );
}

const PROXY_RECHECK_MS = 30_000;

function transferStateLabel(request: RgbReceiveRequest): string {
  if (request.status === "received") return "Settled";
  if (request.status === "failed") return "Failed";
  if (request.receivePhase === "bridge") return "Waiting for the bridge lock";
  if (request.receivePhase === "broadcast") return "Waiting for broadcast";
  if (request.status === "incoming") return "Waiting for confirmations";
  return "Waiting for the sender";
}

function formatAgo(timestamp: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(timestamp).toLocaleTimeString();
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="shrink-0 text-white/60">{label}</dt>
      <dd className="min-w-0 break-all text-right text-white/90">{children}</dd>
    </div>
  );
}

/**
 * For the curious: what the wallet is waiting on and whether it can reach the
 * relay the sender's consignment goes through. Closed by default.
 */
function RgbConnectionDetails({
  request,
  network,
  stale,
  lastSyncedAt,
}: {
  request: RgbReceiveRequest;
  network: string;
  stale: boolean;
  lastSyncedAt: number | null;
}) {
  const [open, setOpen] = useState(false);
  const [endpoints, setEndpoints] = useState<RgbL1Endpoints | null>(null);
  const [proxy, setProxy] = useState<RgbProxyHealth | "checking">("checking");
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const found = await readRgbL1Endpoints(network);
      if (cancelled) return;
      setEndpoints(found);
      const health = await checkRgbProxy(found.proxyUrl);
      if (cancelled) return;
      setProxy(health);
      setNow(Date.now());
      timer = setTimeout(() => void run(), PROXY_RECHECK_MS);
    };
    setProxy("checking");
    void run();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [open, network]);

  return (
    <details
      className="rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm"
      data-testid="rgb-receive-connection"
      onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}
    >
      <summary className="cursor-pointer font-medium text-white/80">Connection details</summary>
      <dl className="mt-3 space-y-2">
        <DetailRow label="Transfer">{transferStateLabel(request)}</DetailRow>
        <DetailRow label="RGB proxy">
          <span className="block">{endpoints ? hostOf(endpoints.proxyUrl) : "—"}</span>
          <span
            className={`mt-0.5 flex items-center justify-end gap-1.5 ${
              proxy === "checking"
                ? "text-white/60"
                : proxy.state === "online"
                  ? "text-success"
                  : "text-warning"
            }`}
            data-testid="rgb-proxy-status"
          >
            {proxy === "checking" ? (
              <>
                <Spinner size="xs" tone="muted" />
                Checking…
              </>
            ) : proxy.state === "online" ? (
              `Reachable${proxy.version ? ` · v${proxy.version}` : ""}`
            ) : (
              `Not reachable · ${proxy.reason}`
            )}
          </span>
        </DetailRow>
        <DetailRow label="Indexer">{endpoints ? hostOf(endpoints.indexerUrl) : "—"}</DetailRow>
        <DetailRow label="Last update">
          {stale ? "Paused" : lastSyncedAt ? formatAgo(lastSyncedAt, now) : "—"}
        </DetailRow>
        {request.txid && (
          <DetailRow label="Transaction">
            <span className="font-mono text-xs">
              {request.txid.slice(0, 10)}…{request.txid.slice(-8)}
            </span>
          </DetailRow>
        )}
        <DetailRow label="Request ID">
          <span className="font-mono text-xs">
            {request.recipientId.length > 24
              ? `${request.recipientId.slice(0, 12)}…${request.recipientId.slice(-8)}`
              : request.recipientId}
          </span>
        </DetailRow>
      </dl>
    </details>
  );
}
