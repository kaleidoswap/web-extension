import { validateBolt11Invoice } from "@kaleidoswap/wallet-engine/lightning";
import { sha256 } from "@noble/hashes/sha2.js";
import { hexToBytes } from "@noble/hashes/utils.js";

import {
  clearEncryptedLightningLndCredentials,
  loadDecryptedLightningLndCredentials,
  saveEncryptedLightningLndCredentials,
  type LightningLndCredentials,
} from "@/lib/wallet/credential-store";
import { hasOriginPermission } from "@/lib/runtime/host-permissions";

const INVALID_LND_CONNECTION = "Invalid LND connection details";
const REQUEST_TIMEOUT_MS = 30_000;
const STREAM_TIMEOUT_MS = 60_000;
/** LND refuses a payment without a timeout. Below STREAM_TIMEOUT_MS, so the node answers first. */
const PAYMENT_TIMEOUT_SECONDS = 50;
const MIN_ROUTING_FEE_LIMIT_SATS = 10;
const MAX_JSON_RESPONSE_BYTES = 512 * 1024;
const MAX_STREAM_RESPONSE_BYTES = 512 * 1024;
const MAX_SAFE_SATS_FOR_MSAT = Math.floor(Number.MAX_SAFE_INTEGER / 1000);
const MAX_SAFE_MSAT = BigInt(Number.MAX_SAFE_INTEGER);
const PAYMENT_HASH = /^[0-9a-f]{64}$/i;
const HEX = /^[0-9a-f]+$/i;

export interface LightningLndStatus {
  configured: boolean;
  connected: boolean;
  alias?: string;
  publicKey?: string;
  network?: string;
  errorCode?: string;
}

export type LightningLndErrorCode =
  | "AUTHENTICATION_FAILED"
  | "CONNECTION_CANCELLED"
  | "CONNECT_FAILED"
  | "CREDENTIAL_UNAVAILABLE"
  | "INVALID_AMOUNT"
  | "INVALID_CONNECTION"
  | "INVALID_INVOICE"
  | "INVALID_REQUEST"
  | "MAINNET_DISABLED"
  | "NETWORK_MISMATCH"
  | "NOT_CONNECTED"
  | "PAYMENT_AMBIGUOUS"
  | "PROVIDER_UNAVAILABLE"
  | "UNKNOWN";

export class LightningLndError extends Error {
  readonly code: LightningLndErrorCode;
  readonly retryable: boolean;
  readonly ambiguous: boolean;

  constructor(
    code: LightningLndErrorCode,
    message: string,
    options: { retryable?: boolean; ambiguous?: boolean } = {},
  ) {
    super(message);
    this.name = "LightningLndError";
    this.code = code;
    this.retryable = options.retryable === true && options.ambiguous !== true;
    this.ambiguous = options.ambiguous === true;
  }
}

export interface LightningLndBalanceView {
  balanceMsat: string;
  balanceSats: string;
}

export interface LightningLndInvoiceView {
  paymentHash: string;
  amountMsat?: string;
  amountSats?: string;
  description?: string;
  status: "unpaid" | "paid" | "expired" | "cancelled" | "not-found" | "unknown";
  createdAtUnixSeconds?: number;
  expiresAtUnixSeconds?: number;
  settledAtUnixSeconds?: number;
}

export interface LightningLndCreatedInvoiceView extends LightningLndInvoiceView {
  bolt11: string;
  createdAtUnixSeconds: number;
  expiresAtUnixSeconds: number;
}

export interface LightningLndPaymentView {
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

export type LightningLndHistoryItem =
  | ({ direction: "incoming" } & LightningLndInvoiceView)
  | ({ direction: "outgoing" } & LightningLndPaymentView);

export interface LightningLndHistoryView {
  supported: boolean;
  complete: boolean;
  items: LightningLndHistoryItem[];
}

const DISCONNECTED_STATUS: LightningLndStatus = {
  configured: false,
  connected: false,
};

type FetchLike = typeof fetch;

function invalidLndConnection(): never {
  throw new Error(INVALID_LND_CONNECTION);
}

function hasForbiddenCharacters(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || codePoint === 0x7f;
  });
}

function normalizeBaseUrl(raw: string): string {
  if (typeof raw !== "string") invalidLndConnection();
  const trimmed = raw.trim();
  if (!trimmed || hasForbiddenCharacters(trimmed)) invalidLndConnection();

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    invalidLndConnection();
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname && url.pathname !== "/")
  ) {
    invalidLndConnection();
  }

  return url.origin;
}

function normalizeMacaroon(raw: string): string {
  if (typeof raw !== "string") invalidLndConnection();
  const trimmed = raw.trim().toLowerCase();
  if (
    !trimmed ||
    hasForbiddenCharacters(trimmed) ||
    !HEX.test(trimmed) ||
    trimmed.length % 2 !== 0
  ) {
    invalidLndConnection();
  }
  return trimmed;
}

export function validateLightningLndConnectionInput(input: {
  baseUrl: string;
  macaroon: string;
}): LightningLndCredentials {
  try {
    return {
      baseUrl: normalizeBaseUrl(input.baseUrl),
      macaroon: normalizeMacaroon(input.macaroon),
    };
  } catch {
    throw new Error(INVALID_LND_CONNECTION);
  }
}

function allowedHrpForNetwork(network: string): readonly ("bc" | "tb" | "tbs" | "bcrt" | "sb")[] {
  switch (network) {
    case "bitcoin":
    case "mainnet":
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
      throw new LightningLndError("NETWORK_MISMATCH", "Lightning node network is unsupported");
  }
}

function safePaymentHash(value: unknown): string {
  if (typeof value !== "string" || !PAYMENT_HASH.test(value)) {
    throw new LightningLndError("INVALID_REQUEST", "Invalid Lightning payment hash");
  }
  return value.toLowerCase();
}

/** Hex preimage only when it hashes to `paymentHash`; LND reports all-zero bytes until settled. */
function providerPreimage(value: unknown, paymentHash: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const bytes = PAYMENT_HASH.test(value) ? hexToBytes(value) : readBase64Bytes(value);
  if (bytes?.length !== 32) return undefined;
  return bytesToHex(sha256(bytes)) === paymentHash ? bytesToHex(bytes) : undefined;
}

function providerPaymentHash(value: unknown): string {
  if (typeof value === "string" && PAYMENT_HASH.test(value)) return value.toLowerCase();
  if (typeof value === "string") {
    const bytes = readBase64Bytes(value);
    if (bytes?.length === 32) return bytesToHex(bytes);
  }
  throw new LightningLndError("UNKNOWN", "Lightning node returned an invalid payment hash");
}

function safePositiveSats(value: unknown): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) <= 0 ||
    (value as number) > MAX_SAFE_SATS_FOR_MSAT
  ) {
    throw new LightningLndError(
      "INVALID_AMOUNT",
      "Satoshi amount must be a positive safe integer with an exact millisatoshi conversion",
    );
  }
  return value as number;
}

function safeCanonicalMsat(value: unknown, options: { positive?: boolean } = {}): string {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value)) {
    throw new LightningLndError("UNKNOWN", "Lightning node returned an invalid amount");
  }
  const amount = BigInt(value);
  if ((options.positive && amount <= 0n) || amount > MAX_SAFE_MSAT) {
    throw new LightningLndError("UNKNOWN", "Lightning node returned an unsafe amount");
  }
  return value;
}

function numberLike(value: unknown): bigint | null {
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) return BigInt(value);
  if (Number.isSafeInteger(value) && (value as number) >= 0) return BigInt(value as number);
  return null;
}

function millisatString(params: { msat?: unknown; sat?: unknown }): string | undefined {
  const msat = numberLike(params.msat);
  if (msat != null) return safeCanonicalMsat(msat.toString());
  const sat = numberLike(params.sat);
  if (sat != null) return safeCanonicalMsat((sat * 1000n).toString());
  return undefined;
}

function nsTimestampToSeconds(value: unknown): number | undefined {
  const ns = numberLike(value);
  if (ns == null) return undefined;
  const seconds = ns / 1_000_000_000n;
  const out = Number(seconds);
  return Number.isSafeInteger(out) && out >= 0 ? out : undefined;
}

function safeTimestamp(value: unknown): number | undefined {
  const numeric = numberLike(value);
  if (numeric == null) return undefined;
  const out = Number(numeric);
  return Number.isSafeInteger(out) && out >= 0 ? out : undefined;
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

function msatToExactSatString(value: string): string {
  const amount = BigInt(safeCanonicalMsat(value));
  const whole = amount / 1000n;
  const remainder = amount % 1000n;
  if (remainder === 0n) return whole.toString();
  return `${whole}.${remainder.toString().padStart(3, "0").replace(/0+$/, "")}`;
}

function readBase64Bytes(value: string): Uint8Array | null {
  try {
    return Uint8Array.from(Buffer.from(value, "base64"));
  } catch {
    return null;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function invoiceHashFromRaw(raw: Record<string, unknown>): string | undefined {
  if (typeof raw.r_hash_str === "string" && PAYMENT_HASH.test(raw.r_hash_str)) {
    return raw.r_hash_str.toLowerCase();
  }
  if (typeof raw.payment_hash === "string" && PAYMENT_HASH.test(raw.payment_hash)) {
    return raw.payment_hash.toLowerCase();
  }
  if (typeof raw.r_hash === "string") {
    const bytes = readBase64Bytes(raw.r_hash);
    if (bytes?.length === 32) return bytesToHex(bytes);
  }
  return undefined;
}

function invoiceStatus(raw: Record<string, unknown>): LightningLndInvoiceView["status"] {
  const state = typeof raw.state === "string" ? raw.state.toUpperCase() : undefined;
  if (state === "SETTLED" || raw.settled === true) return "paid";
  if (state === "CANCELED" || state === "CANCELLED") return "cancelled";
  if (state === "OPEN" || state === "ACCEPTED") return "unpaid";
  if (state === "EXPIRED") return "expired";
  return "unknown";
}

function paymentStatus(raw: Record<string, unknown>): LightningLndPaymentView["status"] {
  const state = typeof raw.status === "string" ? raw.status : raw.state;
  const normalized = typeof state === "string" ? state.toUpperCase() : "";
  if (normalized === "SUCCEEDED") return "succeeded";
  if (normalized === "FAILED") return "failed";
  if (normalized === "EXPIRED") return "expired";
  if (normalized === "IN_FLIGHT" || normalized === "INITIATED") return "pending";
  return "unknown";
}

function failureReason(raw: Record<string, unknown>): string | undefined {
  if (typeof raw.failure_reason !== "string") return undefined;
  const cleaned = raw.failure_reason.trim();
  return cleaned && cleaned !== "FAILURE_REASON_NONE" ? cleaned : undefined;
}

function connectError(error: unknown): LightningLndError {
  if (error instanceof LightningLndError) return error;
  return new LightningLndError("CONNECT_FAILED", "Could not connect to the Lightning node");
}

/** LND reads bytes in a REST path as URL-safe base64, not hex. */
function restBytes(hex: string): string {
  const bytes = hex.match(/../g)?.map((pair) => String.fromCharCode(parseInt(pair, 16))) ?? [];
  return btoa(bytes.join("")).replace(/\+/g, "-").replace(/\//g, "_");
}

/** gRPC codes for a lost connection, not for an answer: cancelled, deadline, unavailable. */
const LOST_CONNECTION_CODES = new Set([1, 4, 14]);

/** Whether an error response carries the node's own gRPC status, and not a proxy's page. */
async function isNodeRefusal(response: Response): Promise<boolean> {
  try {
    const body = JSON.parse(await readBoundedText(response, MAX_JSON_RESPONSE_BYTES));
    const code: unknown = body?.error?.code ?? body?.error?.grpc_code;
    return (
      Number.isInteger(code) &&
      (code as number) > 0 &&
      (code as number) <= 16 &&
      !LOST_CONNECTION_CODES.has(code as number)
    );
  } catch {
    return false;
  }
}

function ambiguousPaymentError(): LightningLndError {
  return new LightningLndError(
    "PAYMENT_AMBIGUOUS",
    "Lightning payment outcome is uncertain. Check Activity or look up the payment before taking further action",
    { ambiguous: true },
  );
}

function operationError(
  error: unknown,
  options: { paymentMayHaveStarted?: boolean } = {},
): LightningLndError {
  if (options.paymentMayHaveStarted) {
    // Disconnecting (or a wallet lock) drops the local session; the node may
    // still complete the payment it was handed.
    const cancelled = error instanceof LightningLndError && error.code === "CONNECTION_CANCELLED";
    if (cancelled || !(error instanceof LightningLndError)) return ambiguousPaymentError();
  }
  if (error instanceof LightningLndError) return error;
  return new LightningLndError("PROVIDER_UNAVAILABLE", "Lightning node request failed", {
    retryable: true,
  });
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      throw new LightningLndError(
        "PROVIDER_UNAVAILABLE",
        "Lightning node response exceeded the allowed size",
      );
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text;
}

function parseJsonObject(text: string, invalidMessage: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LightningLndError("PROVIDER_UNAVAILABLE", invalidMessage);
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LightningLndError("PROVIDER_UNAVAILABLE", invalidMessage);
  }
  return parsed as Record<string, unknown>;
}

async function readNdjsonObjects(response: Response): Promise<Record<string, unknown>[]> {
  if (!response.body) {
    throw new LightningLndError(
      "PROVIDER_UNAVAILABLE",
      "Lightning node returned an invalid streaming response",
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const items: Record<string, unknown>[] = [];
  let totalBytes = 0;
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_STREAM_RESPONSE_BYTES) {
      throw new LightningLndError(
        "PROVIDER_UNAVAILABLE",
        "Lightning node response exceeded the allowed size",
      );
    }
    buffer += decoder.decode(value, { stream: true });
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line) items.push(parseJsonObject(line, "Lightning node returned invalid payment data"));
      newlineIndex = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  const tail = buffer.trim();
  if (tail) items.push(parseJsonObject(tail, "Lightning node returned invalid payment data"));
  return items;
}

async function assertLndHostPermission(baseUrl: string): Promise<void> {
  if (!(await hasOriginPermission(baseUrl))) {
    throw new LightningLndError("INVALID_REQUEST", `Missing host permission for ${baseUrl}`);
  }
}

interface ConnectedState {
  credentials: LightningLndCredentials;
  network: string;
  generation: number;
}

export class LightningLndService {
  #credentials: LightningLndCredentials | null = null;
  #status: LightningLndStatus = DISCONNECTED_STATUS;
  #generation = 0;
  #credentialMutation: Promise<void> = Promise.resolve();
  readonly #fetchImpl: FetchLike;
  readonly #nowUnixSeconds: () => number;

  constructor(options: { fetchImpl?: FetchLike; nowUnixSeconds?: () => number } = {}) {
    this.#fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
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
    throw new LightningLndError(
      "CONNECTION_CANCELLED",
      "Lightning node connection attempt was cancelled",
    );
  }

  #assertCurrent(generation: number): void {
    if (generation !== this.#generation) this.#cancelled();
  }

  getStatus(): LightningLndStatus {
    return { ...this.#status };
  }

  #connected(): ConnectedState {
    if (
      !this.#credentials ||
      !this.#status.connected ||
      !this.#status.configured ||
      !this.#status.network
    ) {
      throw new LightningLndError(
        "NOT_CONNECTED",
        "Connect a configured Lightning node before using it",
      );
    }
    return {
      credentials: this.#credentials,
      network: this.#status.network,
      generation: this.#generation,
    };
  }

  async #requestJson(
    credentials: LightningLndCredentials,
    path: string,
    options: {
      method?: "GET" | "POST";
      body?: unknown;
      timeoutMs?: number;
      notFoundAsNull?: boolean;
    } = {},
  ): Promise<Record<string, unknown> | null> {
    let response: Response;
    try {
      response = await this.#fetchImpl(`${credentials.baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers: {
          Accept: "application/json",
          "Grpc-Metadata-macaroon": credentials.macaroon,
          ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new LightningLndError("PROVIDER_UNAVAILABLE", "Lightning node request failed", {
        retryable: true,
      });
    }

    if (response.status === 404 && options.notFoundAsNull) return null;
    if (response.status === 401 || response.status === 403) {
      throw new LightningLndError(
        "AUTHENTICATION_FAILED",
        "Lightning node rejected the provided macaroon",
      );
    }
    if (!response.ok) {
      throw new LightningLndError("PROVIDER_UNAVAILABLE", "Lightning node request failed", {
        retryable: response.status >= 500,
      });
    }

    return parseJsonObject(
      await readBoundedText(response, MAX_JSON_RESPONSE_BYTES),
      "Lightning node returned an invalid response",
    );
  }

  async #requestStream(
    credentials: LightningLndCredentials,
    path: string,
    options: {
      method?: "GET" | "POST";
      body?: unknown;
      notFoundAsNull?: boolean;
      ambiguousOnTransportFailure?: boolean;
    } = {},
  ): Promise<Record<string, unknown>[] | null> {
    let response: Response;
    try {
      response = await this.#fetchImpl(`${credentials.baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers: {
          Accept: "application/json",
          "Grpc-Metadata-macaroon": credentials.macaroon,
          ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
      });
    } catch {
      if (options.ambiguousOnTransportFailure) {
        throw ambiguousPaymentError();
      }
      throw new LightningLndError("PROVIDER_UNAVAILABLE", "Lightning node request failed", {
        retryable: true,
      });
    }

    if (response.status === 404 && options.notFoundAsNull) return null;
    if (response.status === 401 || response.status === 403) {
      throw new LightningLndError(
        "AUTHENTICATION_FAILED",
        "Lightning node rejected the provided macaroon",
      );
    }
    // A proxy can lose the node's answer after passing the payment on. Only the
    // node's own error proves that it refused.
    if (
      options.ambiguousOnTransportFailure &&
      response.status >= 500 &&
      !(await isNodeRefusal(response))
    ) {
      throw ambiguousPaymentError();
    }
    if (!response.ok) {
      throw new LightningLndError("PROVIDER_UNAVAILABLE", "Lightning node request failed", {
        retryable: response.status >= 500,
      });
    }

    try {
      const updates = await readNdjsonObjects(response);
      return updates.map((update) => {
        const result = update.result;
        return result != null && typeof result === "object" && !Array.isArray(result)
          ? (result as Record<string, unknown>)
          : update;
      });
    } catch (error) {
      if (options.ambiguousOnTransportFailure) {
        throw ambiguousPaymentError();
      }
      throw error;
    }
  }

  async #activate(
    credentialsInput: LightningLndCredentials,
    options: { mnemonic?: string; persist: boolean },
  ): Promise<LightningLndStatus> {
    const credentials = validateLightningLndConnectionInput(credentialsInput);
    const generation = ++this.#generation;
    this.#status = DISCONNECTED_STATUS;

    try {
      await assertLndHostPermission(credentials.baseUrl);
      this.#assertCurrent(generation);
      const getInfo = await this.#requestJson(credentials, "/v1/getinfo");
      this.#assertCurrent(generation);
      if (!getInfo) {
        throw new LightningLndError("CONNECT_FAILED", "Could not connect to the Lightning node");
      }

      const publicKey = safeDescription(getInfo.identity_pubkey);
      const alias = safeDescription(getInfo.alias);
      const chains = Array.isArray(getInfo.chains) ? getInfo.chains : [];
      const chain = chains.find(
        (entry) =>
          entry != null &&
          typeof entry === "object" &&
          (entry as { chain?: unknown }).chain === "bitcoin",
      ) as { network?: unknown } | undefined;
      const network = safeDescription(chain?.network);
      if (!network) {
        throw new LightningLndError("CONNECT_FAILED", "Could not connect to the Lightning node");
      }
      if (network === "bitcoin" || network === "mainnet") {
        throw new LightningLndError(
          "MAINNET_DISABLED",
          "Direct LND mainnet connections are disabled",
        );
      }
      allowedHrpForNetwork(network);

      if (options.persist) {
        await this.#mutateCredential(async () => {
          this.#assertCurrent(generation);
          if (!options.mnemonic) {
            throw new LightningLndError(
              "CREDENTIAL_UNAVAILABLE",
              "Lightning node credentials are unavailable",
            );
          }
          await saveEncryptedLightningLndCredentials(credentials, options.mnemonic);
          this.#assertCurrent(generation);
        });
      }

      this.#assertCurrent(generation);
      this.#credentials = credentials;
      this.#status = {
        configured: true,
        connected: true,
        ...(alias ? { alias } : {}),
        ...(publicKey ? { publicKey } : {}),
        network,
      };
      return this.getStatus();
    } catch (error) {
      if (error instanceof LightningLndError && error.code === "CONNECTION_CANCELLED") {
        throw error;
      }
      this.#credentials = null;
      this.#status = {
        configured: false,
        connected: false,
        errorCode: connectError(error).code,
      };
      throw connectError(error);
    }
  }

  async connect(params: {
    baseUrl: string;
    macaroon: string;
    mnemonic: string;
  }): Promise<LightningLndStatus> {
    return this.#activate(
      validateLightningLndConnectionInput({
        baseUrl: params.baseUrl,
        macaroon: params.macaroon,
      }),
      { mnemonic: params.mnemonic, persist: true },
    );
  }

  async restore(mnemonic: string): Promise<LightningLndStatus> {
    const generation = ++this.#generation;
    this.#status = DISCONNECTED_STATUS;
    const credentials = await loadDecryptedLightningLndCredentials(mnemonic);
    this.#assertCurrent(generation);
    if (!credentials) return this.getStatus();
    this.#generation = generation - 1;
    return this.#activate(credentials, { persist: false });
  }

  async disconnect(params: { forget: boolean }): Promise<LightningLndStatus> {
    this.#generation += 1;
    this.#credentials = null;
    this.#status = DISCONNECTED_STATUS;
    if (params.forget) {
      await this.#mutateCredential(async () => {
        await clearEncryptedLightningLndCredentials();
      });
    }
    return this.getStatus();
  }

  async getBalance(): Promise<LightningLndBalanceView> {
    const { credentials, generation } = this.#connected();
    try {
      const response = await this.#requestJson(credentials, "/v1/balance/channels");
      this.#assertCurrent(generation);
      if (!response) {
        throw new LightningLndError("PROVIDER_UNAVAILABLE", "Lightning node request failed");
      }
      const localBalance =
        response.local_balance != null && typeof response.local_balance === "object"
          ? (response.local_balance as Record<string, unknown>)
          : response;
      const balanceMsat = millisatString({
        msat: localBalance.msat ?? response.balance_msat,
        sat: localBalance.sat ?? response.balance,
      });
      if (!balanceMsat) {
        throw new LightningLndError("UNKNOWN", "Lightning node returned an invalid balance");
      }
      return { balanceMsat, balanceSats: msatToExactSatString(balanceMsat) };
    } catch (error) {
      throw operationError(error);
    }
  }

  async createInvoice(params: {
    amountSats: number;
    description?: string;
    expirySeconds?: number;
    requestId: string;
  }): Promise<LightningLndCreatedInvoiceView> {
    const { credentials, generation, network } = this.#connected();
    const amountSats = safePositiveSats(params.amountSats);
    if (typeof params.requestId !== "string" || !params.requestId) {
      throw new LightningLndError("INVALID_REQUEST", "Invoice request id is required");
    }
    const description = safeDescription(params.description);
    try {
      const response = await this.#requestJson(credentials, "/v1/invoices", {
        method: "POST",
        body: {
          value: amountSats,
          ...(description ? { memo: description } : {}),
          ...(params.expirySeconds != null ? { expiry: params.expirySeconds } : {}),
        },
      });
      this.#assertCurrent(generation);
      if (!response || typeof response.payment_request !== "string") {
        throw new LightningLndError("UNKNOWN", "Lightning node did not return a usable invoice");
      }
      const createdAtUnixSeconds = this.#nowUnixSeconds();
      const decoded = validateBolt11Invoice(response.payment_request, {
        allowedHrps: allowedHrpForNetwork(network),
        nowUnixSeconds: createdAtUnixSeconds,
        allowExpired: true,
      });
      const decodedSats = decoded.amountSat == null ? null : BigInt(decoded.amountSat);
      if (
        decodedSats === null ||
        decodedSats !== BigInt(amountSats) ||
        decoded.amountMsat == null
      ) {
        throw new LightningLndError("UNKNOWN", "Lightning node returned an invalid invoice amount");
      }
      const expiresAtUnixSeconds = createdAtUnixSeconds + (params.expirySeconds ?? 3600);
      return {
        paymentHash: decoded.paymentHash,
        bolt11: response.payment_request,
        amountMsat: decoded.amountMsat,
        amountSats: String(decoded.amountSat),
        ...(description ? { description } : {}),
        status: "unpaid",
        createdAtUnixSeconds,
        expiresAtUnixSeconds,
      };
    } catch (error) {
      throw operationError(error);
    }
  }

  async lookupInvoice(params: { paymentHash: string }): Promise<LightningLndInvoiceView> {
    const { credentials, generation, network } = this.#connected();
    const paymentHash = safePaymentHash(params.paymentHash);
    try {
      const response = await this.#requestJson(credentials, `/v1/invoice/${paymentHash}`, {
        notFoundAsNull: true,
      });
      this.#assertCurrent(generation);
      if (!response) {
        return { paymentHash, status: "not-found" };
      }
      const amountMsat = millisatString({ msat: response.value_msat, sat: response.value });
      let decodedHash: string | undefined;
      if (typeof response.payment_request === "string") {
        const decoded = validateBolt11Invoice(response.payment_request, {
          allowedHrps: allowedHrpForNetwork(network),
          nowUnixSeconds: this.#nowUnixSeconds(),
          allowExpired: true,
        });
        decodedHash = decoded.paymentHash;
      }
      if (decodedHash && decodedHash !== paymentHash) {
        throw new LightningLndError("UNKNOWN", "Lightning invoice identity does not match");
      }
      return {
        paymentHash,
        ...(amountMsat ? { amountMsat, amountSats: msatToExactSatString(amountMsat) } : {}),
        ...(safeDescription(response.memo) ? { description: safeDescription(response.memo) } : {}),
        status: invoiceStatus(response),
        ...(safeTimestamp(response.creation_date) != null
          ? { createdAtUnixSeconds: safeTimestamp(response.creation_date) }
          : {}),
        ...(safeTimestamp(response.creation_date) != null && safeTimestamp(response.expiry) != null
          ? {
              expiresAtUnixSeconds:
                (safeTimestamp(response.creation_date) as number) +
                (safeTimestamp(response.expiry) as number),
            }
          : {}),
        ...(safeTimestamp(response.settle_date) != null
          ? { settledAtUnixSeconds: safeTimestamp(response.settle_date) }
          : {}),
      };
    } catch (error) {
      throw operationError(error);
    }
  }

  /** `withPreimage` is for Activity history only; pay/lookup results stay preimage-free. */
  #paymentView(
    raw: Record<string, unknown>,
    options: { withPreimage?: boolean } = {},
  ): LightningLndPaymentView {
    const paymentHash = providerPaymentHash(raw.payment_hash);
    const amountMsat = millisatString({ msat: raw.value_msat, sat: raw.value_sat });
    const feeMsat = millisatString({
      msat:
        raw.fee_msat ??
        (raw.payment_route != null &&
        typeof raw.payment_route === "object" &&
        "total_fees_msat" in (raw.payment_route as Record<string, unknown>)
          ? (raw.payment_route as Record<string, unknown>).total_fees_msat
          : undefined),
      sat: raw.fee_sat,
    });
    const preimage = options.withPreimage
      ? providerPreimage(raw.payment_preimage, paymentHash)
      : undefined;
    return {
      paymentHash,
      ...(amountMsat ? { amountMsat, amountSats: msatToExactSatString(amountMsat) } : {}),
      ...(feeMsat ? { feeMsat, feeSats: msatToExactSatString(feeMsat) } : {}),
      status: paymentStatus(raw),
      ...(nsTimestampToSeconds(raw.creation_time_ns) != null
        ? { createdAtUnixSeconds: nsTimestampToSeconds(raw.creation_time_ns) }
        : {}),
      ...(safeTimestamp(raw.settle_time) != null
        ? { settledAtUnixSeconds: safeTimestamp(raw.settle_time) }
        : {}),
      ...(failureReason(raw) ? { failureReason: failureReason(raw) } : {}),
      ...(preimage ? { preimage } : {}),
    };
  }

  async payInvoice(params: {
    bolt11: string;
    amountSats?: number;
    requestId: string;
  }): Promise<LightningLndPaymentView> {
    const { credentials, generation, network } = this.#connected();
    if (typeof params.requestId !== "string" || !params.requestId) {
      throw new LightningLndError("INVALID_REQUEST", "Payment request id is required");
    }
    if (typeof params.bolt11 !== "string" || !params.bolt11.trim()) {
      throw new LightningLndError("INVALID_INVOICE", "BOLT11 invoice is required");
    }
    let decoded: ReturnType<typeof validateBolt11Invoice>;
    try {
      decoded = validateBolt11Invoice(params.bolt11.trim(), {
        allowedHrps: allowedHrpForNetwork(network),
        nowUnixSeconds: this.#nowUnixSeconds(),
      });
    } catch {
      throw new LightningLndError("INVALID_INVOICE", "BOLT11 invoice is invalid");
    }
    if (decoded.amountMsat == null || decoded.amountSat == null) {
      throw new LightningLndError("INVALID_AMOUNT", "Lightning invoice amount is required");
    }
    if (
      params.amountSats != null &&
      BigInt(safePositiveSats(params.amountSats)) !== BigInt(decoded.amountSat)
    ) {
      throw new LightningLndError("INVALID_AMOUNT", "Lightning invoice amount does not match");
    }

    try {
      const updates = await this.#requestStream(credentials, "/v2/router/send", {
        method: "POST",
        body: {
          payment_request: params.bolt11.trim(),
          timeout_seconds: PAYMENT_TIMEOUT_SECONDS,
          // Without a limit LND only tries routes that charge no fee.
          fee_limit_sat: String(
            Math.max(MIN_ROUTING_FEE_LIMIT_SATS, Math.ceil(Number(decoded.amountSat) / 100)),
          ),
          no_inflight_updates: true,
        },
        ambiguousOnTransportFailure: true,
      });
      this.#assertCurrent(generation);
      const finalUpdate = updates?.at(-1);
      if (!finalUpdate) {
        throw ambiguousPaymentError();
      }
      let payment: LightningLndPaymentView;
      try {
        payment = this.#paymentView(finalUpdate);
      } catch {
        // The node took the payment but its answer is unreadable.
        throw ambiguousPaymentError();
      }
      if (
        payment.paymentHash !== decoded.paymentHash ||
        payment.status === "pending" ||
        payment.status === "unknown"
      ) {
        throw ambiguousPaymentError();
      }
      return payment;
    } catch (error) {
      throw operationError(error, { paymentMayHaveStarted: true });
    }
  }

  async lookupPayment(params: { paymentHash: string }): Promise<LightningLndPaymentView> {
    const { credentials, generation } = this.#connected();
    const paymentHash = safePaymentHash(params.paymentHash);
    try {
      const updates = await this.#requestStream(
        credentials,
        `/v2/router/track/${restBytes(paymentHash)}?no_inflight_updates=true`,
        { notFoundAsNull: true },
      );
      this.#assertCurrent(generation);
      const finalUpdate = updates?.at(-1);
      if (!finalUpdate) return { paymentHash, status: "not-found" };
      const payment = this.#paymentView(finalUpdate);
      if (payment.paymentHash !== paymentHash) {
        throw new LightningLndError("UNKNOWN", "Lightning node returned a different payment");
      }
      return payment;
    } catch (error) {
      throw operationError(error);
    }
  }

  #invoiceViewFromList(
    raw: Record<string, unknown>,
    network: string,
  ): LightningLndInvoiceView | null {
    let paymentHash = invoiceHashFromRaw(raw);
    let decodedAmountMsat: string | undefined;
    if (typeof raw.payment_request === "string") {
      const decoded = validateBolt11Invoice(raw.payment_request, {
        allowedHrps: allowedHrpForNetwork(network),
        nowUnixSeconds: this.#nowUnixSeconds(),
        allowExpired: true,
      });
      paymentHash ??= decoded.paymentHash;
      decodedAmountMsat = decoded.amountMsat ?? undefined;
    }
    if (!paymentHash) return null;
    const amountMsat =
      decodedAmountMsat ?? millisatString({ msat: raw.value_msat, sat: raw.value });
    const createdAt = safeTimestamp(raw.creation_date);
    const expiry = safeTimestamp(raw.expiry);
    const settledAt = safeTimestamp(raw.settle_date);
    return {
      paymentHash,
      ...(amountMsat ? { amountMsat, amountSats: msatToExactSatString(amountMsat) } : {}),
      ...(safeDescription(raw.memo) ? { description: safeDescription(raw.memo) } : {}),
      status: invoiceStatus(raw),
      ...(createdAt != null ? { createdAtUnixSeconds: createdAt } : {}),
      ...(createdAt != null && expiry != null ? { expiresAtUnixSeconds: createdAt + expiry } : {}),
      ...(settledAt != null ? { settledAtUnixSeconds: settledAt } : {}),
    };
  }

  async listHistory(params: { limit: number; offset?: number }): Promise<LightningLndHistoryView> {
    const { credentials, generation, network } = this.#connected();
    const limit = params.limit;
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 50) {
      throw new LightningLndError("INVALID_REQUEST", "History limit must be between 1 and 50");
    }
    const offset = params.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new LightningLndError("INVALID_REQUEST", "History offset must be non-negative");
    }

    try {
      const [invoiceResponse, paymentResponse] = await Promise.all([
        this.#requestJson(
          credentials,
          `/v1/invoices?reversed=true&num_max_invoices=${limit}&index_offset=${offset}`,
        ),
        this.#requestJson(
          credentials,
          `/v1/payments?reversed=true&max_payments=${limit}&index_offset=${offset}&include_incomplete=true&count_total_payments=false&omit_hops=true`,
        ),
      ]);
      this.#assertCurrent(generation);

      const items: LightningLndHistoryItem[] = [];
      let complete = true;
      const invoices = Array.isArray(invoiceResponse?.invoices) ? invoiceResponse.invoices : [];
      for (const invoice of invoices) {
        if (invoice == null || typeof invoice !== "object") {
          complete = false;
          continue;
        }
        try {
          const view = this.#invoiceViewFromList(invoice as Record<string, unknown>, network);
          if (!view) {
            complete = false;
            continue;
          }
          items.push({ direction: "incoming", ...view });
        } catch {
          complete = false;
        }
      }

      const payments = Array.isArray(paymentResponse?.payments) ? paymentResponse.payments : [];
      for (const payment of payments) {
        if (payment == null || typeof payment !== "object") {
          complete = false;
          continue;
        }
        try {
          items.push({
            direction: "outgoing",
            ...this.#paymentView(payment as Record<string, unknown>, { withPreimage: true }),
          });
        } catch {
          complete = false;
        }
      }

      items.sort((left, right) => {
        const leftTimestamp =
          left.direction === "incoming"
            ? (left.settledAtUnixSeconds ?? left.createdAtUnixSeconds ?? 0)
            : (left.settledAtUnixSeconds ?? left.createdAtUnixSeconds ?? 0);
        const rightTimestamp =
          right.direction === "incoming"
            ? (right.settledAtUnixSeconds ?? right.createdAtUnixSeconds ?? 0)
            : (right.settledAtUnixSeconds ?? right.createdAtUnixSeconds ?? 0);
        return rightTimestamp - leftTimestamp;
      });

      return {
        supported: true,
        complete,
        items: items.slice(0, limit),
      };
    } catch (error) {
      throw operationError(error);
    }
  }
}

export const lightningLndService = new LightningLndService();
