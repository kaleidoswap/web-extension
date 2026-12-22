/**
 * NWC-backed RLN client — makes a remote RGB Lightning Node reachable over
 * Nostr Wallet Connect (NIP-47) look like the SDK's HTTP `RlnClient`.
 *
 * `RgbAdapter` and the background routes funnel every node RPC through
 * `kaleidoClientManager.getClient().rln.*`. In NWC mode the manager swaps that
 * `.rln` for an instance of this class, so the ~30 adapter methods + the direct
 * `client.rln.*` calls in routes/assets keep working unchanged. Each method
 * translates to a single `NWCClient` request and returns the **raw
 * rgb-lightning-node response shape** the converters in `./converters.ts`
 * already expect — no remapping downstream.
 *
 * Unlike the standalone NwcConnect screen (which opens/closes a relay pool per
 * action), this holds ONE persistent `NWCClient` for the lifetime of the
 * connection; it is closed by `kaleidoClientManager.reset()`.
 *
 * Graceful degradation: the remote wallet service (e.g. the KaleidoSwap
 * desktop hub) must implement the `rln_*` extension methods. When it doesn't,
 * the connect probe (`getNodeInfo`) falls back to the standard NWC `get_info`
 * so connecting still succeeds, and read/list operations return empty shapes
 * rather than throwing. Node-management operations that have no NWC equivalent
 * (backup, lock/unlock, etc.) throw a typed `UNSUPPORTED_OVER_NWC` error — the
 * remote node owns its own seed and lifecycle.
 */

import { RGB_LN_PROXY_ENDPOINT } from "@/lib/config";
import { NWCClient, NwcError, type NwcMethod } from "@/protocols/nwc/client";
import { ProtocolError } from "../types/base";

/** Lightning payments can take a while; give them more headroom than reads. */
const PAYMENT_TIMEOUT_MS = 90_000;
/** Reads/RPCs default — short enough to surface a dead relay quickly. */
const DEFAULT_TIMEOUT_MS = 30_000;

const EMPTY_BALANCE = { settled: 0, future: 0, spendable: 0 } as const;

function unsupported(operation: string): never {
  throw new ProtocolError(
    `"${operation}" is not available over Nostr Wallet Connect — manage it on the node directly.`,
    "RGB_LN",
    "UNSUPPORTED_OVER_NWC",
  );
}

/** True when an error indicates the remote service doesn't implement the method. */
function isUnsupportedError(err: unknown): boolean {
  if (err instanceof NwcError) {
    const code = err.code?.toUpperCase?.() ?? "";
    if (code === "NOT_IMPLEMENTED" || code === "NOT_SUPPORTED") return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("not implemented") ||
    msg.includes("not supported") ||
    msg.includes("unsupported") ||
    msg.includes("unknown method") ||
    msg.includes("unknown nwc method")
  );
}

export class NwcRlnClient {
  private readonly nwc: NWCClient;

  constructor(uri: string) {
    // NIP-44 by default (the connection string is validated by the caller).
    this.nwc = new NWCClient(uri, { timeoutMs: DEFAULT_TIMEOUT_MS });
  }

  private req<T>(
    method: NwcMethod,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<T> {
    return this.nwc.request<T>(method, params, timeoutMs);
  }

  // ── Node info / network ───────────────────────────────────────────────────

  async getNodeInfo(): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_node_info");
    } catch (err) {
      if (!isUnsupportedError(err)) throw err;
      // Fall back to the standard NWC capability event so connecting still
      // succeeds against a wallet that doesn't expose the rln_* extensions.
      // Explicit defaults come AFTER the spread so missing fields stay defined.
      const info = await this.nwc.getInfo();
      return {
        ...info,
        pubkey: info.pubkey ?? "",
        alias: info.alias ?? "",
        num_channels: 0,
        num_peers: 0,
      };
    }
  }

  async getNetworkInfo(): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_network_info");
    } catch (err) {
      if (!isUnsupportedError(err)) throw err;
      const info = await this.nwc.getInfo();
      return { network: info.network ?? "", height: info.block_height ?? 0 };
    }
  }

  // ── Balances / assets (read path — degrade to empty when unsupported) ──────

  async listAssets(): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_list_assets");
    } catch (err) {
      if (isUnsupportedError(err)) return { nia: [], uda: [], cfa: [] };
      throw err;
    }
  }

  async getBtcBalance(skipSync = false): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_btc_balance", { skip_sync: skipSync });
    } catch (err) {
      if (isUnsupportedError(err))
        return { vanilla: { ...EMPTY_BALANCE }, colored: { ...EMPTY_BALANCE } };
      throw err;
    }
  }

  getAssetBalance(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>("rln_asset_balance", body);
  }

  async listChannels(): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_list_channels");
    } catch (err) {
      if (isUnsupportedError(err)) return { channels: [] };
      throw err;
    }
  }

  async listPayments(): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_list_payments");
    } catch (err) {
      if (isUnsupportedError(err)) return { payments: [] };
      throw err;
    }
  }

  async listTransfers(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_list_transfers", body);
    } catch (err) {
      // `unsupported: true` lets evidence-based callers (submission-state)
      // tell "the wallet has no transfers" apart from "the wallet can't say".
      if (isUnsupportedError(err)) return { transfers: [], unsupported: true };
      throw err;
    }
  }

  async listTransactions(request: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_list_transactions", request);
    } catch (err) {
      if (isUnsupportedError(err)) return { transactions: [] };
      throw err;
    }
  }

  async listSwaps(): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_list_swaps");
    } catch (err) {
      if (isUnsupportedError(err)) return { maker: [], taker: [] };
      throw err;
    }
  }

  async listUnspents(): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_list_unspents");
    } catch (err) {
      if (isUnsupportedError(err)) return { unspents: [] };
      throw err;
    }
  }

  // ── Addresses / invoices ───────────────────────────────────────────────────

  getAddress(): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>("rln_get_address");
  }

  async createLNInvoice(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_ln_invoice", body);
    } catch (err) {
      // BTC (no asset) invoices can fall back to the standard NWC make_invoice.
      if (!isUnsupportedError(err) || body.asset_id) throw err;
      const inv = await this.nwc.makeInvoice({
        amount: Number(body.amt_msat ?? 0),
        expiry: body.expiry_sec as number | undefined,
      });
      return { invoice: inv.invoice ?? "", payment_hash: inv.payment_hash ?? "" };
    }
  }

  decodeLNInvoice(body: Record<string, unknown> | string): Promise<Record<string, unknown>> {
    const invoice = typeof body === "string" ? body : (body.invoice as string);
    return this.req<Record<string, unknown>>("rln_decode_ln_invoice", { invoice });
  }

  createRgbInvoice(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const endpoints = body.transport_endpoints;
    if (!Array.isArray(endpoints) || endpoints.length === 0) {
      body = {
        ...body,
        transport_endpoints: [RGB_LN_PROXY_ENDPOINT],
      };
    }
    return this.req<Record<string, unknown>>("rln_rgb_invoice", body);
  }

  decodeRgbInvoice(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>("rln_decode_rgb_invoice", body);
  }

  getInvoiceStatus(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>("rln_invoice_status", body);
  }

  // ── Payments (longer timeout) ──────────────────────────────────────────────

  async sendPayment(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    try {
      return await this.req<Record<string, unknown>>("rln_send_payment", body, PAYMENT_TIMEOUT_MS);
    } catch (err) {
      if (!isUnsupportedError(err) || body.asset_id) throw err;
      const res = await this.nwc.payInvoice({
        invoice: String(body.invoice ?? ""),
        amount: body.amt_msat as number | undefined,
      });
      return {
        payment_hash: "",
        payment_preimage: res.preimage,
        status: "Succeeded",
        fee_msat: res.fees_paid ?? 0,
      };
    }
  }

  keysend(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>("rln_keysend", body, PAYMENT_TIMEOUT_MS);
  }

  getPayment(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>("rln_get_payment", body);
  }

  // ── On-chain / RGB sends ───────────────────────────────────────────────────

  sendRgb(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (body.expiration_timestamp == null) {
      body = { ...body, expiration_timestamp: Math.floor(Date.now() / 1000) + 86400 };
    }
    return this.req<Record<string, unknown>>("rln_send_asset", body, PAYMENT_TIMEOUT_MS);
  }

  sendBtc(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>("rln_send_btc", body, PAYMENT_TIMEOUT_MS);
  }

  createUtxos(body: Record<string, unknown> = {}): Promise<void> {
    return this.req<void>("rln_create_utxos", body, PAYMENT_TIMEOUT_MS);
  }

  estimateFee(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>("rln_estimate_fee", body);
  }

  // RLN 0.7.1 made `filter` mandatory on /refreshtransfers — a body without it is
  // rejected with a 400 before the node syncs anything, so no incoming transfer
  // ever settles. An empty `filter` refreshes every pending transfer, matching the
  // pre-0.7.1 behaviour.
  //
  // The required fields are written last rather than spread-merged underneath,
  // because `body` is an untyped `Record` here: a caller passing an explicit
  // `filter: undefined` would survive a `{ ...defaults, ...body }` merge and
  // reintroduce the 400. `??` makes the invariant hold for any input.
  refreshTransfers(body: Record<string, unknown> = {}): Promise<void> {
    return this.req<void>("rln_refresh_transfers", {
      ...body,
      filter: body.filter ?? [],
      skip_sync: body.skip_sync ?? false,
    });
  }

  // ── Swaps (taker side) ─────────────────────────────────────────────────────

  whitelistSwap(body: Record<string, unknown> | string): Promise<void> {
    const params = typeof body === "string" ? { swapstring: body } : body;
    return this.req<void>("rln_whitelist_swap", params);
  }

  // ── Node management — owned by the remote node, not exposed over NWC ───────

  // `async` so the synchronous throw surfaces as a rejected promise (callers
  // `await` these).
  async backup(): Promise<void> {
    unsupported("Node backup");
  }
  async restore(): Promise<void> {
    unsupported("Node restore");
  }
  async initWallet(): Promise<void> {
    unsupported("Node init");
  }
  async unlockWallet(): Promise<void> {
    unsupported("Node unlock");
  }
  async lockWallet(): Promise<void> {
    unsupported("Node lock");
  }
  async changePassword(): Promise<void> {
    unsupported("Change node password");
  }
  async shutdown(): Promise<void> {
    unsupported("Node shutdown");
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  close(): void {
    this.nwc.close();
  }
}
