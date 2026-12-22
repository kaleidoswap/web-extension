import type { WebappHandlerContext } from "./webapp-handler-types";
import { resolveLnurlPayParams, requestLnurlPayInvoice } from "@/lib/transfers/lnurl";
import {
  assertPayableBolt11,
  bolt11InvoiceNetwork,
  decodeBolt11Locally,
  decodeInvoiceWithFallback,
  isBolt11Invoice,
} from "@/lib/transfers/invoice-decode";
import { PROTOCOL_CAPABILITIES } from "@kaleidoswap/wallet-engine";
import { isLightningPaymentError } from "@kaleidoswap/wallet-engine/lightning";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { DecodedInvoice } from "@/protocols/types/base";
import { findRecentZapRequest } from "@/protocols/nostr/zap-context";
import { BTC_ALLOWANCE_ASSET } from "./permission-store";
import {
  assertBitcoinOnlyInvoice,
  executeSiteLightningPayment,
  lightningFeeCapSats,
  reserveLightningSpend,
} from "./site-lightning-payment";
// A window closed without an answer throws POPUP_CLOSED instead of reading as a denial.
import { ProviderRequestError } from "./provider-errors";
import { CHOOSE_SITE_WALLET, siteWalletLabel, waitForSiteWallet } from "./site-wallet-restore";
import {
  ensureArkadeIntentsInitialized,
  getArkadeIntentsConfig,
} from "@/background/arkade-intents";
import { quoteArkadeIntentsReceive } from "@/background/arkade-intents-receive";

/** False only for accounts the engine knows hold no Lightning (RGB on-chain, Liquid). */
export function canPayLightning(protocol: string): boolean {
  const capabilities = (
    PROTOCOL_CAPABILITIES as Partial<Record<string, { supportsLightning: boolean }>>
  )[protocol];
  return capabilities?.supportsLightning !== false;
}

/**
 * Validate a site-supplied BOLT11 against the wallet that will pay it — the
 * active adapter, which `protocolManager.sendPayment` dispatches to — before
 * any allowance is reserved or a confirmation opens. Waits until an unlock has
 * restored the wallet the user chose for sites, so the account that happened
 * to connect first is never the one checked or paid from. Fails closed when
 * that wallet's network cannot be determined.
 */
export async function assertSitePayableInvoice(
  protocolManager: ProtocolManager,
  invoice: string,
): Promise<ReturnType<typeof assertPayableBolt11>> {
  await waitForSiteWallet();
  const payerProtocol = protocolManager.getActiveProtocol();
  // Arkade pays Lightning through an Intents swap: the debit is the invoice
  // plus the solver's fee, and the preimage arrives only after settlement. A
  // site's confirmation shows neither, so Arkade pays from the Send screen,
  // where the quote is reviewed.
  if (payerProtocol === "ARKADE") {
    throw new ProviderRequestError(
      "Site-initiated Lightning payments are not available from an Arkade account; pay from the wallet's Send screen",
      "METHOD_NOT_SUPPORTED",
    );
  }
  if (payerProtocol && isBolt11Invoice(invoice) && !canPayLightning(payerProtocol)) {
    throw new ProviderRequestError(
      `The wallet used by sites (${siteWalletLabel(payerProtocol)}) cannot pay Lightning invoices. ${CHOOSE_SITE_WALLET}`,
      "METHOD_NOT_SUPPORTED",
    );
  }
  let network: string | undefined;
  try {
    const payer = protocolManager.getActiveAdapter();
    if (payer.isConnected()) network = (await payer.getConnectionInfo())?.network;
  } catch {
    network = undefined;
  }
  try {
    return assertPayableBolt11(invoice, { network, requireNetwork: true });
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    if (isLightningPaymentError(cause) && cause.code === "NETWORK_MISMATCH") {
      const invoiceNetwork = bolt11InvoiceNetwork(invoice) ?? "another network";
      throw new ProviderRequestError(
        `This Lightning invoice is for ${invoiceNetwork}, but the wallet used by sites (${siteWalletLabel(payerProtocol)}) is on ${network}. ${CHOOSE_SITE_WALLET}`,
        "INVALID_PARAMS",
      );
    }
    throw new ProviderRequestError(
      error instanceof Error ? error.message : String(error),
      "INVALID_PARAMS",
    );
  }
}

/** A site asking for an invoice must never be handed an address (e.g. Arkade's tark1). */
function assertLightningInvoice(invoice: string, strict = false): void {
  const bolt11 = strict
    ? Boolean(decodeBolt11Locally(invoice).paymentHash)
    : /^(?:lightning:)?ln/i.test(invoice.trim());
  if (!bolt11) {
    throw new ProviderRequestError(
      "The active wallet cannot create a Lightning invoice",
      "METHOD_NOT_SUPPORTED",
    );
  }
}

/** Keep the reviewed principal exact and reserve enough whole sats to cover it. */
export function siteInvoicePaymentAmounts(
  details: Partial<DecodedInvoice>,
  bolt11: ReturnType<typeof assertPayableBolt11>,
): { amountMsat?: number; amountSats: number; allowanceSats: number } {
  const amountMsat = bolt11
    ? (bolt11.amountMsat ?? 0)
    : (details.amountMsat ?? details.amount_msat);
  const amountSats = amountMsat === undefined ? (details.amount ?? 0) : amountMsat / 1000;
  const allowanceSats = Math.ceil(amountSats);
  // An adapter must never pick the amount after the user approves a request.
  if (!Number.isFinite(amountSats) || amountSats <= 0) {
    throw new Error(
      "Zero-amount invoices are not supported for site-initiated payments — provide an invoice with an explicit amount",
    );
  }
  if (!Number.isSafeInteger(allowanceSats)) {
    throw new Error("Invoice amount exceeds the supported satoshi range");
  }
  return { amountMsat, amountSats, allowanceSats };
}

export const UNHANDLED_WEBLN_MESSAGE = Symbol("unhandled-webln-message");
export async function handleWeblnMessage({
  type,
  params,
  origin,
  domain,
  protocolManager,
  showUserConfirmation,
  runWithAuthority,
}: WebappHandlerContext): Promise<unknown> {
  switch (type) {
    case "WEBLN_SEND_PAYMENT":
    case "WEBLN_LNURL_PAY": {
      let invoice: string;
      if (type === "WEBLN_LNURL_PAY") {
        const resolved = await resolveLnurlPayParams(params.lnurl as string);
        // No amount: pay the service's minimum, rounded up to whole sats so a
        // non-round msat minimum stays within its range.
        const amountSats = params.amount
          ? Number(params.amount)
          : Math.ceil(resolved.params.min / 1000);
        const result = await requestLnurlPayInvoice(
          resolved,
          amountSats,
          params.comment as string | undefined,
        );
        invoice = result.paymentRequest;
      } else {
        invoice = params.paymentRequest as string;
      }

      const bolt11 = await assertSitePayableInvoice(protocolManager, invoice);
      const invoiceDetails = await decodeInvoiceWithFallback(protocolManager, invoice);
      assertBitcoinOnlyInvoice(invoiceDetails);
      const { amountMsat, amountSats, allowanceSats } = siteInvoicePaymentAmounts(
        invoiceDetails,
        bolt11,
      );
      const reservation = await reserveLightningSpend(
        origin,
        allowanceSats,
        lightningFeeCapSats({ protocol: protocolManager.getActiveProtocol(), invoice }),
      );
      const zapRequest = await findRecentZapRequest(origin, invoice);

      if (!reservation.reserved) {
        const confirmed = await showUserConfirmation({
          type: "WEBLN_SEND_PAYMENT",
          domain: domain || "Unknown Origin",
          params: {
            invoice,
            amount: amountMsat ?? amountSats,
            amountSats: allowanceSats,
            amountMsat,
            description: invoiceDetails.description || "No description",
            destination: invoiceDetails.destination || "Unknown",
            expiryTime: invoiceDetails.expiresAt || 3600,
            layer: protocolManager.getActiveProtocol() ?? undefined,
            expiresAt: invoiceDetails.expiresAt,
            ...(zapRequest
              ? {
                  zapRequest: {
                    id: zapRequest.id,
                    pubkey: zapRequest.pubkey,
                    recipient: zapRequest.recipient,
                    amountSats: zapRequest.amountSats,
                    relays: zapRequest.relays,
                    lnurl: zapRequest.lnurl,
                    eventId: zapRequest.eventId,
                    addressableCoordinate: zapRequest.addressableCoordinate,
                    targetKind: zapRequest.targetKind,
                    contentPreview: zapRequest.contentPreview,
                  },
                }
              : {}),
            allowance: reservation.hasAllowance
              ? { assetId: BTC_ALLOWANCE_ASSET, remaining: reservation.remaining }
              : undefined,
          },
        });
        if (!confirmed) throw new Error("Payment cancelled by user");
      }

      const { feeCapSats } = reservation;
      return await executeSiteLightningPayment({
        manager: protocolManager,
        scope: origin,
        reservation,
        amountSats: allowanceSats,
        invoice,
        invoicePaymentHash: invoiceDetails.paymentHash || invoiceDetails.payment_hash,
        send: () =>
          runWithAuthority(() =>
            protocolManager.sendPayment({
              invoice,
              ...(feeCapSats === undefined ? {} : { maxFeeSats: feeCapSats }),
            }),
          ),
      });
    }

    case "WEBLN_KEYSEND": {
      const destination = params.destination as string;
      const requestedSats = Number(params.amount);
      const amountMsat = Math.round(requestedSats * 1000);
      if (
        !/^\d+(?:\.\d{1,3})?$/.test(String(requestedSats)) ||
        !Number.isSafeInteger(amountMsat) ||
        amountMsat <= 0
      ) {
        throw new Error("Keysend amount must be a positive whole number of millisatoshis");
      }
      const amountSats = Math.ceil(amountMsat / 1000);
      // Keysend cannot cap its routing fee, so it is never paid from a budget without a prompt.
      const reservation = await reserveLightningSpend(
        origin,
        amountSats,
        lightningFeeCapSats({ protocol: protocolManager.getActiveProtocol(), keysend: true }),
      );
      if (!reservation.reserved) {
        const confirmed = await showUserConfirmation({
          type: "WEBLN_SEND_PAYMENT",
          domain: domain || "Unknown Origin",
          params: {
            amountSats,
            amountMsat,
            destination,
            description: "Keysend payment",
            layer: protocolManager.getActiveProtocol() ?? undefined,
            allowance: reservation.hasAllowance
              ? { assetId: BTC_ALLOWANCE_ASSET, remaining: reservation.remaining }
              : undefined,
          },
        });
        if (!confirmed) throw new Error("Keysend cancelled by user");
      }
      const payment = await executeSiteLightningPayment({
        manager: protocolManager,
        scope: origin,
        reservation,
        amountSats,
        send: () =>
          runWithAuthority(() =>
            protocolManager.payKeysend({
              pubkey: destination,
              amount: amountMsat,
            }),
          ),
      });
      return {
        preimage: payment.preimage,
        paymentHash: payment.paymentHash,
        fee: payment.fee,
        amount: payment.amount,
      };
    }

    case "WEBLN_MAKE_INVOICE": {
      const amountSats = params.amount ? Number(params.amount) : undefined;
      const memo = ((params.defaultMemo ?? params.memo) as string | undefined) || undefined;
      const active = protocolManager.getActiveProtocol();

      // On Arkade, never return a static tark1 address with empty rHash to a
      // dApp. Use Intents LN→Ark receive when available; otherwise reject clearly.
      if (active === "ARKADE") {
        if (!amountSats || !Number.isFinite(amountSats) || amountSats <= 0) {
          throw new ProviderRequestError(
            "Arkade makeInvoice via Intents requires a positive amount",
            "INVALID_PARAMS",
          );
        }
        const intentsReady = await ensureArkadeIntentsInitialized();
        const config = await getArkadeIntentsConfig();
        if (!intentsReady || !config.enabled) {
          throw new ProviderRequestError(
            "Arkade cannot create a Lightning invoice for this dApp right now. Enable Arkade Intents receive, or switch to Lightning/Spark.",
            "INVALID_PARAMS",
          );
        }
        const receive = await runWithAuthority(() => quoteArkadeIntentsReceive(amountSats));
        assertLightningInvoice(receive.invoice, true);
        const feeSats = Math.max(0, receive.payAmountSats - receive.expectedAmountSats);
        const confirmed = await showUserConfirmation({
          type: "WEBLN_MAKE_INVOICE",
          domain: domain || "Unknown Origin",
          params: {
            amountSats: receive.expectedAmountSats,
            memo: memo || "No description",
            paymentRequest: receive.invoice,
            layer: "ARKADE",
            viaIntents: true,
            solverFeeSats: feeSats,
            payAmountSats: receive.payAmountSats,
            invoiceExpiresAt: receive.invoiceExpiresAt,
            rfqId: receive.rfqId,
          },
        });
        if (!confirmed) throw new Error("Invoice creation cancelled by user");
        return await runWithAuthority(() => ({ paymentRequest: receive.invoice }));
      }

      // A wallet without Lightning cannot make an invoice: say so before asking.
      if (active && !canPayLightning(active)) {
        throw new ProviderRequestError(
          "The active wallet cannot create a Lightning invoice",
          "METHOD_NOT_SUPPORTED",
        );
      }
      // Ask first; the wallet creates the invoice only once the user approves.
      const confirmed = await showUserConfirmation({
        type: "WEBLN_MAKE_INVOICE",
        domain: domain || "Unknown Origin",
        params: {
          amountSats,
          memo: memo || "No description",
          layer: active ?? undefined,
        },
      });
      if (!confirmed) throw new Error("Invoice creation cancelled by user");
      const result = await runWithAuthority(() =>
        protocolManager.createInvoice({
          amount: amountSats,
          description: memo,
        }),
      );
      assertLightningInvoice(result.invoice);
      return await runWithAuthority(() => ({ paymentRequest: result.invoice }));
    }

    default:
      return UNHANDLED_WEBLN_MESSAGE;
  }
}
