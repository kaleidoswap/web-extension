import { log } from "@/lib/log";
import { DAPP_REQUEST_TIMEOUT_MS } from "@/lib/confirmation-timing";
import {
  DAPP_QUEUE_WAIT_MS,
  MAX_WAITING_BULK_DAPP_REQUESTS,
  MAX_WAITING_DAPP_REQUESTS,
} from "@/lib/runtime/dapp-request-queue";
import type { NostrProvider, NostrSignedEvent, NostrUnsignedEvent } from "@/types/globals";

// Injected script — provides window.webln and window.webbtc
// to web pages. Loaded as a web-accessible resource by src/content.ts.

export {};

(function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // Bridge constants
  // ---------------------------------------------------------------------------
  const APP = "KaleidoSwap";
  const REQ_TYPE = "RGB_LIGHTNING_REQUEST";
  const RES_TYPE = "RGB_LIGHTNING_RESPONSE";
  const EVT_TYPE = "RGB_LIGHTNING_EVENT";

  // ---------------------------------------------------------------------------
  // Spec errors — WebLN dApps inspect `err.code` to distinguish user-reject
  // from internal failure.
  // ---------------------------------------------------------------------------
  class ProviderError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
      this.name = "ProviderError";
    }
  }

  // crypto.randomUUID is only exposed in secure contexts; plain-http dApps
  // (LAN / Tailscale dev hosts) still get getRandomValues.
  function randomId(): string {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  // ---------------------------------------------------------------------------
  // Request bridge
  //
  // The isolated content script serializes requests so it can enforce the queue
  // and report actual waiting calls to the wallet's confirmation popup.
  // ---------------------------------------------------------------------------
  type Pending = {
    resolve: (v: Record<string, unknown>) => void;
    reject: (e: unknown) => void;
    timer: ReturnType<typeof setTimeout>;
  };

  const pending = new Map<string, Pending>();
  type ProviderListener = (...args: unknown[]) => void;
  const eventBus = new Map<string, Set<ProviderListener>>();

  function addProviderListener(event: string, listener: ProviderListener): void {
    if (!eventBus.has(event)) eventBus.set(event, new Set());
    eventBus.get(event)!.add(listener);
  }

  function removeProviderListener(event: string, listener: ProviderListener): void {
    eventBus.get(event)?.delete(listener);
  }

  function noop() {
    /* intentionally empty */
  }

  // A wallet's list call must hand a page an array (WebRGB SPEC §4). The
  // node's own envelope varies, so unwrap it here rather than making every
  // dApp do it.
  function asArray(value: unknown, key: string): unknown[] {
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") {
      const wrapped = (value as Record<string, unknown>)[key];
      if (Array.isArray(wrapped)) return wrapped;
    }
    return [];
  }

  function methodsFromResponse(r: Record<string, unknown>, fallback: string[]): string[] {
    return Array.isArray(r.methods) && r.methods.every((m) => typeof m === "string")
      ? (r.methods as string[])
      : fallback;
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.origin !== window.location.origin) return;

    const d = event.data;
    if (!d || typeof d !== "object") return;
    if (d.application !== APP) return;

    if (d.type === RES_TYPE) {
      if (typeof d.requestId !== "string") return;
      const p = pending.get(d.requestId);
      if (!p) return;
      pending.delete(d.requestId);
      clearTimeout(p.timer);
      if (d.error) {
        const message =
          (typeof d.error === "object" &&
            d.error !== null &&
            (d.error as { message?: unknown }).message) ||
          d.error;
        const code =
          (typeof d.error === "object" &&
            d.error !== null &&
            (d.error as { code?: unknown }).code) ||
          undefined;
        p.reject(
          new ProviderError(String(message), typeof code === "string" ? code : "INTERNAL_ERROR"),
        );
      } else {
        p.resolve((d.payload as Record<string, unknown>) || {});
      }
      return;
    }

    if (d.type === EVT_TYPE) {
      const name = String(d.event || "");
      if (name === "wallet:disconnected") {
        for (const state of [rgbState, weblnState, webbtcState, bitcoinState]) {
          state.enabled = false;
        }
        rgbEventsSubscribed = false;
        return;
      }
      const listeners = eventBus.get(name);
      if (!listeners) return;
      for (const listener of listeners) {
        try {
          listener(d.payload);
        } catch (err) {
          log.error(`[KaleidoSwap] event listener for ${name} threw:`, err);
        }
      }
    }
  });

  function makeRequest(
    type: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    // A backstop only: the content script's queue enforces each lane's limit.
    if (pending.size > MAX_WAITING_DAPP_REQUESTS + MAX_WAITING_BULK_DAPP_REQUESTS) {
      return Promise.reject(
        new ProviderError("Too many pending wallet requests", "REQUEST_QUEUE_FULL"),
      );
    }

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = randomId();
      const timer = setTimeout(() => {
        if (pending.delete(id)) {
          reject(new ProviderError("Request timed out", "REQUEST_TIMED_OUT"));
        }
      }, DAPP_QUEUE_WAIT_MS + DAPP_REQUEST_TIMEOUT_MS);

      pending.set(id, { resolve, reject, timer });

      window.postMessage(
        {
          type: REQ_TYPE,
          application: APP,
          requestId: id,
          payload: { type, params },
        },
        window.location.origin,
      );
    });
  }

  // ---------------------------------------------------------------------------
  // Provider install
  //
  // A provider another wallet already defined is left alone. Ours is
  // read-only, so a plain `window.webln = …` cannot swap it, but configurable,
  // so a wallet injected after us can still define its own.
  // ---------------------------------------------------------------------------
  function lockProvider<T extends object>(
    key: "webln" | "webbtc" | "nostr" | "bitcoin" | "rgb",
    provider: T,
  ): void {
    // Another wallet got here first: leave its provider in place.
    if ((window as unknown as Record<string, unknown>)[key] != null) return;
    try {
      Object.defineProperty(window, key, {
        value: provider,
        writable: false,
        configurable: true,
        enumerable: true,
      });
    } catch {
      /* the property is not definable; leave it as it is */
    }
    try {
      Object.freeze(provider);
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------------------
  // Shared per-provider state + gating
  //
  // `enable()` right after a denial rejects without a new prompt.
  // Each subsequent method gates on `enabled === true` so a page that skipped
  // `enable()` is rejected before reaching the background — even if the
  // origin had been approved in a previous session.
  // ---------------------------------------------------------------------------
  type ProviderState = { enabled: boolean; rejectedAt: number };

  // After a denial, calls fail without a prompt for this long, so a page that
  // retries in a loop cannot stack popups; after that the background's
  // connect back-off decides.
  const RETRY_AFTER_REJECT_MS = 2_000;

  // A closed approval window, a restarted worker or a connect back-off is not
  // a fresh refusal from the user, so it does not start the hold-off above.
  function isUserDenial(err: Error & { code?: string }): boolean {
    if (
      err.code === "POPUP_CLOSED" ||
      err.code === "CONNECTION_CLOSED" ||
      err.code === "REQUEST_INTERRUPTED" ||
      err.code === "CONNECT_BACKOFF"
    ) {
      return false;
    }
    return err.code === "USER_REJECTED" || /cancel|denied|reject/i.test(err.message);
  }

  function recentlyRejected(state: { rejectedAt: number }): boolean {
    return Date.now() - state.rejectedAt < RETRY_AFTER_REJECT_MS;
  }

  // Each provider enables with its own request type, so the connect prompt
  // names the provider the page called.
  async function performEnable(
    state: ProviderState,
    enableType: "WEBLN_ENABLE" | "WEBBTC_ENABLE" | "RGB_ENABLE",
    requestedOrigin?: string,
  ): Promise<Record<string, unknown>> {
    if (recentlyRejected(state)) {
      throw new ProviderError("Connection rejected by user", "USER_REJECTED");
    }
    try {
      const result = await makeRequest(enableType, {
        origin: requestedOrigin || window.location.origin,
      });
      if (result && result.enabled) {
        state.enabled = true;
      } else {
        throw new ProviderError("Connection was not approved", "USER_REJECTED");
      }
      return result;
    } catch (err) {
      const e = err as Error & { code?: string };
      if (isUserDenial(e)) state.rejectedAt = Date.now();
      throw e;
    }
  }

  function requireEnabled(state: ProviderState): void {
    if (!state.enabled) {
      throw new ProviderError("Provider is not enabled. Call enable() first.", "NOT_ENABLED");
    }
  }

  // ---------------------------------------------------------------------------
  // window.webln  —  WebLN spec
  // ---------------------------------------------------------------------------
  const weblnState: ProviderState = { enabled: false, rejectedAt: 0 };

  const webln = {
    get enabled() {
      return weblnState.enabled;
    },

    async enable() {
      if (weblnState.enabled) return;
      await performEnable(weblnState, "WEBLN_ENABLE");
    },

    async getInfo() {
      requireEnabled(weblnState);
      const r = await makeRequest("WEBLN_GET_INFO");
      const node = (r.node ?? r) as Record<string, unknown>;
      const methods = methodsFromResponse(r, [
        "enable",
        "getInfo",
        "sendPayment",
        "makeInvoice",
        "signMessage",
        "verifyMessage",
        "lnurl",
        "request",
        "getBalance",
      ]);
      return {
        node: {
          alias: (node.alias as string) || "KaleidoSwap",
          pubkey: ((node.pubkey || node.node_pubkey) as string) || "",
          color: (node.color as string) || "#000000",
        },
        methods,
      };
    },

    async sendPayment(paymentRequest: string) {
      requireEnabled(weblnState);
      const r = await makeRequest("WEBLN_SEND_PAYMENT", { paymentRequest });
      return { preimage: (r.preimage as string) || "" };
    },

    async makeInvoice(
      args:
        | number
        | string
        | {
            amount?: number | string;
            defaultMemo?: string;
            minimumAmount?: number;
            maximumAmount?: number;
          },
    ) {
      requireEnabled(weblnState);
      const opts =
        typeof args === "object" && args !== null ? args : { amount: args as number | string };
      const r = await makeRequest("WEBLN_MAKE_INVOICE", {
        amount: opts.amount,
        defaultMemo: opts.defaultMemo,
        minimumAmount: opts.minimumAmount,
        maximumAmount: opts.maximumAmount,
      });
      return {
        paymentRequest: (r.paymentRequest as string) || (r.invoice as string) || "",
        rHash: (r.rHash as string) || (r.paymentHash as string) || "",
      };
    },

    async signMessage(message: string) {
      requireEnabled(weblnState);
      const r = await makeRequest("WEBLN_SIGN_MESSAGE", { message });
      return {
        message: (r.message as string) || message,
        signature: (r.signature as string) || "",
      };
    },

    async verifyMessage(signature: string, message: string) {
      requireEnabled(weblnState);
      await makeRequest("WEBLN_VERIFY_MESSAGE", { signature, message });
    },

    async lnurl(
      input:
        | string
        | {
            lnurl: string;
            amount?: number;
            comment?: string;
            private?: boolean;
          },
    ) {
      requireEnabled(weblnState);
      const params = typeof input === "string" ? { lnurl: input } : input;
      return await makeRequest("WEBLN_LNURL", params);
    },

    async getBalance() {
      requireEnabled(weblnState);
      const r = await makeRequest("WEBLN_GET_BALANCE");
      return {
        balance: (r.balance as number) ?? 0,
        currency: (r.currency as string) || "sats",
      };
    },

    async request(method: string, params?: Record<string, unknown>) {
      requireEnabled(weblnState);
      return await makeRequest("WEBLN_REQUEST", { method, params: params || {} });
    },

    async keysend(args: {
      destination: string;
      amount: number;
      customRecords?: Record<string, string>;
    }) {
      requireEnabled(weblnState);
      const r = await makeRequest("WEBLN_KEYSEND", {
        destination: args.destination,
        amount: args.amount,
        customRecords: args.customRecords || {},
      });
      return { preimage: (r.preimage as string) || "" };
    },

    on: addProviderListener,
    off: removeProviderListener,
  };

  lockProvider("webln", webln);

  // ---------------------------------------------------------------------------
  // window.webbtc  —  WebBTC spec (on-chain)
  //
  // `sendPayment` accepts a single self-contained payment request string
  // (BIP-21 or BOLT-11), while `sendTransaction` keeps the explicit
  // address+sats on-chain flow for dApps that use it.
  // ---------------------------------------------------------------------------
  const webbtcState: ProviderState = { enabled: false, rejectedAt: 0 };

  const webbtc = {
    get enabled() {
      return webbtcState.enabled;
    },

    async enable() {
      if (webbtcState.enabled) return;
      await performEnable(webbtcState, "WEBBTC_ENABLE");
    },

    async getInfo() {
      requireEnabled(webbtcState);
      const r = await makeRequest("WEBBTC_GET_INFO");
      return {
        node: {
          alias:
            ((r.node as Record<string, unknown> | undefined)?.alias as string) ||
            (r.alias as string) ||
            "KaleidoSwap",
          pubkey:
            (((r.node as Record<string, unknown> | undefined)?.pubkey ||
              (r.node as Record<string, unknown> | undefined)?.node_pubkey ||
              r.pubkey ||
              r.node_pubkey) as string) || "",
        },
        network: (r.network as string) || "mainnet",
        methods: methodsFromResponse(r, [
          "enable",
          "getInfo",
          "getAddress",
          "sendPayment",
          "signMessage",
          "signPsbt",
          "finalizePsbt",
          "broadcastTransaction",
          "sendTransaction",
        ]),
      };
    },

    // `protocol` is a KaleidoSwap extension to WebBTC: a dApp swapping into
    // Liquid needs a Liquid address whatever network the user has active.
    // Omit it for the plain WebBTC behaviour (active network's address).
    async getAddress(opts?: { protocol?: string }) {
      requireEnabled(webbtcState);
      const r = await makeRequest(
        "WEBBTC_GET_ADDRESS",
        opts?.protocol ? { protocol: opts.protocol } : {},
      );
      return { address: (r.address as string) || "" };
    },

    async signPsbt(psbtHex: string) {
      requireEnabled(webbtcState);
      const r = await makeRequest("WEBBTC_SIGN_PSBT", { psbt: psbtHex });
      const signed = ((r.psbt || r.signed || r.hex) as string | undefined) || "";
      if (!signed) {
        throw new ProviderError("PSBT signing returned no result", "INTERNAL_ERROR");
      }
      return { signed, hex: signed, unchanged: Boolean(r.unchanged ?? signed === psbtHex) };
    },

    // BIP-322 message signing. `address` is optional — omit to sign with the
    // wallet's default (P2WPKH) address, or pass the taproot address to sign
    // with the BIP-86 key. Returns { message, signature, address }.
    async signMessage(message: string, address?: string) {
      requireEnabled(webbtcState);
      const r = await makeRequest("WEBBTC_SIGN_MESSAGE", { message, address });
      const signature = (r.signature as string) || "";
      if (!signature) {
        throw new ProviderError("Message signing returned no result", "INTERNAL_ERROR");
      }
      return {
        message: (r.message as string) || message,
        signature,
        address: (r.address as string) || "",
      };
    },

    // Finalize a fully-signed PSBT and return the broadcastable raw tx hex.
    async finalizePsbt(psbtHex: string) {
      requireEnabled(webbtcState);
      const r = await makeRequest("WEBBTC_FINALIZE_PSBT", { psbt: psbtHex });
      const hex = ((r.hex || r.txHex) as string | undefined) || "";
      if (!hex) {
        throw new ProviderError("PSBT finalization returned no result", "INTERNAL_ERROR");
      }
      return { hex, txid: (r.txid as string) || "" };
    },

    // Broadcast a raw, fully-signed transaction (hex). Returns its txid.
    async broadcastTransaction(txHex: string) {
      requireEnabled(webbtcState);
      const r = await makeRequest("WEBBTC_BROADCAST_TX", { txHex });
      return { txid: (r.txid as string) || "" };
    },

    async sendPayment(paymentRequest: string) {
      requireEnabled(webbtcState);
      if (arguments.length !== 1) {
        throw new ProviderError(
          "webbtc.sendPayment expects a single payment request string",
          "METHOD_NOT_SUPPORTED",
        );
      }
      const r = await makeRequest("WEBBTC_SEND_PAYMENT", { paymentRequest });
      return {
        txid: (r.txid as string) || undefined,
        preimage: (r.preimage as string) || undefined,
        paymentHash: (r.paymentHash as string) || undefined,
      };
    },

    async sendTransaction(address: string, amount: number) {
      requireEnabled(webbtcState);
      const r = await makeRequest("WEBBTC_SEND_TRANSACTION", { address, amount });
      return { txid: (r.txid as string) || "" };
    },

    on: addProviderListener,
    off: removeProviderListener,
  };

  lockProvider("webbtc", webbtc);

  // ---------------------------------------------------------------------------
  // window.bitcoin  —  Bitcoin Wallet Standard (Unisat / OKX / Leather-style)
  //
  // Some dApps probe `window.bitcoin` instead of (or alongside) `window.webbtc`.
  // This is a thin on-chain provider over the same mnemonic-derived BIP-84 /
  // BIP-86 keys the webbtc PSBT/BIP-322 paths use, so getAccounts() returns the
  // address signMessage()/signPsbt() actually control.
  // ---------------------------------------------------------------------------
  const bitcoinState: ProviderState = { enabled: false, rejectedAt: 0 };

  const bitcoin = {
    get enabled() {
      return bitcoinState.enabled;
    },

    // connect()/requestAccounts() — approve the origin and return the wallet's
    // on-chain addresses.
    async connect() {
      if (recentlyRejected(bitcoinState)) {
        throw new ProviderError("Connection rejected by user", "USER_REJECTED");
      }
      try {
        const r = await makeRequest("BITCOINWALLET_CONNECT", {
          origin: window.location.origin,
        });
        const accounts = Array.isArray(r.accounts) ? (r.accounts as string[]) : [];
        if (accounts.length === 0) {
          throw new ProviderError("Connection was not approved", "USER_REJECTED");
        }
        bitcoinState.enabled = true;
        return accounts;
      } catch (err) {
        const e = err as Error & { code?: string };
        if (isUserDenial(e)) bitcoinState.rejectedAt = Date.now();
        throw e;
      }
    },

    async requestAccounts() {
      return bitcoin.connect();
    },

    // disconnect() — clear the in-page session. The origin stays approved in
    // the wallet until the user revokes it under Connected Sites.
    async disconnect() {
      bitcoinState.enabled = false;
    },

    async getAccounts() {
      requireEnabled(bitcoinState);
      const r = await makeRequest("BITCOINWALLET_GET_ACCOUNTS");
      return Array.isArray(r.accounts) ? (r.accounts as string[]) : [];
    },

    async getPublicKey() {
      requireEnabled(bitcoinState);
      const r = await makeRequest("BITCOINWALLET_GET_PUBLIC_KEY");
      return (r.publicKey as string) || "";
    },

    // signMessage(message, type?) — "ecdsa" (Bitcoin Core, default) or
    // "bip322-simple". Returns the base64 signature string.
    async signMessage(message: string, type?: "ecdsa" | "bip322-simple") {
      requireEnabled(bitcoinState);
      const r = await makeRequest("BITCOINWALLET_SIGN_MESSAGE", { message, type });
      return (r.signature as string) || "";
    },

    // signPsbt(psbtHex, options?) — signs wallet-owned inputs, returns the
    // signed PSBT hex. Use pushPsbt() to finalize + broadcast.
    async signPsbt(psbtHex: string, options?: Record<string, unknown>) {
      requireEnabled(bitcoinState);
      const r = await makeRequest("BITCOINWALLET_SIGN_PSBT", { psbt: psbtHex, options });
      return ((r.psbt || r.hex) as string | undefined) || "";
    },

    // pushPsbt(psbtHex) — finalize a signed PSBT and broadcast it. Returns txid.
    async pushPsbt(psbtHex: string) {
      requireEnabled(bitcoinState);
      const r = await makeRequest("BITCOINWALLET_PUSH_PSBT", { psbt: psbtHex });
      return (r.txid as string) || "";
    },

    // sendBitcoin(toAddress, satoshis, options?) — returns txid.
    async sendBitcoin(toAddress: string, satoshis: number, options?: Record<string, unknown>) {
      requireEnabled(bitcoinState);
      const r = await makeRequest("BITCOINWALLET_SEND_BITCOIN", {
        address: toAddress,
        amount: satoshis,
        options,
      });
      return (r.txid as string) || "";
    },

    on: addProviderListener,
    off: removeProviderListener,

    removeListener: removeProviderListener,
  };

  lockProvider("bitcoin", bitcoin);

  // ---------------------------------------------------------------------------
  // window.rgb  —  RGB asset provider (KaleidoSwap extension surface)
  //
  // Client-side RGB: issue, receive (blinded invoice), send and track RGB
  // assets through the wallet's node-less RGB-L1 (or RLN) runtime. Mirrors the
  // webln/webbtc enable() gating; every funds-touching call still confirms in
  // the wallet popup. Event names are namespaced `rgb:` on the shared bus so
  // they can't collide with webln events.
  // ---------------------------------------------------------------------------
  const rgbState: ProviderState = { enabled: false, rejectedAt: 0 };
  let rgbEventsSubscribed = false;

  // Background-side transfer polling starts only when a page actually
  // listens. Best-effort: before enable() the background rejects the
  // subscribe, so retry after a successful enable().
  function ensureRgbEventsSubscribed(): void {
    if (rgbEventsSubscribed) return;
    if (!rgbState.enabled) return;
    rgbEventsSubscribed = true;
    makeRequest("RGB_SUBSCRIBE_EVENTS").catch(() => {
      rgbEventsSubscribed = false;
    });
  }

  const RGB_EVENT_NAMES = ["transferReceived", "transferSettled"] as const;

  function rgbHasListeners(): boolean {
    return RGB_EVENT_NAMES.some((name) => (eventBus.get(`rgb:${name}`)?.size ?? 0) > 0);
  }

  // WebRGB's code set (SPEC §6). Wallet-engine codes reach the bridge verbatim;
  // map the ones a dApp can act on and fold the rest into INTERNAL_ERROR, so
  // every rgb rejection carries a code the spec defines.
  const RGB_ERROR_CODES = new Set([
    "USER_REJECTED",
    "NOT_ENABLED",
    "METHOD_NOT_SUPPORTED",
    "INVALID_PARAMS",
    "ASSET_NOT_FOUND",
    "NO_AVAILABLE_UTXOS",
    "UNSAFE_PSBT",
    "OFFER_INVALID",
    "OFFER_UNAVAILABLE",
    "SWAP_NOT_FOUND",
    "SPEND_LIMIT_EXCEEDED",
    "INTERNAL_ERROR",
  ]);
  const RGB_ERROR_CODE_ALIASES: Record<string, string> = {
    NO_ASSET: "ASSET_NOT_FOUND",
    BAD_REQUEST: "INVALID_PARAMS",
    INVALID_REQUEST: "INVALID_PARAMS",
  };

  async function rgbRequest(
    type: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    try {
      return await makeRequest(type, params);
    } catch (err) {
      const e = err as ProviderError;
      if (RGB_ERROR_CODES.has(e.code)) throw e;
      throw new ProviderError(e.message, RGB_ERROR_CODE_ALIASES[e.code] ?? "INTERNAL_ERROR");
    }
  }

  type RgbReceiveArgs = {
    assetId?: string;
    amount?: number;
    durationSeconds?: number;
    minConfirmations?: number;
  };

  async function rgbReceive(args: RgbReceiveArgs, witness: boolean) {
    const r = await rgbRequest("CREATE_RGB_INVOICE", {
      assetId: args.assetId,
      amount: args.amount,
      durationSeconds: args.durationSeconds,
      minConfirmations: args.minConfirmations,
      ...(witness ? { witness: true } : {}),
    });
    return {
      invoice: (r.invoice as string) || "",
      recipientId: (r.recipientId as string) || undefined,
      expirationTimestamp: (r.expirationTimestamp as number) || undefined,
      minConfirmations: (r.minConfirmations as number) || undefined,
    };
  }

  const rgb = {
    get enabled() {
      return rgbState.enabled;
    },

    async enable() {
      if (rgbState.enabled) return;
      await performEnable(rgbState, "RGB_ENABLE");
      if (rgbHasListeners()) ensureRgbEventsSubscribed();
    },

    // Whether this site is already connected, without a prompt: true restores
    // the connection after a reload, so other calls work without enable().
    async isEnabled() {
      if (rgbState.enabled) return true;
      let r: Record<string, unknown>;
      try {
        r = await makeRequest("RGB_IS_ENABLED");
      } catch {
        return false;
      }
      if (r?.enabled !== true) return false;
      rgbState.enabled = true;
      if (rgbHasListeners()) ensureRgbEventsSubscribed();
      return true;
    },

    async getInfo() {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_GET_INFO");
      return {
        ready: Boolean(r.ready),
        network: (r.network as string) || "mainnet",
        protocol: (r.protocol as string) || null,
        ...(Array.isArray(r.burnRecipientNamespaces)
          ? { burnRecipientNamespaces: r.burnRecipientNamespaces as string[] }
          : {}),
        methods: methodsFromResponse(r, [
          "enable",
          "getInfo",
          "getAddress",
          "blindReceive",
          "witnessReceive",
          "listAssets",
          "getAssetBalance",
          "sendAsset",
          "listTransfers",
          "getTransferStatus",
          "decodeRgbInvoice",
          "on",
          "off",
        ]),
      };
    },

    // Vanilla BTC address from the RGB wallet — fund it to anchor RGB state.
    async getAddress() {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_GET_ADDRESS");
      return { address: (r.address as string) || "" };
    },

    // Blinded-UTXO receive invoice (rgb-lib blindReceive). Omit `assetId` for an
    // invoice that accepts any asset — the only way to receive one the wallet has
    // never held — and `amount` for any amount. `minConfirmations` in the result
    // is the value used; the wallet raises a lower request to its floor. Needs a
    // free colorable UTXO, else NO_AVAILABLE_UTXOS (see createUtxos()).
    async blindReceive(args: RgbReceiveArgs = {}) {
      requireEnabled(rgbState);
      return rgbReceive(args, false);
    },

    // Witness receive invoice (rgb-lib witnessReceive): the sender funds a new
    // output to this wallet, so it works without a free colorable UTXO.
    async witnessReceive(args: RgbReceiveArgs = {}) {
      requireEnabled(rgbState);
      return rgbReceive(args, true);
    },

    // Create colorable UTXOs from the RGB wallet's on-chain BTC. Spends BTC
    // (fees + `num * size` sats moved to new outputs), so it always confirms.
    async createUtxos(args: { num?: number; size?: number; feeRate?: number } = {}) {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_CREATE_UTXOS", {
        num: args.num,
        size: args.size,
        feeRate: args.feeRate,
      });
      return {
        created: (r.created as number) ?? 0,
        size: (r.size as number) ?? 0,
        feeRate: (r.feeRate as number) || undefined,
      };
    },

    // BTC held by the RGB wallet (sats) and how many colorable UTXOs are free
    // for a blinded receive (null when the wallet can't tell). Read-only.
    async getBtcBalance() {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_GET_BTC_BALANCE");
      const side = (v: unknown) => {
        const o = (v ?? {}) as Record<string, unknown>;
        return {
          settled: Number(o.settled ?? 0),
          future: Number(o.future ?? 0),
          spendable: Number(o.spendable ?? 0),
        };
      };
      return {
        vanilla: side(r.vanilla),
        colored: side(r.colored),
        freeColorableUtxos: typeof r.freeColorableUtxos === "number" ? r.freeColorableUtxos : null,
      };
    },

    // Sync and advance pending transfers. `refreshed` is whether any changed
    // state (false when the wallet can't tell). Read-only from the page's view.
    async refresh(assetId?: string) {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_REFRESH", { assetId });
      return { refreshed: r.refreshed === true };
    },

    // Fail a receive this wallet created that the sender never paid, releasing
    // the UTXO a blinded invoice reserved. Confirms; `cancelled: false` when
    // there is nothing pending to cancel.
    async cancelReceive(recipientId: string) {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_CANCEL_RECEIVE", { recipientId });
      return { cancelled: r.cancelled === true };
    },

    async getAssetMetadata(assetId: string) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_GET_ASSET_METADATA", { assetId });
    },

    // Sign the inputs this wallet controls in a base64 PSBT. Vanilla inputs
    // only: a PSBT spending an input that holds RGB assets rejects with
    // UNSAFE_PSBT before any prompt.
    async signPsbt(psbt: string, opts: { finalize?: boolean } = {}) {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_SIGN_PSBT", {
        psbt,
        ...(opts.finalize !== undefined ? { finalize: opts.finalize } : {}),
      });
      return {
        psbt: (r.psbt as string) || "",
        signedInputs: (r.signedInputs as number) ?? 0,
      };
    },

    // Origin-bound, recoverable LND signature. Prompts.
    async signMessage(message: string) {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_SIGN_MESSAGE", { message });
      if (typeof r.signature !== "string" || r.origin !== window.location.origin) {
        throw new ProviderError("Invalid RGB message signature response", "INTERNAL_ERROR");
      }
      return { signature: r.signature, origin: r.origin };
    },

    // Issue a new RGB asset: "nia" (fungible), "uda" (one collectible token
    // with a media and attachments) or "cfa" (a fungible collectible series).
    // getInfo().issueSchemas lists what the wallet can issue.
    async issueAsset(args: {
      schema: "nia" | "uda" | "cfa";
      ticker?: string;
      name: string;
      amounts?: number[];
      precision?: number;
      details?: string | null;
      media?: { data: string; mime: string } | null;
      attachments?: Array<{ data: string; mime: string }>;
    }) {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_ISSUE_ASSET", {
        schema: args.schema,
        ticker: args.ticker,
        name: args.name,
        amounts: args.amounts,
        precision: args.precision ?? 0,
        details: args.details ?? null,
        media: args.media ?? null,
        attachments: args.attachments ?? [],
      });
      return {
        assetId: (r.assetId as string) || "",
        asset: (r.asset as Record<string, unknown>) || {},
      };
    },

    // Instant offers: a pre-signed sale any buyer can complete while the seller
    // is offline. NIA assets, RGB-L1 wallets; listed in getInfo().methods.
    async getInstantOfferCapacity(args: { assetId: string }) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_GET_INSTANT_OFFER_CAPACITY", { assetId: args?.assetId });
    },

    // Prompts. `stage: "moving"` when the tokens first move onto their own
    // output: call signInstantOffer once that TX confirms.
    async createInstantOffer(args: {
      assetId: string;
      amount: number | string;
      priceSats: number | string;
      offerId?: string;
      feeRate?: number;
    }) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_CREATE_INSTANT_OFFER", {
        assetId: args?.assetId,
        amount: args?.amount,
        priceSats: args?.priceSats,
        offerId: args?.offerId,
        feeRate: args?.feeRate,
      });
    },

    async signInstantOffer(offerId: string) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_SIGN_INSTANT_OFFER", { offerId });
    },

    async getInstantOffer(offerId: string) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_GET_INSTANT_OFFER", { offerId });
    },

    // Prompts. A buyer can still take the offer until the cancel TX confirms.
    async cancelInstantOffer(offerId: string, opts: { feeRate?: number } = {}) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_CANCEL_INSTANT_OFFER", { offerId, feeRate: opts.feeRate });
    },

    async listInstantOffers() {
      requireEnabled(rgbState);
      const r: unknown = await rgbRequest("RGB_LIST_INSTANT_OFFERS");
      return Array.isArray(r) ? r : [];
    },

    // Prompts after every check. The wallet builds the purchase from its own
    // coins; with `broadcast: false` it returns the signed PSBT instead of sending.
    async buyInstantOffer(args: {
      listing: Record<string, unknown>;
      offer: { assetId: string; amount: number | string; priceSats: number | string };
      maxBtcSpend: number;
      marketFee?: { address: string; sats: number };
      feeRate?: number;
      broadcast?: boolean;
    }) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_BUY_INSTANT_OFFER", {
        listing: args?.listing,
        offer: args?.offer,
        maxBtcSpend: args?.maxBtcSpend,
        marketFee: args?.marketFee,
        feeRate: args?.feeRate,
        broadcast: args?.broadcast,
      });
    },

    // Prompts. Receive an RGB asset for a Lightning payment through the
    // wallet's maker: returns the invoice to pay; the wallet claims the asset
    // itself once it is paid. `minReceive` (contract units) is what the user
    // approves; the wallet refuses a swap that locks less.
    async createReverseSwap(args: { to: string; amountSats: number; minReceive: number }) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_CREATE_REVERSE_SWAP", {
        to: args?.to,
        amountSats: args?.amountSats,
        minReceive: args?.minReceive,
      });
    },

    // A swap this site created: state is created | paid | claimed | settled | failed.
    async getReverseSwap(swapId: string) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_GET_REVERSE_SWAP", { swapId });
    },

    async listAssets() {
      requireEnabled(rgbState);
      return asArray(await rgbRequest("RGB_LIST_ASSETS"), "assets");
    },

    async getAssetBalance(assetId: string) {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_GET_ASSET_BALANCE", { assetId });
      return {
        assetId: (r.asset_id as string) || assetId,
        balance: (r.balance as number) ?? 0,
        pending: (r.pending as number) ?? 0,
        raw: r.raw,
      };
    },

    // Send an asset against a receiver's RGB invoice (preferred), or with
    // explicit assetId + amount + recipientId.
    async sendAsset(args: {
      invoice?: string;
      assetId?: string;
      amount?: number;
      recipientId?: string;
      feeRate?: number;
    }) {
      requireEnabled(rgbState);
      if (args.invoice) {
        return rgbRequest("PAY_RGB_INVOICE", {
          invoice: args.invoice,
          feeRate: args.feeRate,
        });
      }
      return rgbRequest("REQUEST_ASSET_SEND", {
        assetId: args.assetId,
        amount: args.amount,
        recipientId: args.recipientId,
        feeRate: args.feeRate,
      });
    },

    // Burns a BFA asset for a payout on another chain. Always prompts. Never
    // retry automatically: a timed-out call may have burned.
    async burnAsset(args: Record<string, unknown>) {
      requireEnabled(rgbState);
      return await rgbRequest("RGB_BURN_ASSET", { ...(args ?? {}) });
    },

    // The proof of one of this wallet's burns. Prompts the first time this
    // site asks for that proof.
    async getConsignment(args: { assetId: string; txid: string }) {
      requireEnabled(rgbState);
      return await rgbRequest("RGB_GET_CONSIGNMENT", { ...(args ?? {}) });
    },

    // Read-only: the BFA mint the wallet checked for an invoice it issued to
    // this site, before the page pays the EVM lock. null while none is ready.
    // Raises no confirmation.
    async getReceivedMint(args: { invoice: string }) {
      requireEnabled(rgbState);
      return await rgbRequest("RGB_GET_RECEIVED_MINT", { ...(args ?? {}) });
    },

    // Read-only: what does this invoice ask for? Lets a page show the asset
    // and amount before it calls sendAsset(). Raises no confirmation.
    async decodeRgbInvoice(args: { invoice: string } | string) {
      requireEnabled(rgbState);
      const invoice = typeof args === "string" ? args : args?.invoice;
      return rgbRequest("RGB_DECODE_INVOICE", { invoice });
    },

    // RGB over Lightning — only when the connected RGB wallet is a Lightning
    // node (getInfo().protocol === "RGB_LN"); node-less RGB-L1 wallets reject
    // with METHOD_NOT_SUPPORTED. `assetAmount` is optional — omit for an
    // any-amount invoice. `amountSats` is the BTC the HTLC carries; the node
    // enforces its own floor, so the wallet may raise it.
    async makeLnInvoice(args: {
      assetId: string;
      assetAmount?: number;
      amountSats?: number;
      description?: string;
      expirySeconds?: number;
    }) {
      requireEnabled(rgbState);
      const r = await rgbRequest("RGB_LN_MAKE_INVOICE", {
        assetId: args.assetId,
        assetAmount: args.assetAmount,
        amountSats: args.amountSats,
        description: args.description,
        expirySeconds: args.expirySeconds,
      });
      return {
        invoice: (r.invoice as string) || "",
        paymentHash: (r.paymentHash as string) || "",
        expiresAt: (r.expiresAt as number) || undefined,
        assetId: (r.assetId as string) || args.assetId,
        assetAmount: (r.assetAmount as number) ?? args.assetAmount,
      };
    },

    // Pay an RGB Lightning invoice (BOLT11 carrying an RGB asset). Plain BTC
    // invoices are refused — use window.webln.sendPayment() for those.
    async payLnInvoice(args: { invoice: string } | string) {
      requireEnabled(rgbState);
      const invoice = typeof args === "string" ? args : args?.invoice;
      const r = await rgbRequest("RGB_LN_PAY_INVOICE", { invoice });
      return {
        paymentHash: (r.paymentHash as string) || "",
        preimage: (r.preimage as string) || undefined,
        status: (r.status as string) || undefined,
        amountSats: (r.amountSats as number) ?? 0,
        assetId: (r.assetId as string) || undefined,
        assetAmount: (r.assetAmount as number) ?? undefined,
      };
    },

    async listTransfers(assetId?: string) {
      requireEnabled(rgbState);
      return asArray(
        await rgbRequest("RGB_LIST_TRANSFERS", assetId ? { assetId } : {}),
        "transfers",
      );
    },

    // Status of one transfer by its idx, recipient id, or txid.
    async getTransferStatus(transferId: string | number, assetId?: string) {
      requireEnabled(rgbState);
      return rgbRequest("RGB_GET_TRANSFER_STATUS", {
        transferId: String(transferId),
        assetId,
      });
    },

    // Events: "transferReceived" (new incoming transfer seen) and
    // "transferSettled" (a known transfer reached Settled). Pushed by the
    // wallet's background poll — no need to poll listTransfers() yourself.
    on(event: string, listener: (...args: unknown[]) => void) {
      addProviderListener(`rgb:${event}`, listener);
      ensureRgbEventsSubscribed();
    },

    off(event: string, listener: (...args: unknown[]) => void) {
      removeProviderListener(`rgb:${event}`, listener);
      if (rgbEventsSubscribed && !rgbHasListeners()) {
        rgbEventsSubscribed = false;
        makeRequest("RGB_UNSUBSCRIBE_EVENTS").catch(noop);
      }
    },
  };

  lockProvider("rgb", rgb);

  // Discovery (WebRGB SPEC §2). `window.rgb` is one slot, so a second RGB
  // wallet on the page would lose it silently; announcing as well lets a page
  // list every wallet and pick, EIP-6963 style. Additive: a page that only
  // reads window.rgb is unaffected.
  const RGB_PROVIDER_INFO = Object.freeze({
    uuid: randomId(),
    name: "KaleidoSwap",
    rdns: "com.kaleidoswap.extension",
  });

  function announceRgbProvider(): void {
    window.dispatchEvent(
      new CustomEvent("rgb:announceProvider", {
        detail: Object.freeze({ info: RGB_PROVIDER_INFO, provider: rgb }),
      }),
    );
  }

  window.addEventListener("rgb:requestProvider", announceRgbProvider);

  // ---------------------------------------------------------------------------
  // window.nostr  —  NIP-07 provider
  //
  // NIP-07 has no enable(): the first call on an unapproved origin opens the
  // connect prompt. Right after a denial, calls reject here; the background
  // keeps its own longer cooldown for clients that retry in a loop. A
  // per-operation denial (e.g. one signEvent) does not latch.
  // ---------------------------------------------------------------------------
  const nostrState = { rejectedAt: 0 };

  async function nostrRequest(
    type: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (recentlyRejected(nostrState)) {
      throw new ProviderError("Connection rejected by user", "USER_REJECTED");
    }
    try {
      return await makeRequest(type, params);
    } catch (err) {
      if (/website connection cancelled/i.test((err as Error)?.message ?? "")) {
        nostrState.rejectedAt = Date.now();
      }
      throw err;
    }
  }

  const nostr: NostrProvider = {
    async getPublicKey() {
      const result = await nostrRequest("NOSTR_GET_PUBLIC_KEY");
      return result.pubkey as string;
    },

    async signEvent(event: NostrUnsignedEvent): Promise<NostrSignedEvent> {
      const result = await nostrRequest("NOSTR_SIGN_EVENT", {
        event: {
          kind: event.kind,
          content: event.content,
          tags: event.tags,
          created_at: event.created_at,
          pubkey: event.pubkey,
        },
      });
      return result.event as NostrSignedEvent;
    },

    async getRelays() {
      const result = await nostrRequest("NOSTR_GET_RELAYS");
      return (result.relays as Record<string, { read: boolean; write: boolean }>) || {};
    },

    async signSchnorr(sigHash: string) {
      const result = await nostrRequest("NOSTR_SIGN_SCHNORR", { sigHash });
      return result.signature as string;
    },

    async hashAndSignSchnorr(message: string) {
      const result = await nostrRequest("NOSTR_SIGN_SCHNORR", { message });
      return result.signature as string;
    },

    nip04: Object.freeze({
      async encrypt(pubkey: string, plaintext: string) {
        const result = await nostrRequest("NOSTR_NIP04_ENCRYPT", { pubkey, plaintext });
        return result.ciphertext as string;
      },
      async decrypt(pubkey: string, ciphertext: string) {
        const result = await nostrRequest("NOSTR_NIP04_DECRYPT", { pubkey, ciphertext });
        return result.plaintext as string;
      },
    }),

    nip44: Object.freeze({
      async encrypt(pubkey: string, plaintext: string) {
        const result = await nostrRequest("NOSTR_NIP44_ENCRYPT", { pubkey, plaintext });
        return result.ciphertext as string;
      },
      async decrypt(pubkey: string, ciphertext: string) {
        const result = await nostrRequest("NOSTR_NIP44_DECRYPT", { pubkey, ciphertext });
        return result.plaintext as string;
      },
    }),
  };

  lockProvider("nostr", nostr);

  // ---------------------------------------------------------------------------
  // window.kaleidoswap  —  the same providers under our own name
  //
  // The generic keys go to whichever wallet was injected first, so a dApp that
  // wants KaleidoSwap specifically could miss us. This namespace is always ours.
  // ---------------------------------------------------------------------------
  const kaleidoswap = Object.freeze({
    isKaleidoSwap: true as const,
    webln,
    webbtc,
    bitcoin,
    rgb,
    nostr,
  });
  try {
    Object.defineProperty(window, "kaleidoswap", {
      value: kaleidoswap,
      writable: false,
      configurable: false,
      enumerable: true,
    });
  } catch {
    /* already defined and not replaceable; checked below */
  }
  // Something defined the name before us and kept it: never announce it as ours.
  let ownsNamespace = false;
  try {
    ownsNamespace = (window as unknown as Record<string, unknown>).kaleidoswap === kaleidoswap;
  } catch {
    /* a page-defined getter that throws: not ours */
  }
  if (!ownsNamespace) {
    log.warn("[KaleidoSwap] window.kaleidoswap was already taken; not announcing it");
  }

  // ---------------------------------------------------------------------------
  // Ready events — dispatched both with and without colon for Alby-SDK parity
  // ---------------------------------------------------------------------------
  const READY_DETAIL = { detail: { version: "1.0.0" } };
  window.dispatchEvent(new CustomEvent("nostr:ready", READY_DETAIL));
  window.dispatchEvent(new CustomEvent("weblnReady", READY_DETAIL));
  window.dispatchEvent(new CustomEvent("webln:ready", READY_DETAIL));
  window.dispatchEvent(new CustomEvent("webbtcReady", READY_DETAIL));
  window.dispatchEvent(new CustomEvent("webbtc:ready", READY_DETAIL));
  window.dispatchEvent(new CustomEvent("bitcoin:ready", READY_DETAIL));
  window.dispatchEvent(new CustomEvent("rgb:ready", READY_DETAIL));
  if (ownsNamespace) window.dispatchEvent(new CustomEvent("kaleidoswap:ready", READY_DETAIL));
  announceRgbProvider();

  log.info(
    `[KaleidoSwap] Providers ready (webln, webbtc, bitcoin, rgb, nostr${ownsNamespace ? ", kaleidoswap" : ""})`,
  );
})();
