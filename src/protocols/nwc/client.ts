/**
 * Nostr Wallet Connect (NIP-47) client.
 *
 * Vendored from `kaleido-sdk/nwc` until that SDK version is published; keep the
 * two in sync. Connects to an NWC wallet service (e.g. the KaleidoSwap desktop
 * hub) using a `nostr+walletconnect://` connection string and exposes typed
 * wallet methods. Requests (kind 23194) use NIP-44 when the wallet's kind-13194
 * info event advertises `nip44_v2`, otherwise NIP-04; responses are correlated
 * as kind 23195 over relays. Uses the global `WebSocket` available
 * in the extension popup / service worker.
 */

import {
  SimplePool,
  finalizeEvent,
  getPublicKey,
  nip04,
  nip44,
  type Event,
  type Filter,
} from "nostr-tools";

const NWC_KIND_INFO = 13194;
const NWC_KIND_REQUEST = 23194;
const NWC_KIND_RESPONSE = 23195;
const DEFAULT_TIMEOUT_MS = 60_000;
const INFO_TIMEOUT_MS = 5_000;
const URI_SCHEME = "nostr+walletconnect://";

export type NwcMethod =
  | "kaleido_pay_rgb_invoice"
  | "kaleido_rgb_payment_status"
  | "get_info"
  | "get_balance"
  | "make_invoice"
  | "pay_invoice"
  | "pay_keysend"
  | "lookup_invoice"
  | "list_transactions"
  // KaleidoSwap RLN extensions (raw rgb-lightning-node responses). These mirror
  // the rgb-lightning-node RPC surface so the extension can drive a remote RLN
  // over NWC identically to HTTP. The remote wallet service (e.g. the KaleidoSwap
  // desktop hub) must implement them; calls degrade gracefully when it does not.
  | "rln_node_info"
  | "rln_network_info"
  | "rln_list_assets"
  | "rln_asset_balance"
  | "rln_btc_balance"
  | "rln_rgb_invoice"
  | "rln_decode_rgb_invoice"
  | "rln_send_asset"
  | "rln_list_channels"
  | "rln_get_address"
  | "rln_decode_ln_invoice"
  | "rln_ln_invoice"
  | "rln_send_btc"
  | "rln_send_payment"
  | "rln_keysend"
  | "rln_get_payment"
  | "rln_invoice_status"
  | "rln_list_payments"
  | "rln_list_transfers"
  | "rln_list_transactions"
  | "rln_list_swaps"
  | "rln_list_unspents"
  | "rln_create_utxos"
  | "rln_estimate_fee"
  | "rln_refresh_transfers"
  | "rln_whitelist_swap";

export interface NwcConnectionInfo {
  walletPubkey: string;
  relays: string[];
  secret: string;
  lud16?: string;
}

export interface NwcGetInfoResult {
  alias?: string;
  pubkey?: string;
  network?: string;
  block_height?: number;
  methods: string[];
}

export interface NwcGetBalanceResult {
  balance: number;
}

export interface NwcInvoice {
  type?: "incoming" | "outgoing";
  state?: "pending" | "settled" | "expired" | "failed";
  invoice?: string;
  preimage?: string;
  payment_hash?: string;
  amount?: number;
  fees_paid?: number;
  created_at?: number;
}

export interface NwcPayInvoiceResult {
  preimage: string;
  fees_paid?: number;
}

export class NwcError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "NwcError";
    this.code = code;
  }
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) throw new Error("Invalid hex string");
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function parseNwcUri(uri: string): NwcConnectionInfo {
  const trimmed = uri.trim();
  if (!trimmed.startsWith(URI_SCHEME)) {
    throw new Error("Invalid NWC URI: missing nostr+walletconnect:// scheme");
  }
  const withoutScheme = trimmed.slice(URI_SCHEME.length);
  const queryIndex = withoutScheme.indexOf("?");
  if (queryIndex === -1) throw new Error("Invalid NWC URI: missing query parameters");
  const walletPubkey = withoutScheme.slice(0, queryIndex).toLowerCase();
  const params = new URLSearchParams(withoutScheme.slice(queryIndex + 1));
  const relays = params.getAll("relay").filter(Boolean);
  const secret = params.get("secret") ?? "";
  const lud16 = params.get("lud16") ?? undefined;
  if (!walletPubkey) throw new Error("Invalid NWC URI: missing wallet pubkey");
  if (relays.length === 0) throw new Error("Invalid NWC URI: missing relay");
  if (!secret) throw new Error("Invalid NWC URI: missing secret");
  return { walletPubkey, relays, secret, lud16 };
}

export type NwcEncryption = "nip44" | "nip04";

/** Pick the request encryption from a wallet's kind-13194 info event. */
export function selectNwcEncryption(info: Pick<Event, "tags"> | null): NwcEncryption {
  const advertised = info?.tags.find((tag) => tag[0] === "encryption")?.[1] ?? "";
  return advertised.split(/\s+/).includes("nip44_v2") ? "nip44" : "nip04";
}

export class NWCClient {
  private readonly pool: SimplePool;
  private readonly walletPubkey: string;
  private readonly relays: string[];
  private readonly secretBytes: Uint8Array;
  readonly clientPubkey: string;
  private readonly timeoutMs: number;
  private readonly fixedEncryption?: NwcEncryption;
  private encryptionPromise?: Promise<NwcEncryption>;
  private readonly convKey: Uint8Array;

  constructor(uri: string, options: { timeoutMs?: number; encryption?: NwcEncryption } = {}) {
    const info = parseNwcUri(uri);
    this.walletPubkey = info.walletPubkey;
    this.relays = info.relays;
    this.secretBytes = hexToBytes(info.secret);
    this.clientPubkey = getPublicKey(this.secretBytes);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fixedEncryption = options.encryption;
    this.convKey = nip44.getConversationKey(this.secretBytes, this.walletPubkey);
    this.pool = new SimplePool();
  }

  /**
   * NIP-47: a request without an `encryption` tag is read as NIP-04, so NIP-44
   * is only used (and tagged) when the wallet's info event advertises it.
   */
  private resolveEncryption(): Promise<NwcEncryption> {
    if (this.fixedEncryption) return Promise.resolve(this.fixedEncryption);
    this.encryptionPromise ??= this.pool
      .get(
        this.relays,
        { kinds: [NWC_KIND_INFO], authors: [this.walletPubkey] },
        {
          maxWait: INFO_TIMEOUT_MS,
        },
      )
      .then((info) => {
        if (!info) throw new Error("Wallet encryption info unavailable; retry the request");
        return selectNwcEncryption(info);
      })
      .catch((error) => {
        this.encryptionPromise = undefined;
        throw error;
      });
    return this.encryptionPromise;
  }

  private encryptContent(encryption: NwcEncryption, plaintext: string): string {
    return encryption === "nip44"
      ? nip44.encrypt(plaintext, this.convKey)
      : nip04.encrypt(this.secretBytes, this.walletPubkey, plaintext);
  }

  /** Decrypt a response, detecting the scheme (NIP-04 carries a `?iv=` marker). */
  private decryptContent(payload: string): string {
    return payload.includes("?iv=")
      ? nip04.decrypt(this.secretBytes, this.walletPubkey, payload)
      : nip44.decrypt(payload, this.convKey);
  }

  async request<T>(
    method: NwcMethod,
    params: Record<string, unknown>,
    timeoutMs?: number,
    expiresAt?: number,
  ): Promise<T> {
    const requestTimeoutMs = timeoutMs ?? this.timeoutMs;
    const encryption = await this.resolveEncryption();
    const content = this.encryptContent(encryption, JSON.stringify({ method, params }));
    const reqEvent = finalizeEvent(
      {
        kind: NWC_KIND_REQUEST,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["p", this.walletPubkey],
          ...(expiresAt === undefined ? [] : [["expiration", String(expiresAt)]]),
          ["encryption", encryption === "nip44" ? "nip44_v2" : "nip04"],
        ],
        content,
      },
      this.secretBytes,
    );
    const phoneRequest =
      method === "kaleido_pay_rgb_invoice" || method === "kaleido_rgb_payment_status";
    const filter: Filter = {
      kinds: [NWC_KIND_RESPONSE],
      authors: [this.walletPubkey],
      "#e": [reqEvent.id],
      ...(phoneRequest ? { "#p": [this.clientPubkey] } : {}),
    };

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const sub = this.pool.subscribeMany(this.relays, filter, {
        onevent: (event: Event) => {
          if (settled) return;
          // Phone pairings negotiate NIP-44 out of band. Require the response to
          // this request, from this wallet, encrypted for this specific client.
          if (
            phoneRequest &&
            (event.pubkey !== this.walletPubkey ||
              event.kind !== NWC_KIND_RESPONSE ||
              !event.tags.some(([k, v]) => k === "p" && v === this.clientPubkey) ||
              !event.tags.some(([k, v]) => k === "e" && v === reqEvent.id) ||
              event.content.includes("?iv="))
          )
            return;
          settled = true;
          clearTimeout(timer);
          sub.close();
          try {
            const decrypted = this.decryptContent(event.content);
            const response = JSON.parse(decrypted) as {
              error?: { code: string; message: string } | null;
              result?: T;
              result_type?: string;
            };
            if (phoneRequest && response.result_type !== method)
              throw new Error("Unexpected Rate response");
            if (response.error) {
              reject(new NwcError(response.error.code, response.error.message));
            } else {
              resolve(response.result as T);
            }
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        },
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        sub.close();
        reject(new NwcError("OTHER", `NWC request '${method}' timed out`));
      }, requestTimeoutMs);

      // Fire the request to every relay; failures on individual relays are
      // swallowed (the response — or the timeout — drives resolution).
      for (const pub of this.pool.publish(this.relays, reqEvent)) {
        pub.catch(() => undefined);
      }
    });
  }

  getInfo(): Promise<NwcGetInfoResult> {
    return this.request<NwcGetInfoResult>("get_info", {});
  }

  getBalance(): Promise<NwcGetBalanceResult> {
    return this.request<NwcGetBalanceResult>("get_balance", {});
  }

  makeInvoice(params: {
    amount: number;
    description?: string;
    expiry?: number;
  }): Promise<NwcInvoice> {
    return this.request<NwcInvoice>("make_invoice", { ...params });
  }

  payInvoice(params: { invoice: string; amount?: number }): Promise<NwcPayInvoiceResult> {
    return this.request<NwcPayInvoiceResult>("pay_invoice", { ...params });
  }

  // --- KaleidoSwap RLN extensions (rln_*) — raw rgb-lightning-node responses ---

  rlnNodeInfo(): Promise<unknown> {
    return this.request<unknown>("rln_node_info", {});
  }
  rlnListAssets(params: Record<string, unknown> = {}): Promise<unknown> {
    return this.request<unknown>("rln_list_assets", params);
  }
  rlnAssetBalance(params: { asset_id: string }): Promise<unknown> {
    return this.request<unknown>("rln_asset_balance", params);
  }
  rlnRgbInvoice(params: Record<string, unknown>): Promise<unknown> {
    return this.request<unknown>("rln_rgb_invoice", params);
  }
  rlnDecodeRgbInvoice(params: { invoice: string }): Promise<unknown> {
    return this.request<unknown>("rln_decode_rgb_invoice", params);
  }
  rlnSendAsset(params: Record<string, unknown>): Promise<unknown> {
    return this.request<unknown>("rln_send_asset", params);
  }
  rlnListChannels(): Promise<unknown> {
    return this.request<unknown>("rln_list_channels", {});
  }
  rlnGetAddress(): Promise<unknown> {
    return this.request<unknown>("rln_get_address", {});
  }

  close(): void {
    this.pool.close(this.relays);
  }
}
