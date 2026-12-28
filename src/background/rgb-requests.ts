import { getKnownAsset } from "@/lib/assets/known-assets";
import { receivedFungibleAmount } from "@/lib/transfers/rgb-receive-progress";
import { readRgbReceiveConfirmations } from "./rgb-receive-confirmations";
import type { IProtocolAdapter } from "@/protocols/base/IProtocolAdapter";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { asRgbMintOperations } from "@kaleidoswap/wallet-engine";
import { sweepExpiredRgbL1Transfers, type RgbExpirySweepAdapter } from "./rgb-expiry-sweep";
import {
  isTerminalRgbRequest,
  requestStatus,
  rgbEnum,
  type RgbReceivePayment,
  type RgbReceiveRequest,
  type RgbRequestsView,
} from "@/lib/transfers/rgb-requests";

const PREFIX = "rgb:receive-requests:v1:";
interface Scope {
  key: string;
  network: string;
  fingerprint: string;
}
interface Registry {
  requests: RgbReceiveRequest[];
  lastSyncedAt: number | null;
}

/** Called inside the RGB lifecycle queue, so network switches cannot interleave. */
async function scopeOf(adapter: IProtocolAdapter): Promise<Scope> {
  if (adapter.protocolName !== "RGB_L1" || !adapter.isConnected())
    throw new Error("Connect the RGB on-chain wallet first");
  const info = await adapter.getConnectionInfo();
  const stored = await chrome.storage.local.get(STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT);
  const fingerprint = stored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT];
  if (typeof fingerprint !== "string" || !fingerprint || !info.network)
    throw new Error("RGB wallet identity unavailable");
  const network = String(info.network);
  return { key: `${PREFIX}${fingerprint}:${network}`, network, fingerprint };
}
/** The active RGB-L1 wallet: master fingerprint and network. */
export async function rgbL1WalletScope(
  adapter: IProtocolAdapter,
): Promise<{ fingerprint: string; network: string }> {
  const { fingerprint, network } = await scopeOf(adapter);
  return { fingerprint, network };
}
async function assertScope(adapter: IProtocolAdapter, scope: Scope) {
  if ((await scopeOf(adapter)).key !== scope.key)
    throw new Error("RGB wallet changed; reopen the request");
}
async function read(scope: Scope): Promise<Registry> {
  return (
    (await chrome.storage.local.get(scope.key))[scope.key] ?? { requests: [], lastSyncedAt: null }
  );
}
async function write(adapter: IProtocolAdapter, scope: Scope, registry: Registry) {
  await assertScope(adapter, scope);
  await chrome.storage.local.set({ [scope.key]: registry });
}
function rows(raw: unknown): Record<string, unknown>[] {
  return Array.isArray(raw)
    ? raw
    : ((raw as { transfers?: Record<string, unknown>[] })?.transfers ?? []);
}
function finite(value: unknown): number | null {
  return value != null && Number.isFinite(Number(value)) ? Number(value) : null;
}
function outpoint(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "txid" in value && "vout" in value)
    return `${value.txid}:${value.vout}`;
  return undefined;
}

/** Keep old transfers too, but never invent an invoice URI for legacy records. */
export function reconcileRgbRequests(
  saved: RgbReceiveRequest[],
  transfers: Record<string, unknown>[],
): RgbReceiveRequest[] {
  const result = new Map(
    saved.map((r) => [r.recipientId, { ...r, status: "unknown" as RgbReceiveRequest["status"] }]),
  );
  const grouped = new Map<string, Record<string, unknown>[]>();
  for (const transfer of transfers) {
    const kind = rgbEnum(transfer.kind);
    if (!/^Receive/.test(kind)) continue;
    const recipientId = String(transfer.recipientId ?? transfer.recipient_id ?? "");
    if (!recipientId) continue;
    const list = grouped.get(recipientId);
    if (list) list.push(transfer);
    else grouped.set(recipientId, [transfer]);
  }
  for (const [recipientId, matchedTransfers] of grouped.entries()) {
    const previous = saved.find((r) => r.recipientId === recipientId);
    const payments: RgbReceivePayment[] = matchedTransfers.map((t) => {
      const tExp =
        finite(t.expiration ?? t.expirationTimestamp ?? t.expiration_timestamp) ??
        previous?.expiresAt ??
        null;
      let tStatus = requestStatus(t.status, tExp);
      if (tStatus === "failed" && previous?.status === "cancelled") tStatus = "cancelled";
      const tBatch = finite(t.batchTransferIdx ?? t.batch_transfer_idx);
      return {
        ...(tBatch !== null ? { batchTransferIdx: tBatch } : {}),
        status: tStatus,
        receivedAmount: receivedFungibleAmount(t.assignments),
        txid: typeof t.txid === "string" ? t.txid : undefined,
        createdAt: finite(t.createdAt ?? t.created_at) ?? previous?.createdAt ?? 0,
      };
    });
    // Pick the primary transfer for top-level display: prefer waiting/incoming, else latest.
    const transfer =
      matchedTransfers.find((t) => {
        const st = rgbEnum(t.status).toLowerCase();
        return (
          st === "waitingcounterparty" || st === "waitingconfirmations" || st === "waitingbroadcast"
        );
      }) ?? matchedTransfers[matchedTransfers.length - 1];
    const kind = rgbEnum(transfer.kind);
    const expiresAt =
      finite(
        transfer.expiration ?? transfer.expirationTimestamp ?? transfer.expiration_timestamp,
      ) ??
      previous?.expiresAt ??
      null;
    let status = requestStatus(transfer.status, expiresAt);
    if (status === "failed" && previous?.status === "cancelled") status = "cancelled";
    const batch = finite(transfer.batchTransferIdx ?? transfer.batch_transfer_idx);
    const originalInvoice = transfer.invoiceString ?? transfer.invoice_string;
    const assignment = (transfer.requestedAssignment ?? transfer.requested_assignment) as
      { Fungible?: number; type?: string; value?: number } | undefined;
    const requestedAmount =
      assignment && typeof assignment === "object"
        ? finite(assignment.Fungible ?? (assignment.type === "Fungible" ? assignment.value : null))
        : null;
    const activePayments = payments.filter(
      (p) => p.status === "incoming" || p.status === "received",
    );
    const quota =
      previous?.quota ?? (activePayments.length > 1 ? activePayments.length : undefined);
    result.set(recipientId, {
      ...previous,
      recipientId,
      invoice:
        previous?.invoice ??
        (typeof originalInvoice === "string" && originalInvoice ? originalInvoice : null),
      assetId: String(transfer.assetId ?? transfer.asset_id ?? previous?.assetId ?? "") || null,
      amount: previous ? previous.amount : requestedAmount,
      receivedAmount: receivedFungibleAmount(transfer.assignments),
      confirmations: null,
      receivePhase:
        rgbEnum(transfer.status).toLowerCase() === "waitingbroadcast"
          ? "broadcast"
          : status === "incoming"
            ? "confirmations"
            : null,
      witness: kind === "ReceiveWitness",
      createdAt: previous?.createdAt ?? finite(transfer.createdAt ?? transfer.created_at) ?? 0,
      expiresAt,
      minConfirmations: previous?.minConfirmations ?? 0,
      status,
      archived: previous?.archived ?? false,
      ...(quota && quota > 1 ? { quota } : {}),
      ...(payments.length > 1 || (quota && quota > 1) ? { payments } : {}),
      ...(batch !== null ? { batchTransferIdx: batch } : {}),
      receiveOutpoint: outpoint(transfer.receiveUtxo ?? transfer.receive_utxo),
      txid: typeof transfer.txid === "string" ? transfer.txid : undefined,
    });
  }
  return [...result.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/** A waiting request a checked BFA mint pays is waiting for its bridge lock. */
async function flagBridgeWaits(adapter: IProtocolAdapter, requests: RgbReceiveRequest[]) {
  const mint = asRgbMintOperations(adapter);
  if (!mint) return;
  await Promise.all(
    requests
      .filter((request) => request.status === "waiting")
      .map(async (request) => {
        try {
          if (await mint.getReceivedMint(request.recipientId)) request.receivePhase = "bridge";
        } catch {
          // leave the request as it is
        }
      }),
  );
}

export async function createTrackedRgbInvoice(
  adapter: IProtocolAdapter,
  params: Record<string, unknown>,
  meta: { origin?: string } = {},
): Promise<Record<string, unknown>> {
  if (!adapter.createRgbInvoice) throw new Error("RGB invoice creation unavailable");
  // Node-backed receives retain their existing flow; this registry belongs to L1.
  if (adapter.protocolName !== "RGB_L1")
    return (await adapter.createRgbInvoice(params)) as Record<string, unknown>;
  const scope = await scopeOf(adapter);
  const registry = await read(scope);
  await assertScope(adapter, scope);
  const result = (await adapter.createRgbInvoice(params)) as Record<string, unknown>;
  const recipientId = String(result.recipientId ?? result.recipient_id ?? "");
  if (!recipientId || typeof result.invoice !== "string" || !result.invoice)
    throw new Error("RGB wallet returned an incomplete invoice");
  const createdAt = Math.floor(Date.now() / 1000);
  const assignment = params.assignment as { value?: number } | undefined;
  const quota = finite(params.quota);
  registry.requests.push({
    recipientId,
    invoice: result.invoice,
    assetId: String(params.assetId ?? "") || null,
    amount: finite(params.amount ?? assignment?.value),
    witness: params.witness === true,
    createdAt,
    expiresAt:
      finite(result.expirationTimestamp ?? result.expiration_timestamp) ??
      (params.durationSeconds ? createdAt + Number(params.durationSeconds) : null),
    minConfirmations: Number(params.minConfirmations ?? 1),
    status: "waiting",
    archived: false,
    ...(quota !== null && quota > 1 ? { quota } : {}),
    ...(meta.origin ? { origin: meta.origin } : {}),
  });
  await write(adapter, scope, registry);
  return result;
}

/** The saved request for this exact invoice in the active RGB-L1 wallet, if any. */
export async function findRgbRequestByInvoice(
  adapter: IProtocolAdapter,
  invoice: string,
): Promise<RgbReceiveRequest | null> {
  const registry = await read(await scopeOf(adapter));
  return registry.requests.find((r) => r.invoice === invoice) ?? null;
}

export async function listRgbRequests(
  adapter: IProtocolAdapter,
  sync = false,
  selectedRecipientId?: string,
): Promise<RgbRequestsView> {
  const scope = await scopeOf(adapter);
  const registry = await read(scope);
  let refreshFailures: string[] = [];
  const failedBatches = new Map<number, string>();
  if (sync) {
    const refresher = adapter as IProtocolAdapter & {
      refreshRgbTransfers?: () => Promise<{ failures?: string[]; failedBatches?: number[] }>;
    };
    if (adapter.protocolName === "RGB_L1")
      await sweepExpiredRgbL1Transfers(adapter as IProtocolAdapter & RgbExpirySweepAdapter);
    if (refresher.refreshRgbTransfers) {
      const result = await refresher.refreshRgbTransfers();
      refreshFailures = result.failures ?? [];
      // Without batch indexes no request can be cleared, so nothing is verified.
      const batches = result.failedBatches ?? [];
      if (
        refreshFailures.length &&
        (batches.length !== refreshFailures.length ||
          !batches.every((idx) => Number.isSafeInteger(idx) && idx >= 0))
      )
        throw new Error(
          `RGB transport or consignment validation failed. ${refreshFailures.join(". ")}`,
        );
      batches.forEach((idx, i) => failedBatches.set(idx, refreshFailures[i]));
    } else await adapter.refreshBalances();
    registry.lastSyncedAt = Date.now();
  }
  registry.requests = reconcileRgbRequests(registry.requests, rows(await adapter.listTransfers()));
  await flagBridgeWaits(adapter, registry.requests);
  const assets = await adapter.listAssets();
  for (const request of registry.requests) {
    const asset = assets.find((a) => a.id === request.assetId);
    if (asset) {
      // The contract calls it "USDTBitcoin"; every other screen says USDT.
      request.ticker = getKnownAsset("RGB_L1", scope.network, asset.id)?.ticker ?? asset.ticker;
      request.precision = asset.precision;
      request.icon = asset.icon;
    }
  }
  const selected = registry.requests.find((request) => request.recipientId === selectedRecipientId);
  if (
    sync &&
    selected?.txid &&
    (selected.status === "incoming" || selected.status === "received")
  ) {
    selected.confirmations = await readRgbReceiveConfirmations(scope.network, selected.txid);
  }
  for (const request of registry.requests) delete request.refreshError;
  await write(adapter, scope, registry);
  // A failed batch only stales its own request: the others were refreshed. A
  // live request with no batch index cannot be cleared, so it is stale too.
  const requests = registry.requests.map((request) => {
    const reason =
      request.batchTransferIdx === undefined
        ? failedBatches.size && !isTerminalRgbRequest(request.status)
          ? "Its transfer could not be matched to the last refresh. Refresh again."
          : undefined
        : failedBatches.get(request.batchTransferIdx);
    return reason ? { ...request, refreshError: reason } : request;
  });
  return {
    scope: scope.key,
    network: scope.network,
    ...registry,
    requests,
    ...(refreshFailures.length ? { refreshFailures } : {}),
  };
}

export async function updateRgbRequest(
  adapter: IProtocolAdapter,
  expectedScope: string,
  recipientId: string,
  action: "cancel" | "archive" | "restore" | "delete",
) {
  const scope = await scopeOf(adapter);
  if (scope.key !== expectedScope)
    throw new Error("RGB wallet or network changed; reopen the request");
  // Re-read state immediately before mutation. failRgbTransfers additionally
  // syncs/refreshes the specific batch, refusing a payment that won the race.
  const view = await listRgbRequests(adapter, action === "cancel");
  const request = view.requests.find((r) => r.recipientId === recipientId);
  if (!request) throw new Error("RGB request not found");
  if (action === "cancel") {
    if (
      !(request.status === "waiting" || request.status === "expired") ||
      request.batchTransferIdx === undefined
    )
      throw new Error("This request can no longer be cancelled. Refresh its status.");
    const failer = adapter as IProtocolAdapter & {
      failRgbTransfers?: (p: {
        batchTransferIdx: number;
        noAssetOnly: boolean;
      }) => Promise<{ changed: boolean }>;
    };
    if (!failer.failRgbTransfers) throw new Error("Cancellation unavailable");
    await assertScope(adapter, scope);
    await failer.failRgbTransfers({
      batchTransferIdx: request.batchTransferIdx,
      noAssetOnly: false,
    });
    const after = await listRgbRequests(adapter);
    const updated = after.requests.find((r) => r.recipientId === recipientId);
    if (!updated || updated.status !== "failed")
      throw new Error(
        "The wallet did not cancel this request. A payment may already be in progress.",
      );
    updated.status = "cancelled";
    await write(adapter, scope, after);
    return after;
  }
  if (action === "delete") {
    if (
      (request.status !== "failed" && request.status !== "cancelled") ||
      request.batchTransferIdx === undefined
    )
      throw new Error("Only failed or cancelled transfers can be deleted");
    const cleaner = adapter as IProtocolAdapter & {
      deleteRgbTransfers?: (p: {
        batchTransferIdx: number;
        noAssetOnly: boolean;
      }) => Promise<unknown>;
    };
    if (!cleaner.deleteRgbTransfers) throw new Error("Deleting failed transfers is unavailable");
    await assertScope(adapter, scope);
    await cleaner.deleteRgbTransfers({
      batchTransferIdx: request.batchTransferIdx,
      noAssetOnly: false,
    });
    if (
      rows(await adapter.listTransfers()).some(
        (t) => (t.recipientId ?? t.recipient_id) === recipientId,
      )
    )
      throw new Error("The wallet did not delete this failed transfer");
    view.requests = view.requests.filter((r) => r.recipientId !== recipientId);
    await write(adapter, scope, view);
    return view;
  }
  if (action === "archive" && !isTerminalRgbRequest(request.status))
    throw new Error("Only completed or cancelled requests can be archived");
  request.archived = action === "archive";
  await write(adapter, scope, view);
  return view;
}
