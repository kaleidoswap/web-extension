import { decodeBolt11Locally } from "@/lib/transfers/invoice-decode";
import { log } from "@/lib/log";
import type { IProtocolAdapter } from "@/protocols/base/IProtocolAdapter";
import { getNostrDappActivity, type NostrDappActivityEntry } from "@/protocols/nostr/dapp-activity";
import {
  findNwcIssuedInvoice,
  getNwcIssuedInvoices,
  updateNwcIssuedInvoices,
  type NwcInvoicePatch,
  type NwcIssuedInvoice,
} from "@/protocols/nostr/nwc-invoices";
import {
  getSparkLightningReceive,
  getSparkLightningSend,
  isSparkLightningSendRequestId,
  listSparkLightningRequests,
  type SparkLightningRequest,
} from "@/protocols/nostr/nwc-spark";

// NIP-47 lookup_invoice / list_transactions and the pay_invoice result.

export type NwcTransactionState = "pending" | "settled" | "expired" | "failed";

export interface NwcTransaction {
  type: "incoming" | "outgoing";
  state: NwcTransactionState;
  invoice: string;
  description: string;
  description_hash: string;
  preimage: string;
  payment_hash: string;
  amount: number;
  fees_paid: number;
  created_at: number;
  expires_at?: number;
  settled_at?: number;
  metadata: Record<string, unknown>;
}

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

function nwcError(code: string, message: string): Error & { code: string } {
  const e = new Error(message) as Error & { code: string };
  e.code = code;
  return e;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

// ---------------------------------------------------------------------------
// pay_invoice
// ---------------------------------------------------------------------------

export interface NwcPaymentResult {
  paymentHash: string;
  preimage: string;
  feesPaidMsat?: number;
  sparkTransferId?: string;
  settled: boolean;
}

/**
 * SparkAdapter reports the SSP send request id as `paymentHash` and a fee of 0
 * while the send is in flight; NIP-47 needs the invoice's hash and the real fee.
 */
export async function resolveNwcPaymentResult(
  payment: {
    paymentHash?: string;
    preimage?: string;
    fee?: number;
    feeKnown?: boolean;
    status?: string;
  },
  invoice: string | undefined,
  authorizedPaymentHash?: string,
): Promise<NwcPaymentResult> {
  const reported = payment.paymentHash || "";
  const isSparkRequest = isSparkLightningSendRequestId(reported);
  const result: NwcPaymentResult = {
    paymentHash:
      authorizedPaymentHash ||
      decodeBolt11Locally(invoice).paymentHash ||
      (isSparkRequest ? "" : reported),
    preimage: payment.preimage || "",
    feesPaidMsat: reportedNwcFeeMsat(payment),
    settled: payment.status === "confirmed",
  };
  if (isSparkRequest) {
    const send = await getSparkLightningSend(reported);
    if (
      !send ||
      send.state !== "settled" ||
      !result.paymentHash ||
      !(result.preimage || send.preimage)
    ) {
      throw nwcError(
        "OTHER",
        "Payment submitted but settlement proof unavailable; check lookup_invoice before retrying",
      );
    }
    if (send) {
      result.settled = true;
      if (send.feeKnown) result.feesPaidMsat = send.feeMsat;
      if (!result.preimage && send.preimage) result.preimage = send.preimage;
      if (send.transferId) result.sparkTransferId = send.transferId;
    }
  }
  return result;
}

/** Some adapters return zero as a placeholder before or without a fee report. */
export function reportedNwcFeeMsat(payment: {
  fee?: number;
  feeKnown?: boolean;
}): number | undefined {
  if (
    payment.feeKnown === false ||
    typeof payment.fee !== "number" ||
    !Number.isFinite(payment.fee)
  ) {
    return undefined;
  }
  if (payment.fee > 0 || (payment.fee === 0 && payment.feeKnown === true)) {
    return Math.ceil(payment.fee * 1000);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// lookup_invoice
// ---------------------------------------------------------------------------

function isSparkAdapter(adapter: IProtocolAdapter): boolean {
  return (adapter as { protocolName?: string }).protocolName === "SPARK";
}

function isArkadeAdapter(adapter: IProtocolAdapter): boolean {
  return (adapter as { protocolName?: string }).protocolName === "ARKADE";
}

function mapAdapterInvoiceStatus(
  status: { status?: unknown; state?: unknown } | null,
): "pending" | "settled" | "failed" {
  // A terminal result is persisted. Keep unfamiliar states eligible for a later lookup.
  const raw = status?.status ?? status?.state;
  if (typeof raw !== "string") return "pending";
  switch (raw.trim().toLowerCase()) {
    case "succeeded":
    case "settled":
    case "paid":
    case "complete":
    case "completed":
    case "confirmed":
      return "settled";
    case "fail":
    case "failed":
    case "failure":
    case "cancel":
    case "canceled":
    case "cancelled":
      return "failed";
    default:
      return "pending";
  }
}

function incomingTransaction(
  record: NwcIssuedInvoice,
  walletState: NwcTransactionState,
): NwcTransaction {
  const state =
    walletState === "pending" && record.expiresAt && record.expiresAt < nowSeconds()
      ? "expired"
      : walletState;
  return {
    type: "incoming",
    state,
    invoice: record.invoice,
    description: record.description,
    description_hash: "",
    preimage: state === "settled" ? record.preimage || "" : "",
    payment_hash: record.paymentHash,
    amount: record.amountMsat,
    fees_paid: 0,
    created_at: record.createdAt,
    ...(record.expiresAt ? { expires_at: record.expiresAt } : {}),
    ...(state === "settled" && record.settledAt ? { settled_at: record.settledAt } : {}),
    metadata: {},
  };
}

function sparkReceivePatch(
  record: NwcIssuedInvoice,
  request: SparkLightningRequest,
): NwcInvoicePatch {
  const patch: NwcInvoicePatch = {};
  if (!record.sparkRequestId && request.requestId) patch.sparkRequestId = request.requestId;
  if (request.transferId && request.transferId !== record.sparkTransferId) {
    patch.sparkTransferId = request.transferId;
  }
  if (request.preimage && request.preimage !== record.preimage) patch.preimage = request.preimage;
  if (request.state === "settled") patch.settledAt = request.updatedAt || nowSeconds();
  if (request.state === "failed") patch.failed = true;
  return patch;
}

/** Bring a stored invoice up to date with the wallet; persists terminal states. */
async function refreshIncomingState(
  adapter: IProtocolAdapter,
  record: NwcIssuedInvoice,
  persisted: boolean,
): Promise<NwcIssuedInvoice & { state: "pending" | "settled" | "failed" }> {
  if (record.settledAt) return { ...record, state: "settled" };
  if (record.failed) return { ...record, state: "failed" };

  let state: "pending" | "settled" | "failed";
  let patch: NwcInvoicePatch = {};
  try {
    if (isSparkAdapter(adapter)) {
      const request = await getSparkLightningReceive({
        invoice: record.invoice,
        requestId: record.sparkRequestId,
      });
      if (!request) throw nwcError("OTHER", "Invoice status unavailable; retry lookup");
      state = request.state;
      patch = sparkReceivePatch(record, request);
    } else if (isArkadeAdapter(adapter)) {
      // Intents receives are tracked by payment hash; an unpaid invoice ends
      // `cancelled`, which NIP-47 reports as expired rather than failed.
      const status = await adapter.getPaymentStatus(record.paymentHash);
      const expired = Boolean(record.expiresAt && record.expiresAt < nowSeconds());
      state =
        status.status === "cancelled" && expired ? "pending" : mapAdapterInvoiceStatus(status);
      if (state === "settled") patch.settledAt = nowSeconds();
    } else {
      const getInvoiceStatus = (
        adapter as unknown as {
          getInvoiceStatus?: (args: { invoice?: string; paymentHash?: string }) => Promise<unknown>;
        }
      ).getInvoiceStatus;
      if (typeof getInvoiceStatus !== "function") {
        throw nwcError("NOT_IMPLEMENTED", "lookup_invoice not supported by active protocol");
      }
      const status = (await getInvoiceStatus.call(adapter, {
        invoice: record.invoice,
        paymentHash: record.paymentHash,
      })) as Record<string, unknown> | null;
      state = mapAdapterInvoiceStatus(status);
      if (state === "settled") {
        const preimage = status?.preimage;
        if (typeof preimage === "string" && preimage) patch.preimage = preimage;
        const settledAt = Number(status?.settledAt ?? status?.settled_at);
        patch.settledAt = Number.isFinite(settledAt) && settledAt > 0 ? settledAt : nowSeconds();
      }
    }
  } catch (err) {
    log.warn("[NWC] lookup_invoice status read failed:", err);
    throw err;
  }
  if (state === "failed") patch.failed = true;
  if (persisted && Object.keys(patch).length > 0) {
    await updateNwcIssuedInvoices(new Map([[record.paymentHash, patch]]));
  }
  return { ...record, ...patch, state };
}

/** A transaction as another connection may see it: no proof of payment. */
function withoutPreimage(tx: NwcTransaction): NwcTransaction {
  return { ...tx, preimage: "" };
}

/**
 * NIP-47 lookup_invoice. An invoice issued or a payment made through another
 * connection is not found; one made outside NWC is returned without preimage.
 */
export async function lookupNwcInvoice(args: {
  adapter: IProtocolAdapter;
  params: Record<string, unknown>;
  clientPubkey?: string;
}): Promise<NwcTransaction> {
  const ownedBy = (owner: string | undefined) => !!args.clientPubkey && owner === args.clientPubkey;
  const paymentHash =
    typeof args.params.payment_hash === "string" ? args.params.payment_hash.trim() : "";
  const invoice = typeof args.params.invoice === "string" ? args.params.invoice.trim() : "";
  if (!paymentHash && !invoice) {
    throw nwcError("OTHER", "lookup_invoice requires payment_hash or invoice");
  }
  const decoded = decodeBolt11Locally(invoice);
  const hash = (paymentHash || decoded.paymentHash || "").toLowerCase();

  const issued = await findNwcIssuedInvoice({ paymentHash: hash, invoice });
  if (issued && ownedBy(issued.clientPubkey)) {
    return await lookupIncoming(args.adapter, issued, true);
  }
  const payments = hash ? await findNwcOutgoingPayments(hash) : [];
  const ownPayment = payments.find((entry) => ownedBy(entry.clientPubkey));
  if (ownPayment) return outgoingFromActivity(ownPayment, hash);
  if (issued || payments.length) throw nwcError("NOT_FOUND", "Invoice not found");

  if (isSparkAdapter(args.adapter) && hash && !invoice) {
    const requests = await listSparkLightningRequests();
    const request = requests.find(
      (r) =>
        (r.paymentHash || decodeBolt11Locally(r.invoice).paymentHash || "").toLowerCase() === hash,
    );
    if (request) {
      const fields = decodeBolt11Locally(request.invoice);
      const createdAt = fields.createdAt || request.createdAt || 0;
      return {
        type: request.kind === "send" ? "outgoing" : "incoming",
        state: request.state,
        invoice: request.invoice,
        payment_hash: hash,
        amount: fields.amountMsat || 0,
        description: fields.description || "",
        description_hash: "",
        // Not issued or paid through this connection (those are found above).
        preimage: "",
        fees_paid: request.feeMsat,
        created_at: createdAt,
        ...(request.state === "settled" ? { settled_at: request.updatedAt || createdAt } : {}),
        metadata: {},
      };
    }
  }

  // An invoice this service did not issue (e.g. one created in the wallet UI):
  // its own fields are enough to describe it, the wallet supplies the state.
  if (invoice && hash) {
    const tx = await lookupIncoming(
      args.adapter,
      {
        paymentHash: hash,
        invoice,
        amountMsat: decoded.amountMsat ?? 0,
        description: decoded.description ?? "",
        createdAt: decoded.createdAt ?? 0,
        expiresAt: decoded.expiresAt ?? 0,
      },
      false,
    );
    return withoutPreimage(tx);
  }
  throw nwcError("NOT_FOUND", "Invoice not found");
}

async function lookupIncoming(
  adapter: IProtocolAdapter,
  record: NwcIssuedInvoice,
  persisted: boolean,
): Promise<NwcTransaction> {
  const refreshed = await refreshIncomingState(adapter, record, persisted);
  return incomingTransaction(refreshed, refreshed.state);
}

async function findNwcOutgoingPayments(hash: string): Promise<NostrDappActivityEntry[]> {
  return (await getNostrDappActivity()).filter(
    (candidate) =>
      candidate.type === "nwc_payment_paid" &&
      candidate.result?.paymentHash?.toLowerCase() === hash,
  );
}

function outgoingFromActivity(entry: NostrDappActivityEntry, hash: string): NwcTransaction {
  const createdAt = Math.floor(entry.createdAt / 1000);
  return {
    type: "outgoing",
    state: "settled",
    invoice: "",
    description: "",
    description_hash: "",
    preimage: entry.result?.preimage || "",
    payment_hash: entry.result?.paymentHash || hash,
    amount: entry.amountMsat ?? (entry.amountSats ?? 0) * 1000,
    fees_paid: entry.result?.feesPaidMsat ?? 0,
    created_at: createdAt,
    settled_at: createdAt,
    metadata: {},
  };
}

// ---------------------------------------------------------------------------
// list_transactions
// ---------------------------------------------------------------------------

function optionalSeconds(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

function listWindow(params: Record<string, unknown>) {
  const limitParam = Number(params.limit);
  const offsetParam = Number(params.offset);
  return {
    from: optionalSeconds(params.from),
    until: optionalSeconds(params.until),
    limit:
      Number.isFinite(limitParam) && limitParam > 0
        ? Math.min(Math.floor(limitParam), MAX_LIST_LIMIT)
        : DEFAULT_LIST_LIMIT,
    offset: Number.isFinite(offsetParam) && offsetParam > 0 ? Math.floor(offsetParam) : 0,
    type:
      params.type === "incoming" || params.type === "outgoing"
        ? (params.type as "incoming" | "outgoing")
        : undefined,
    unpaid: params.unpaid === true,
  };
}

/** Settled, failed or (re)checked state of each issued invoice, persisting what changed. */
async function listIssuedInvoices(
  adapter: IProtocolAdapter,
  issued: NwcIssuedInvoice[],
  window: ReturnType<typeof listWindow>,
  sparkRequests: () => Promise<SparkLightningRequest[]>,
): Promise<NwcTransaction[]> {
  const transactions: NwcTransaction[] = [];
  const patches = new Map<string, NwcInvoicePatch>();
  for (const entry of issued) {
    if (window.from && entry.createdAt < window.from) continue;
    if (window.until && entry.createdAt > window.until) continue;
    let tx: NwcTransaction;
    if (entry.settledAt) {
      tx = incomingTransaction(entry, "settled");
    } else if (entry.failed) {
      tx = incomingTransaction(entry, "failed");
    } else if (isSparkAdapter(adapter)) {
      // One request listing covers every invoice; no per-invoice lookups.
      const requests = await sparkRequests();
      const request = requests.find(
        (r) =>
          r.kind === "receive" &&
          ((!!entry.sparkRequestId && r.requestId === entry.sparkRequestId) ||
            r.invoice.trim().toLowerCase() === entry.invoice.trim().toLowerCase()),
      );
      if (request) {
        const patch = sparkReceivePatch(entry, request);
        if (Object.keys(patch).length > 0) patches.set(entry.paymentHash, patch);
        tx = incomingTransaction({ ...entry, ...patch }, request.state);
      } else {
        tx = incomingTransaction(entry, "pending");
      }
    } else {
      try {
        tx = await lookupIncoming(adapter, entry, true);
      } catch {
        tx = incomingTransaction(entry, "pending");
      }
    }
    if (tx.state === "settled" || window.unpaid) transactions.push(tx);
  }
  await updateNwcIssuedInvoices(patches);
  return transactions;
}

/** Payments made through this connection, completed from the Spark request when there is one. */
async function listOutgoingPayments(
  adapter: IProtocolAdapter,
  entries: NostrDappActivityEntry[],
  sparkRequests: () => Promise<SparkLightningRequest[]>,
): Promise<NwcTransaction[]> {
  const transactions: NwcTransaction[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const hash = entry.result?.paymentHash?.toLowerCase();
    if (!hash || seen.has(hash)) continue;
    seen.add(hash);
    const tx = outgoingFromActivity(entry, hash);
    if (isSparkAdapter(adapter)) {
      const transferId = entry.result?.sparkTransferId?.toLowerCase();
      const request = (await sparkRequests()).find(
        (r) =>
          r.kind === "send" &&
          ((!!transferId && r.transferId?.toLowerCase() === transferId) ||
            (r.paymentHash || decodeBolt11Locally(r.invoice).paymentHash || "").toLowerCase() ===
              hash),
      );
      if (request) {
        const decoded = decodeBolt11Locally(request.invoice);
        tx.invoice = request.invoice;
        tx.description = decoded.description ?? "";
        if (decoded.amountMsat) tx.amount = decoded.amountMsat;
        if (request.feeKnown !== false && request.feeMsat) tx.fees_paid = request.feeMsat;
        if (!tx.preimage && request.preimage) tx.preimage = request.preimage;
        if (decoded.expiresAt) tx.expires_at = decoded.expiresAt;
      }
    }
    transactions.push(tx);
  }
  return transactions;
}

/**
 * NIP-47 list_transactions for one connection: the invoices it issued and the
 * payments it made, never the rest of the wallet's history. Without a
 * connection there is nothing to list.
 */
export async function listNwcTransactions(args: {
  adapter: IProtocolAdapter;
  params: Record<string, unknown>;
  clientPubkey?: string;
}): Promise<{ transactions: NwcTransaction[] }> {
  const { adapter, clientPubkey } = args;
  if (!clientPubkey) return { transactions: [] };
  const window = listWindow(args.params);
  let snapshot: Promise<SparkLightningRequest[]> | undefined;
  const sparkRequests = () => (snapshot ??= listSparkLightningRequests());

  const all: NwcTransaction[] = [];
  if (window.type !== "outgoing") {
    const issued = (await getNwcIssuedInvoices()).filter(
      (entry) => entry.clientPubkey === clientPubkey,
    );
    all.push(...(await listIssuedInvoices(adapter, issued, window, sparkRequests)));
  }
  if (window.type !== "incoming") {
    const paid = (await getNostrDappActivity()).filter(
      (entry) => entry.type === "nwc_payment_paid" && entry.clientPubkey === clientPubkey,
    );
    all.push(...(await listOutgoingPayments(adapter, paid, sparkRequests)));
  }
  const transactions = all
    .filter((tx) => !window.type || tx.type === window.type)
    .filter((tx) => !window.from || tx.created_at >= window.from)
    .filter((tx) => !window.until || tx.created_at <= window.until)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(window.offset, window.offset + window.limit);
  return { transactions };
}
