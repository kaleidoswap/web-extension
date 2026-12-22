import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import {
  LightningPaymentError,
  type LightningInvoice,
  type LightningPayment,
  type LightningPaymentErrorCode,
  validateBolt11Invoice,
} from "@kaleidoswap/wallet-engine/lightning";
import {
  NwcLightningPayments,
  type NwcPaymentsClient,
} from "@kaleidoswap/wallet-engine/lightning/nwc";
import { NWCClient } from "kaleido-sdk/nwc";
import {
  clearEncryptedLightningNwcUri,
  loadDecryptedLightningNwcUri,
  saveEncryptedLightningNwcUri,
} from "@/lib/wallet/credential-store";

const INVALID_NWC_CONNECTION = "Invalid NWC connection string";
const HEX_32_BYTES = /^[0-9a-f]{64}$/i;
const ALLOWED_QUERY_KEYS = new Set(["relay", "secret", "lud16"]);

function invalidNwcConnection(): never {
  throw new Error(INVALID_NWC_CONNECTION);
}

function validateRelay(value: string): void {
  let relay: URL;
  try {
    relay = new URL(value);
  } catch {
    invalidNwcConnection();
  }

  if (relay.username || relay.password || relay.hash) invalidNwcConnection();
  if (relay.protocol === "wss:") return;
  if (
    relay.protocol === "ws:" &&
    (relay.hostname === "localhost" || relay.hostname === "127.0.0.1")
  ) {
    return;
  }
  invalidNwcConnection();
}

/** Validate a funds-controlling NIP-47 URI without reflecting it in errors. */
export function validateLightningNwcUri(value: string): string {
  if (typeof value !== "string") invalidNwcConnection();
  const normalized = value.trim();
  const hasForbiddenCharacter = [...normalized].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || codePoint === 0x7f || /\s/u.test(character);
  });
  if (!normalized || hasForbiddenCharacter) invalidNwcConnection();

  let uri: URL;
  try {
    uri = new URL(normalized);
  } catch {
    invalidNwcConnection();
  }

  if (
    uri.protocol !== "nostr+walletconnect:" ||
    uri.username ||
    uri.password ||
    uri.port ||
    uri.pathname ||
    uri.hash ||
    !HEX_32_BYTES.test(uri.hostname)
  ) {
    invalidNwcConnection();
  }

  for (const key of uri.searchParams.keys()) {
    if (!ALLOWED_QUERY_KEYS.has(key)) invalidNwcConnection();
  }
  const relays = uri.searchParams.getAll("relay");
  const secrets = uri.searchParams.getAll("secret");
  const lud16 = uri.searchParams.getAll("lud16");
  if (
    relays.length === 0 ||
    relays.some((relay) => !relay) ||
    secrets.length !== 1 ||
    !HEX_32_BYTES.test(secrets[0] ?? "") ||
    lud16.length > 1 ||
    (lud16.length === 1 && !lud16[0])
  ) {
    invalidNwcConnection();
  }
  for (const relay of relays) validateRelay(relay);
  return normalized;
}

export interface LightningNwcStatus {
  configured: boolean;
  connected: boolean;
  network?: string;
  capabilities?: string[];
  errorCode?: string;
}

export type LightningNwcErrorCode =
  | "CONNECT_FAILED"
  | "CONNECTION_CANCELLED"
  | "CREDENTIAL_UNAVAILABLE"
  | "DUPLICATE_REQUEST"
  | "MAINNET_DISABLED"
  | LightningPaymentErrorCode;

export class LightningNwcError extends Error {
  readonly code: LightningNwcErrorCode;
  readonly retryable: boolean;
  readonly ambiguous: boolean;

  constructor(
    code: LightningNwcErrorCode,
    message: string,
    options: { retryable?: boolean; ambiguous?: boolean } = {},
  ) {
    super(message);
    this.name = "LightningNwcError";
    this.code = code;
    this.retryable = options.retryable === true && options.ambiguous !== true;
    this.ambiguous = options.ambiguous === true;
  }
}

export interface LightningNwcTransactionReference {
  direction: "incoming" | "outgoing";
  paymentHash: string;
}

export interface LightningNwcConnection extends Pick<
  NwcLightningPayments,
  "getNetwork" | "getCapabilities" | "createInvoice" | "payInvoice" | "lookupPayment" | "close"
> {
  lookupInvoice(request: { paymentHash: string }): Promise<
    Omit<LightningInvoice, "bolt11" | "createdAtUnixSeconds" | "expiresAtUnixSeconds"> & {
      bolt11?: string;
      createdAtUnixSeconds?: number;
      expiresAtUnixSeconds?: number;
    }
  >;
  getBalanceMsat(): Promise<string>;
  listTransactionReferences(params: { limit: number; offset: number }): Promise<{
    complete: boolean;
    references: LightningNwcTransactionReference[];
  }>;
}

type Connection = LightningNwcConnection;
type ConnectionFactory = (params: {
  connectionUri: string;
  requestTimeoutMs: number;
}) => Connection;

type RawNwcClient = NwcPaymentsClient & {
  getBalance(): Promise<unknown>;
};

type LookupInvoice = Omit<
  LightningInvoice,
  "bolt11" | "createdAtUnixSeconds" | "expiresAtUnixSeconds"
> & {
  bolt11?: string;
  createdAtUnixSeconds?: number;
  expiresAtUnixSeconds?: number;
};

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_SAFE_SATS_FOR_MSAT = Math.floor(Number.MAX_SAFE_INTEGER / 1000);
const PAYMENT_HASH = /^[0-9a-f]{64}$/i;
const MAX_IDEMPOTENCY_RECORDS = 100;
const IDEMPOTENCY_RECORD_RETENTION_MS = 24 * 60 * 60 * 1_000;

function sanitizedOperationError(
  error: unknown,
  options: { paymentMayHaveStarted?: boolean } = {},
): LightningNwcError {
  if (error instanceof LightningNwcError) return error;
  if (error instanceof LightningPaymentError) {
    const ambiguous =
      options.paymentMayHaveStarted === true && error.code === "UNKNOWN" ? true : error.ambiguous;
    const code = ambiguous ? "PAYMENT_AMBIGUOUS" : error.code;
    return new LightningNwcError(
      code,
      code === "PAYMENT_AMBIGUOUS"
        ? "Lightning payment outcome is ambiguous; check status before taking further action"
        : error.message,
      { retryable: ambiguous ? false : error.retryable, ambiguous },
    );
  }
  if (options.paymentMayHaveStarted) {
    return new LightningNwcError(
      "PAYMENT_AMBIGUOUS",
      "Lightning payment outcome is ambiguous; check status before taking further action",
      { ambiguous: true },
    );
  }
  return new LightningNwcError("PROVIDER_UNAVAILABLE", "Lightning wallet request failed", {
    retryable: true,
  });
}

function safePaymentHash(value: unknown): string {
  if (typeof value !== "string" || !PAYMENT_HASH.test(value)) {
    throw new LightningNwcError("INVALID_REQUEST", "Invalid Lightning payment hash");
  }
  return value.toLowerCase();
}

function safePositiveSats(value: unknown): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) <= 0 ||
    (value as number) > MAX_SAFE_SATS_FOR_MSAT
  ) {
    throw new LightningNwcError(
      "INVALID_AMOUNT",
      "Satoshi amount must be a positive safe integer with an exact millisatoshi conversion",
    );
  }
  return value as number;
}

function satsToMsat(value: number): string {
  return (BigInt(safePositiveSats(value)) * 1000n).toString();
}

function safeCanonicalMsat(value: unknown, options: { positive?: boolean } = {}): string {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value)) {
    throw new LightningNwcError("UNKNOWN", "Lightning wallet returned an invalid amount");
  }
  const amount = BigInt(value);
  if ((options.positive && amount <= 0n) || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new LightningNwcError("UNKNOWN", "Lightning wallet returned an unsafe amount");
  }
  return value;
}

/** Exact decimal sats, retaining sub-satoshi precision when the provider reports it. */
export function msatToExactSatString(value: string): string {
  const amount = BigInt(safeCanonicalMsat(value));
  const whole = amount / 1000n;
  const remainder = amount % 1000n;
  if (remainder === 0n) return whole.toString();
  return `${whole}.${remainder.toString().padStart(3, "0").replace(/0+$/, "")}`;
}

function safeTimestamp(value: unknown, field: string): number | undefined {
  if (value == null) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new LightningNwcError("UNKNOWN", `Lightning wallet returned an invalid ${field}`);
  }
  return value as number;
}

function safeDescription(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = [...value]
    .map((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 0x1f || codePoint === 0x7f ? " " : character;
    })
    .join("")
    .trim()
    .slice(0, 500);
  return cleaned || undefined;
}

function allowedHrpForNetwork(network: string): readonly ("bc" | "tb" | "tbs" | "bcrt" | "sb")[] {
  switch (network) {
    case "bitcoin":
      return ["bc"];
    case "testnet":
    case "testnet4":
      return ["tb"];
    case "signet":
    case "signetcustom":
      return ["tb", "tbs"];
    case "regtest":
      return ["bcrt"];
    case "simnet":
      return ["sb"];
    default:
      throw new LightningNwcError("NETWORK_MISMATCH", "Lightning wallet network is unsupported");
  }
}

function mapRawNwcError(error: unknown): LightningPaymentError {
  const code =
    error != null && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code)
      : undefined;
  if (code === "NOT_IMPLEMENTED") {
    return new LightningPaymentError(
      "METHOD_UNSUPPORTED",
      "Lightning wallet does not support this operation",
    );
  }
  if (code === "UNAUTHORIZED" || code === "RESTRICTED") {
    return new LightningPaymentError(
      "AUTHENTICATION_FAILED",
      "Lightning wallet rejected authorization",
    );
  }
  return new LightningPaymentError("PROVIDER_UNAVAILABLE", "Lightning wallet request failed", {
    retryable: true,
  });
}

function rawNwcObject(value: unknown, operation: string): Record<string, unknown> {
  if (value == null || typeof value !== "object") {
    throw new LightningPaymentError("UNKNOWN", `NWC ${operation} returned an invalid response`);
  }
  return value as Record<string, unknown>;
}

function rawNwcMsat(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new LightningPaymentError("UNKNOWN", "NWC amount is not a safe non-negative integer");
  }
  return value === 0 ? undefined : String(value);
}

function rawNwcTimestamp(value: unknown, field: string): number | undefined {
  if (value == null) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new LightningPaymentError("UNKNOWN", `NWC ${field} is invalid`);
  }
  return value as number;
}

function rawInvoiceStatus(value: unknown): LightningInvoice["status"] {
  if (value === "settled") return "paid";
  if (value === "expired") return "expired";
  if (value === "failed") return "cancelled";
  if (value === "pending") return "unpaid";
  return "unknown";
}

async function lookupRawNwcInvoice(params: {
  client: RawNwcClient;
  payments: NwcLightningPayments;
  paymentHash: string;
}): Promise<LookupInvoice> {
  const requestedHash = safePaymentHash(params.paymentHash);
  let raw: Record<string, unknown>;
  try {
    raw = rawNwcObject(
      await params.client.lookupInvoice({ payment_hash: requestedHash }),
      "invoice lookup",
    );
  } catch (error) {
    if (error instanceof LightningPaymentError || error instanceof LightningNwcError) {
      throw error;
    }
    throw mapRawNwcError(error);
  }

  if (raw.type != null && raw.type !== "incoming") {
    throw new LightningPaymentError(
      "PAYMENT_NOT_FOUND",
      "NWC lookup did not return an incoming invoice",
    );
  }
  // The request and signed NWC response already bind this read to the requested
  // hash. When BOLT11 is absent, retain that public identity: some providers
  // omit the redundant field and some bridges substitute an internal payment
  // id. When BOLT11 is present below, its independently decoded hash must match.

  const providerAmount = rawNwcMsat(raw.amount);
  const createdAtUnixSeconds = rawNwcTimestamp(raw.created_at, "invoice creation time");
  const expiresAtUnixSeconds = rawNwcTimestamp(raw.expires_at, "invoice expiry");
  const settledAtUnixSeconds = rawNwcTimestamp(raw.settled_at, "invoice settlement time");
  let bolt11: string | undefined;
  let decodedAmount: string | undefined;

  if (typeof raw.invoice === "string") {
    const network = await params.payments.getNetwork();
    const decoded = validateBolt11Invoice(raw.invoice, {
      allowedHrps: allowedHrpForNetwork(network.networkId),
      nowUnixSeconds: Math.floor(Date.now() / 1000),
      allowExpired: true,
    });
    if (decoded.paymentHash !== requestedHash) {
      throw new LightningPaymentError("UNKNOWN", "NWC invoice identity does not match the lookup");
    }
    if (
      providerAmount != null &&
      decoded.amountMsat != null &&
      providerAmount !== decoded.amountMsat
    ) {
      throw new LightningPaymentError(
        "INVALID_AMOUNT",
        "NWC invoice amount does not match its BOLT11",
      );
    }
    bolt11 = raw.invoice;
    decodedAmount = decoded.amountMsat;
  }

  return {
    ...(bolt11 ? { bolt11 } : {}),
    paymentHash: requestedHash,
    ...((decodedAmount ?? providerAmount) ? { amountMsat: decodedAmount ?? providerAmount } : {}),
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    status: rawInvoiceStatus(raw.state),
    ...(createdAtUnixSeconds != null ? { createdAtUnixSeconds } : {}),
    ...(expiresAtUnixSeconds != null ? { expiresAtUnixSeconds } : {}),
    ...(settledAtUnixSeconds != null ? { settledAtUnixSeconds } : {}),
  };
}

function createDefaultConnection(params: {
  connectionUri: string;
  requestTimeoutMs: number;
}): Connection {
  const client = new NWCClient(params.connectionUri, {
    timeoutMs: params.requestTimeoutMs,
  }) as RawNwcClient;
  const payments = new NwcLightningPayments({
    connectionUri: params.connectionUri,
    requestTimeoutMs: params.requestTimeoutMs,
    clientFactory: () => client,
  });

  return {
    getNetwork: () => payments.getNetwork(),
    getCapabilities: () => payments.getCapabilities(),
    createInvoice: (request) => payments.createInvoice(request),
    payInvoice: (request) => payments.payInvoice(request),
    lookupInvoice: (request) =>
      lookupRawNwcInvoice({ client, payments, paymentHash: request.paymentHash }),
    lookupPayment: (request) => payments.lookupPayment(request),
    getBalanceMsat: async () => {
      try {
        const result = await client.getBalance();
        const balance =
          result != null && typeof result === "object" && "balance" in result
            ? (result as { balance?: unknown }).balance
            : undefined;
        if (!Number.isSafeInteger(balance) || (balance as number) < 0) {
          throw new LightningPaymentError(
            "UNKNOWN",
            "Lightning wallet returned an invalid balance",
          );
        }
        return String(balance);
      } catch (error) {
        if (error instanceof LightningPaymentError) throw error;
        throw mapRawNwcError(error);
      }
    },
    listTransactionReferences: async ({ limit, offset }) => {
      let raw: unknown;
      try {
        raw = await client.listTransactions({ limit, offset });
      } catch (error) {
        throw mapRawNwcError(error);
      }
      if (!Array.isArray(raw)) {
        throw new LightningPaymentError("UNKNOWN", "Lightning wallet returned invalid history");
      }
      const references: LightningNwcTransactionReference[] = [];
      const seen = new Set<string>();
      let complete = true;
      for (const entry of raw) {
        if (entry == null || typeof entry !== "object") {
          complete = false;
          continue;
        }
        const direction = (entry as { type?: unknown }).type;
        const hash = (entry as { payment_hash?: unknown }).payment_hash;
        if ((direction !== "incoming" && direction !== "outgoing") || typeof hash !== "string") {
          complete = false;
          continue;
        }
        if (!PAYMENT_HASH.test(hash)) {
          complete = false;
          continue;
        }
        const normalizedHash = hash.toLowerCase();
        const key = `${direction}:${normalizedHash}`;
        if (seen.has(key)) continue;
        seen.add(key);
        references.push({ direction, paymentHash: normalizedHash });
        if (references.length >= limit) break;
      }
      return { complete, references };
    },
    close: () => payments.close(),
  };
}

export interface LightningNwcBalanceView {
  balanceMsat: string;
  balanceSats: string;
}

export interface LightningNwcInvoiceView {
  paymentHash: string;
  amountMsat?: string;
  amountSats?: string;
  description?: string;
  status: "unpaid" | "paid" | "expired" | "cancelled" | "not-found" | "unknown";
  createdAtUnixSeconds?: number;
  expiresAtUnixSeconds?: number;
  settledAtUnixSeconds?: number;
}

export interface LightningNwcCreatedInvoiceView extends LightningNwcInvoiceView {
  bolt11: string;
  createdAtUnixSeconds: number;
  expiresAtUnixSeconds: number;
}

export interface LightningNwcPaymentView {
  paymentHash: string;
  amountMsat?: string;
  amountSats?: string;
  feeMsat?: string;
  feeSats?: string;
  status: "pending" | "succeeded" | "failed" | "expired" | "not-found" | "unknown";
  createdAtUnixSeconds?: number;
  settledAtUnixSeconds?: number;
  failureReason?: string;
  preimage?: string;
}

export type LightningNwcHistoryItem =
  | ({ direction: "incoming" } & LightningNwcInvoiceView)
  | ({ direction: "outgoing" } & LightningNwcPaymentView);

export interface LightningNwcHistoryView {
  supported: boolean;
  complete: boolean;
  items: LightningNwcHistoryItem[];
}

interface PaymentRecord {
  fingerprint: string;
  promise?: Promise<LightningNwcPaymentView>;
  result?: LightningNwcPaymentView;
  error?: LightningNwcError;
  completedAtMs?: number;
}

interface InvoiceRecord {
  fingerprint: string;
  promise?: Promise<LightningNwcCreatedInvoiceView>;
  error?: LightningNwcError;
  completedAtMs?: number;
}

const DISCONNECTED_STATUS: LightningNwcStatus = {
  configured: false,
  connected: false,
};

export class LightningNwcService {
  #connection: Connection | null = null;
  #status: LightningNwcStatus = DISCONNECTED_STATUS;
  #generation = 0;
  #credentialMutation: Promise<void> = Promise.resolve();
  readonly #connectionFactory: ConnectionFactory;
  readonly #nowUnixSeconds: () => number;
  readonly #paymentRecords = new Map<string, PaymentRecord>();
  readonly #invoiceRecords = new Map<string, InvoiceRecord>();

  constructor(
    options: { connectionFactory?: ConnectionFactory; nowUnixSeconds?: () => number } = {},
  ) {
    this.#connectionFactory = options.connectionFactory ?? createDefaultConnection;
    this.#nowUnixSeconds = options.nowUnixSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  #mutateCredential<T>(mutation: () => Promise<T>): Promise<T> {
    const result = this.#credentialMutation.then(mutation);
    this.#credentialMutation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  #cancelled(): never {
    throw new LightningNwcError(
      "CONNECTION_CANCELLED",
      "Lightning wallet connection attempt was cancelled",
    );
  }

  getStatus(): LightningNwcStatus {
    return {
      ...this.#status,
      ...(this.#status.capabilities ? { capabilities: [...this.#status.capabilities] } : {}),
    };
  }

  #connected(): { connection: Connection; generation: number; network: string } {
    if (!this.#connection || !this.#status.connected || !this.#status.configured) {
      throw new LightningNwcError(
        "NOT_CONNECTED",
        "Connect a configured Lightning wallet before using it",
      );
    }
    if (!this.#status.network) {
      throw new LightningNwcError("NETWORK_MISMATCH", "Lightning wallet network is unavailable");
    }
    return {
      connection: this.#connection,
      generation: this.#generation,
      network: this.#status.network,
    };
  }

  #assertCurrent(connection: Connection, generation: number): void {
    if (connection !== this.#connection || generation !== this.#generation) this.#cancelled();
  }

  #trimRecords<T extends { promise?: Promise<unknown>; completedAtMs?: number }>(
    records: Map<string, T>,
  ): void {
    if (records.size <= MAX_IDEMPOTENCY_RECORDS) return;
    const expiredBefore = Date.now() - IDEMPOTENCY_RECORD_RETENTION_MS;
    for (const [requestId, record] of records) {
      if (records.size <= MAX_IDEMPOTENCY_RECORDS) return;
      if (record.promise || record.completedAtMs == null || record.completedAtMs > expiredBefore) {
        continue;
      }
      records.delete(requestId);
    }
  }

  async getBalance(): Promise<LightningNwcBalanceView> {
    const { connection, generation } = this.#connected();
    try {
      const balanceMsat = safeCanonicalMsat(await connection.getBalanceMsat());
      this.#assertCurrent(connection, generation);
      return { balanceMsat, balanceSats: msatToExactSatString(balanceMsat) };
    } catch (error) {
      if (error instanceof LightningNwcError && error.code === "CONNECTION_CANCELLED") {
        throw error;
      }
      throw sanitizedOperationError(error);
    }
  }

  async createInvoice(params: {
    amountSats: number;
    description?: string;
    expirySeconds?: number;
    requestId: string;
  }): Promise<LightningNwcCreatedInvoiceView> {
    const amountMsat = satsToMsat(params.amountSats);
    const description = safeDescription(params.description);
    if (typeof params.requestId !== "string" || !params.requestId) {
      throw new LightningNwcError("INVALID_REQUEST", "Invoice request id is required");
    }
    const fingerprint = JSON.stringify([
      amountMsat,
      description ?? null,
      params.expirySeconds ?? null,
    ]);
    const existing = this.#invoiceRecords.get(params.requestId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new LightningNwcError(
          "DUPLICATE_REQUEST",
          "Invoice request id was already used for different details",
        );
      }
      if (existing.promise) return existing.promise;
      throw (
        existing.error ??
        new LightningNwcError("DUPLICATE_REQUEST", "Invoice request was already completed")
      );
    }

    const { connection, generation } = this.#connected();
    const operation = (async () => {
      try {
        const invoice = await connection.createInvoice({
          amountMsat,
          ...(description ? { description } : {}),
          ...(params.expirySeconds != null ? { expirySeconds: params.expirySeconds } : {}),
          requestId: params.requestId,
        });
        this.#assertCurrent(connection, generation);
        if (invoice.status !== "unpaid" || invoice.amountMsat !== amountMsat) {
          throw new LightningNwcError(
            "UNKNOWN",
            "Lightning wallet did not return a usable unpaid invoice",
          );
        }
        const view = this.#invoiceView(invoice);
        if (view.createdAtUnixSeconds == null || view.expiresAtUnixSeconds == null) {
          throw new LightningNwcError("UNKNOWN", "Lightning invoice timing is unavailable");
        }
        return {
          ...view,
          bolt11: invoice.bolt11,
          createdAtUnixSeconds: view.createdAtUnixSeconds,
          expiresAtUnixSeconds: view.expiresAtUnixSeconds,
        };
      } catch (error) {
        throw sanitizedOperationError(error);
      }
    })();
    const record: InvoiceRecord = { fingerprint, promise: operation };
    this.#invoiceRecords.set(params.requestId, record);
    this.#trimRecords(this.#invoiceRecords);
    void operation.then(
      () => {
        delete record.promise;
        record.completedAtMs = Date.now();
        record.error = new LightningNwcError(
          "DUPLICATE_REQUEST",
          "Invoice request was already completed",
        );
      },
      (error: unknown) => {
        delete record.promise;
        record.completedAtMs = Date.now();
        record.error = sanitizedOperationError(error);
      },
    );
    return operation;
  }

  async payInvoice(params: {
    bolt11: string;
    amountSats?: number;
    requestId: string;
  }): Promise<LightningNwcPaymentView> {
    const { connection, generation, network } = this.#connected();
    if (network === "bitcoin") {
      throw new LightningNwcError("MAINNET_DISABLED", "Lightning mainnet payments are disabled");
    }
    if (typeof params.bolt11 !== "string" || !params.bolt11.trim()) {
      throw new LightningNwcError("INVALID_INVOICE", "BOLT11 invoice is required");
    }
    if (typeof params.requestId !== "string" || !params.requestId) {
      throw new LightningNwcError("INVALID_REQUEST", "Payment request id is required");
    }

    let decoded: ReturnType<typeof validateBolt11Invoice>;
    try {
      decoded = validateBolt11Invoice(params.bolt11.trim(), {
        allowedHrps: allowedHrpForNetwork(network),
        nowUnixSeconds: this.#nowUnixSeconds(),
      });
    } catch (error) {
      throw sanitizedOperationError(error);
    }
    if (decoded.amountMsat == null || decoded.amountSat == null) {
      throw new LightningNwcError(
        "AMOUNT_REQUIRED",
        "Amountless or sub-satoshi Lightning invoices are not supported",
      );
    }
    const decodedSats = BigInt(decoded.amountSat);
    if (decodedSats <= 0n || decodedSats > BigInt(MAX_SAFE_SATS_FOR_MSAT)) {
      throw new LightningNwcError(
        "INVALID_AMOUNT",
        "Lightning invoice amount is outside the safe payment range",
      );
    }
    const amountSats =
      params.amountSats == null ? Number(decodedSats) : safePositiveSats(params.amountSats);
    const amountMsat = satsToMsat(amountSats);
    if (decoded.amountMsat !== amountMsat) {
      throw new LightningNwcError(
        "INVALID_AMOUNT",
        "Payment amount does not exactly match the BOLT11 invoice",
      );
    }

    const fingerprint = `${decoded.paymentHash}:${amountMsat}`;
    const existing = this.#paymentRecords.get(params.requestId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new LightningNwcError(
          "DUPLICATE_REQUEST",
          "Payment request id was already used for different details",
        );
      }
      if (existing.promise) return existing.promise;
      if (existing.result) return existing.result;
      throw existing.error!;
    }

    const operation = (async () => {
      try {
        const payment = await connection.payInvoice({
          bolt11: params.bolt11.trim(),
          amountMsat,
          requestId: params.requestId,
        });
        if (connection !== this.#connection || generation !== this.#generation) {
          throw new LightningNwcError(
            "PAYMENT_AMBIGUOUS",
            "Lightning payment outcome is ambiguous; check status before taking further action",
            { ambiguous: true },
          );
        }
        if (payment.status !== "succeeded" || payment.paymentHash !== decoded.paymentHash) {
          throw new LightningNwcError(
            "PAYMENT_AMBIGUOUS",
            "Lightning payment was not proven successful; check status before taking further action",
            { ambiguous: true },
          );
        }
        return this.#paymentView(payment, { requireAmountMsat: amountMsat });
      } catch (error) {
        throw sanitizedOperationError(error, { paymentMayHaveStarted: true });
      }
    })();
    const record: PaymentRecord = { fingerprint, promise: operation };
    this.#paymentRecords.set(params.requestId, record);
    this.#trimRecords(this.#paymentRecords);
    void operation.then(
      (result) => {
        delete record.promise;
        record.completedAtMs = Date.now();
        record.result = result;
      },
      (error: unknown) => {
        delete record.promise;
        record.completedAtMs = Date.now();
        record.error = sanitizedOperationError(error, { paymentMayHaveStarted: true });
      },
    );
    return operation;
  }

  async lookupInvoice(params: { paymentHash: string }): Promise<LightningNwcInvoiceView> {
    const paymentHash = safePaymentHash(params.paymentHash);
    const { connection, generation } = this.#connected();
    try {
      const invoice = await connection.lookupInvoice({ paymentHash });
      this.#assertCurrent(connection, generation);
      return this.#invoiceView(invoice);
    } catch (error) {
      throw sanitizedOperationError(error);
    }
  }

  async lookupPayment(params: { paymentHash: string }): Promise<LightningNwcPaymentView> {
    const paymentHash = safePaymentHash(params.paymentHash);
    const { connection, generation } = this.#connected();
    try {
      const payment = await connection.lookupPayment({ paymentHash });
      this.#assertCurrent(connection, generation);
      return this.#paymentView(payment);
    } catch (error) {
      throw sanitizedOperationError(error);
    }
  }

  async listHistory(params: { limit: number; offset?: number }): Promise<LightningNwcHistoryView> {
    const limit = params.limit;
    const offset = params.offset ?? 0;
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 50) {
      throw new LightningNwcError("INVALID_REQUEST", "History limit must be 1 to 50");
    }
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new LightningNwcError(
        "INVALID_REQUEST",
        "History offset must be a non-negative safe integer",
      );
    }
    const { connection, generation } = this.#connected();
    let referencePage: {
      complete: boolean;
      references: LightningNwcTransactionReference[];
    };
    try {
      referencePage = await connection.listTransactionReferences({ limit, offset });
      this.#assertCurrent(connection, generation);
    } catch (error) {
      const sanitized = sanitizedOperationError(error);
      if (sanitized.code === "METHOD_UNSUPPORTED") {
        return { supported: false, complete: true, items: [] };
      }
      throw sanitized;
    }

    const settled = await Promise.allSettled(
      referencePage.references.map(async (reference): Promise<LightningNwcHistoryItem> => {
        if (reference.direction === "incoming") {
          const invoice = await connection.lookupInvoice({ paymentHash: reference.paymentHash });
          return { direction: "incoming", ...this.#invoiceView(invoice) };
        }
        const payment = await connection.lookupPayment({ paymentHash: reference.paymentHash });
        // Proof of payment for the Activity detail; pay/lookup results stay preimage-free.
        return { direction: "outgoing", ...this.#paymentView(payment, { withPreimage: true }) };
      }),
    );
    this.#assertCurrent(connection, generation);
    const items = settled.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    items.sort((a, b) => {
      const aTime = a.settledAtUnixSeconds ?? a.createdAtUnixSeconds ?? 0;
      const bTime = b.settledAtUnixSeconds ?? b.createdAtUnixSeconds ?? 0;
      return bTime - aTime;
    });
    return {
      supported: true,
      complete: referencePage.complete && settled.every((result) => result.status === "fulfilled"),
      items,
    };
  }

  #invoiceView(invoice: LookupInvoice): LightningNwcInvoiceView {
    const paymentHash = safePaymentHash(invoice.paymentHash);
    const amountMsat =
      invoice.amountMsat == null
        ? undefined
        : safeCanonicalMsat(invoice.amountMsat, { positive: true });
    const createdAtUnixSeconds = safeTimestamp(
      invoice.createdAtUnixSeconds,
      "invoice creation time",
    );
    const expiresAtUnixSeconds = safeTimestamp(invoice.expiresAtUnixSeconds, "invoice expiry");
    const statuses = new Set(["unpaid", "paid", "expired", "cancelled", "not-found", "unknown"]);
    if (!statuses.has(invoice.status)) {
      throw new LightningNwcError("UNKNOWN", "Lightning invoice status is invalid");
    }
    return {
      paymentHash,
      ...(amountMsat ? { amountMsat, amountSats: msatToExactSatString(amountMsat) } : {}),
      ...(safeDescription(invoice.description)
        ? { description: safeDescription(invoice.description) }
        : {}),
      status: invoice.status,
      ...(createdAtUnixSeconds != null ? { createdAtUnixSeconds } : {}),
      ...(expiresAtUnixSeconds != null ? { expiresAtUnixSeconds } : {}),
      ...(safeTimestamp(invoice.settledAtUnixSeconds, "invoice settlement time") != null
        ? {
            settledAtUnixSeconds: safeTimestamp(
              invoice.settledAtUnixSeconds,
              "invoice settlement time",
            ),
          }
        : {}),
    };
  }

  #paymentView(
    payment: LightningPayment,
    options: { requireAmountMsat?: string; withPreimage?: boolean } = {},
  ): LightningNwcPaymentView {
    const paymentHash = safePaymentHash(payment.paymentHash);
    const amountMsat =
      payment.amountMsat == null
        ? undefined
        : safeCanonicalMsat(payment.amountMsat, { positive: true });
    if (options.requireAmountMsat != null && amountMsat !== options.requireAmountMsat) {
      throw new LightningNwcError("PAYMENT_AMBIGUOUS", "Lightning payment amount was not proven", {
        ambiguous: true,
      });
    }
    const feeMsat = payment.feeMsat == null ? undefined : safeCanonicalMsat(payment.feeMsat);
    const statuses = new Set(["pending", "succeeded", "failed", "expired", "not-found", "unknown"]);
    if (!statuses.has(payment.status)) {
      throw new LightningNwcError("UNKNOWN", "Lightning payment status is invalid");
    }
    return {
      paymentHash,
      ...(amountMsat ? { amountMsat, amountSats: msatToExactSatString(amountMsat) } : {}),
      ...(feeMsat ? { feeMsat, feeSats: msatToExactSatString(feeMsat) } : {}),
      status: payment.status,
      ...(safeTimestamp(payment.createdAtUnixSeconds, "payment creation time") != null
        ? {
            createdAtUnixSeconds: safeTimestamp(
              payment.createdAtUnixSeconds,
              "payment creation time",
            ),
          }
        : {}),
      ...(safeTimestamp(payment.settledAtUnixSeconds, "payment settlement time") != null
        ? {
            settledAtUnixSeconds: safeTimestamp(
              payment.settledAtUnixSeconds,
              "payment settlement time",
            ),
          }
        : {}),
      ...(safeDescription(payment.failureReason)
        ? { failureReason: safeDescription(payment.failureReason) }
        : {}),
      ...(options.withPreimage &&
      payment.preimage &&
      PAYMENT_HASH.test(payment.preimage) &&
      bytesToHex(sha256(hexToBytes(payment.preimage))) === payment.paymentHash.toLowerCase()
        ? { preimage: payment.preimage.toLowerCase() }
        : {}),
    };
  }

  async disconnect(params: { forget: boolean }): Promise<LightningNwcStatus> {
    this.#generation += 1;
    const connection = this.#connection;
    this.#connection = null;
    try {
      connection?.close();
    } catch {
      // The service state is disconnected even if provider cleanup faults.
    }
    this.#status = {
      configured: params.forget ? false : this.#status.configured,
      connected: false,
    };
    if (params.forget) {
      await this.#mutateCredential(() => clearEncryptedLightningNwcUri());
    }
    return this.getStatus();
  }

  async restore(mnemonic: string): Promise<LightningNwcStatus> {
    const generation = ++this.#generation;
    const storedUri = await loadDecryptedLightningNwcUri(mnemonic);
    if (generation !== this.#generation) this.#cancelled();
    if (!storedUri) {
      this.#status = DISCONNECTED_STATUS;
      return this.getStatus();
    }

    let connectionUri: string;
    try {
      connectionUri = validateLightningNwcUri(storedUri);
    } catch {
      this.#status = {
        configured: true,
        connected: false,
        errorCode: "CREDENTIAL_UNAVAILABLE",
      };
      throw new LightningNwcError(
        "CREDENTIAL_UNAVAILABLE",
        "Stored Lightning wallet credential is unavailable",
      );
    }
    this.#status = { configured: true, connected: false };
    return this.#establish({ connectionUri, mnemonic, generation, persist: false });
  }

  async connect(params: { connectionUri: string; mnemonic: string }): Promise<LightningNwcStatus> {
    const connectionUri = validateLightningNwcUri(params.connectionUri);
    const generation = ++this.#generation;
    return this.#establish({ ...params, connectionUri, generation, persist: true });
  }

  async #establish(params: {
    connectionUri: string;
    mnemonic: string;
    generation: number;
    persist: boolean;
  }): Promise<LightningNwcStatus> {
    const { connectionUri, generation } = params;
    const previousStatus = this.getStatus();
    let connection: Connection | null = null;
    let network: Awaited<ReturnType<Connection["getNetwork"]>>;
    let capabilities: Awaited<ReturnType<Connection["getCapabilities"]>>;
    try {
      connection = this.#connectionFactory({
        connectionUri,
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
      });
      [network, capabilities] = await Promise.all([
        connection.getNetwork(),
        connection.getCapabilities(),
      ]);
      if (generation !== this.#generation) this.#cancelled();
      if (params.persist) {
        const persisted = await this.#mutateCredential(async () => {
          if (generation !== this.#generation) return false;
          await saveEncryptedLightningNwcUri(connectionUri, params.mnemonic);
          return generation === this.#generation;
        });
        if (!persisted) this.#cancelled();
      }
    } catch (error) {
      try {
        connection?.close();
      } catch {
        // The candidate is already unusable; never expose teardown details.
      }
      if (error instanceof LightningNwcError) throw error;
      if (generation === this.#generation) {
        this.#status = { ...previousStatus, errorCode: "CONNECT_FAILED" };
      }
      throw new LightningNwcError("CONNECT_FAILED", "Could not connect to the Lightning wallet");
    }

    try {
      this.#connection?.close();
    } catch {
      // The successfully probed replacement remains authoritative.
    }
    this.#connection = connection;
    this.#status = {
      configured: true,
      connected: true,
      network: network.networkId,
      capabilities: Object.entries(capabilities)
        .filter(([, supported]) => supported === true)
        .map(([capability]) => capability)
        .sort(),
    };
    return this.getStatus();
  }
}

export const lightningNwcService = new LightningNwcService();
