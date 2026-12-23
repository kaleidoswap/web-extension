import type { WebappHandlerContext } from "./webapp-handler-types";
import {
  signPsbt as signPsbtFromMnemonic,
  decodePsbtMeta,
  decodeRawTxMeta,
  finalizePsbt,
  newlySignedPsbtInputs,
  psbtHexInputOutpoints,
  reviewPsbtInputs,
} from "@/lib/wallet/psbt-signer";
import { assessRgbPsbtInputs } from "@/lib/wallet/rgb-psbt-guard";
import type { RgbL1DappExtensions } from "@/protocols/rgb-l1/dapp-extensions";
import { signBip322Simple, signOnchainMessage, deriveOnchainAccounts } from "@/lib/wallet/bip322";
import { noteLiquidTransactionBroadcast } from "@/background/assets";
import { sendBtcGuarded } from "@/background/guarded-btc-send";
import { broadcastViaEsplora } from "@/lib/wallet/broadcast";
import { assertSafeToSign, signWeblnMessage } from "@/lib/wallet/ln-message-sign";
import { decodeBip21, isBip21Uri } from "@/lib/transfers/bip21";
import { decodeInvoiceWithFallback } from "@/lib/transfers/invoice-decode";
import { BTC_ALLOWANCE_ASSET } from "./permission-store";
import {
  assertBitcoinOnlyInvoice,
  executeSiteLightningPayment,
  lightningFeeCapSats,
  reserveLightningSpend,
} from "./site-lightning-payment";
// A window closed without an answer throws POPUP_CLOSED instead of reading as a denial.
import { ProviderRequestError } from "./provider-errors";
import { assertSitePayableInvoice, siteInvoicePaymentAmounts } from "./webln-messages";

/** `options.toSignInputs[].index` (UniSat-style `window.bitcoin.signPsbt`). */
function toSignInputIndexes(options: unknown): number[] | undefined {
  const list = (options as { toSignInputs?: unknown } | undefined)?.toSignInputs;
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.length === 0) {
    throw new ProviderRequestError(
      "options.toSignInputs must be a non-empty array",
      "INVALID_PARAMS",
    );
  }
  const indexes = list.map((entry) => (entry as { index?: unknown } | null)?.index);
  if (!indexes.every((i) => Number.isInteger(i) && (i as number) >= 0)) {
    throw new ProviderRequestError(
      "options.toSignInputs[].index must be an input index",
      "INVALID_PARAMS",
    );
  }
  return [...new Set(indexes as number[])];
}

type WebbtcPaymentTarget =
  { kind: "lightning"; invoice: string } | { kind: "onchain"; address: string; amountSats: number };

function stripLightningUri(input: string): string | null {
  const trimmed = input.trim();
  const lower = trimmed.toLowerCase();
  const withoutScheme = lower.startsWith("web+lightning:")
    ? trimmed.slice("web+lightning:".length)
    : lower.startsWith("lightning:")
      ? trimmed.slice("lightning:".length)
      : trimmed;
  const invoice = withoutScheme.split("?")[0].trim();
  return /^(lnbc|lntb|lnbcrt)[a-z0-9]+$/i.test(invoice) ? invoice : null;
}

function btcToSats(amountBtc: number | undefined): number | null {
  if (amountBtc === undefined) return null;
  const sats = Math.round(amountBtc * 100_000_000);
  return Number.isSafeInteger(sats) && sats > 0 ? sats : null;
}

export function resolveWebbtcPaymentRequest(paymentRequest: string): WebbtcPaymentTarget {
  const lightning = stripLightningUri(paymentRequest);
  if (lightning) return { kind: "lightning", invoice: lightning };

  if (!isBip21Uri(paymentRequest)) {
    throw new Error("Unsupported WebBTC payment request");
  }

  const parsed = decodeBip21(paymentRequest);
  if (!parsed) throw new Error("Invalid BIP-21 payment request");

  if (parsed.lightning) {
    const invoice = stripLightningUri(parsed.lightning);
    if (!invoice) throw new Error("BIP-21 lightning fallback is not a BOLT-11 invoice");
    return { kind: "lightning", invoice };
  }

  if (!parsed.address) {
    throw new Error("BIP-21 payment request contains no on-chain address");
  }
  const amountSats = btcToSats(parsed.amount);
  if (!amountSats) {
    throw new Error("BIP-21 on-chain payment request requires a positive amount");
  }
  return { kind: "onchain", address: parsed.address, amountSats };
}

export const UNHANDLED_BITCOIN_MESSAGE = Symbol("unhandled-bitcoin-message");
export async function handleBitcoinMessage(
  {
    type,
    params,
    origin,
    domain,
    protocolManager,
    adapter,
    getWalletMnemonic,
    getActiveBitcoinNetwork,
    handleWebAppRequest,
    showUserConfirmation,
    runWithAuthority,
  }: WebappHandlerContext,
  webbtcPayment?: WebbtcPaymentTarget,
): Promise<unknown> {
  switch (type) {
    case "SIGN_MESSAGE":
    case "WEBLN_SIGN_MESSAGE": {
      const message = params.message as string;
      // Anti-phishing: refuse to sign the LNURL-auth canonical phrase.
      // Any caller that obtained that signature could impersonate the
      // user across every LNURL-auth service.
      assertSafeToSign(message);

      const confirmed = await showUserConfirmation({
        type: "SIGN_MESSAGE",
        domain: domain || "Unknown Origin",
        params: { message },
      });
      if (!confirmed) throw new Error("Message signing cancelled by user");

      // Not the adapter's signMessage: Spark and Arkade sign with the shared
      // wallet message key, which would let sites link the user.
      return await runWithAuthority(() => {
        const mnemonic = getWalletMnemonic();
        if (!mnemonic) throw new Error("Wallet is locked");
        return { message, signature: signWeblnMessage(message, origin, mnemonic) };
      });
    }

    case "VERIFY_MESSAGE":
    case "WEBLN_VERIFY_MESSAGE": {
      const message = params.message as string;
      const signature = params.signature as string;
      // Recover the signing pubkey from the LND-style zbase32 signature.
      // Routes through ProtocolManager which delegates to the adapter's
      // verifyMessage when implemented, or falls back to the generic
      // recoverable-ECDSA path.
      let pubkey: string;
      try {
        pubkey = await protocolManager.verifyMessage(message, signature);
      } catch {
        throw new Error("Invalid signature");
      }
      const claimed = (params.pubkey as string) || undefined;
      if (claimed && claimed.toLowerCase() !== pubkey.toLowerCase()) {
        throw new Error("Signature does not match expected pubkey");
      }
      return { valid: true, pubkey, message };
    }

    case "WEBBTC_SIGN_PSBT": {
      const psbt = params.psbt as string;
      const requested = Array.isArray(params.signInputs)
        ? (params.signInputs as number[])
        : undefined;

      // Decode for the confirmation popup — throws on malformed input before
      // any UI is shown so the dApp gets a clean error instead of a confusing popup.
      const meta = decodePsbtMeta(psbt, await getActiveBitcoinNetwork());
      if (!meta.isValid) {
        throw new Error("Invalid PSBT: could not decode the provided data");
      }

      const reviewMnemonic = getWalletMnemonic();
      if (!reviewMnemonic) throw new Error("Wallet is locked");
      const inputs = reviewPsbtInputs(psbt, reviewMnemonic, requested);
      // Check non-standard sighashes on requested inputs before ownership so a
      // caller cannot probe whether the wallet owns a pubkey via SIGHASH_NONE.
      for (const index of requested ?? []) {
        const entry = inputs[index];
        if (entry?.nonStandardSighash) {
          throw new ProviderRequestError(
            `Refusing to sign input ${entry.index} with sighash ${entry.sighash}`,
            "UNSAFE_PSBT",
          );
        }
      }
      for (const index of requested ?? []) {
        if (!inputs[index]?.owned) {
          throw new ProviderRequestError(
            `Input ${index} cannot be signed by this wallet`,
            "INVALID_PARAMS",
          );
        }
      }
      const unsafe = inputs.find(
        (i) => i.owned && i.nonStandardSighash && (!requested || requested.includes(i.index)),
      );
      if (unsafe) {
        throw new ProviderRequestError(
          `Refusing to sign input ${unsafe.index} with sighash ${unsafe.sighash}`,
          "UNSAFE_PSBT",
        );
      }

      // Guard RGB-L1 colored UTXOs even on window.webbtc/window.bitcoin so a
      // dApp cannot bypass window.rgb.signPsbt's colored-output protection.
      // Fails closed: once an RGB wallet is connected, an error while checking
      // its outputs refuses the request instead of skipping the check.
      if (protocolManager.isProtocolSupported("RGB_L1")) {
        const rgbAdapter = protocolManager.getAdapter("RGB_L1");
        const rgbExt = rgbAdapter as unknown as Partial<RgbL1DappExtensions>;
        if (rgbAdapter.isConnected() && typeof rgbExt.listRgbWalletUtxos === "function") {
          let assessment: ReturnType<typeof assessRgbPsbtInputs>;
          try {
            assessment = assessRgbPsbtInputs(
              psbtHexInputOutpoints(psbt),
              await rgbExt.listRgbWalletUtxos(),
            );
          } catch {
            throw new ProviderRequestError(
              "Refusing to sign: could not check whether the inputs are RGB outputs. Try again.",
              "UNSAFE_PSBT",
            );
          }
          if (assessment.kind === "unsafe") {
            throw new ProviderRequestError(
              `Refusing to sign: input(s) ${assessment.inputs.join(", ")} are RGB outputs, which can carry assets that signing outside an RGB transfer would destroy`,
              "UNSAFE_PSBT",
            );
          }
        }
      }

      const confirmed = await showUserConfirmation({
        type: "WEBBTC_SIGN_PSBT",
        domain: domain || "Unknown Origin",
        params: {
          inputCount: meta.inputCount,
          outputCount: meta.outputCount,
          outputs: meta.outputs,
          totalOutSats: meta.totalOutSats,
          feeSats: meta.feeSats,
          psbtBytes: Math.ceil(psbt.length / 2),
          psbtInputs: inputs.map(({ index, sighash, willSign }) => ({ index, sighash, willSign })),
        },
      });
      if (!confirmed) throw new Error("PSBT signing cancelled by user");

      // Re-read the mnemonic after confirmation so locking the wallet while the
      // popup is open prevents signing with a pre-captured secret.
      const mnemonic = getWalletMnemonic();
      if (!mnemonic) throw new Error("Wallet is locked");

      const toSign = inputs.filter((i) => i.willSign).map((i) => i.index);

      // Try the adapter's own signPsbt first (may have protocol-native key access).
      // Fall back to mnemonic-based BIP32 signing if the adapter doesn't implement it.
      let signed: string;
      let unchanged: boolean;

      const adapterSigner = adapter as unknown as {
        signPsbt?: (p: string) => Promise<{ psbt: string; unchanged: boolean }>;
      };

      if (typeof adapterSigner.signPsbt === "function") {
        const result = await runWithAuthority(() => adapterSigner.signPsbt!(psbt));
        signed = result.psbt;
        unchanged = result.unchanged;
      } else {
        const result = await runWithAuthority(() => signPsbtFromMnemonic(psbt, mnemonic, toSign));
        signed = result.psbt;
        unchanged = result.unchanged;
      }

      // Whatever signed it, hand back only signatures on the inputs the user saw
      // marked "will sign".
      const extra = newlySignedPsbtInputs(psbt, signed).filter((i) => !toSign.includes(i));
      if (extra.length > 0) {
        throw new ProviderRequestError(
          `Refusing to return a PSBT signed on input(s) ${extra.join(", ")} that were not approved`,
          "UNSAFE_PSBT",
        );
      }

      return await runWithAuthority(() => ({ psbt: signed, signed, hex: signed, unchanged }));
    }

    case "WEBBTC_SIGN_MESSAGE": {
      // BIP-322 message signing against a Bitcoin address derived from the
      // wallet mnemonic (BIP-84 P2WPKH by default, BIP-86 P2TR when the dApp
      // asks for the taproot address). Distinct key + wire format from the
      // LND-style webln.signMessage above.
      const message = params.message as string;
      const requestedAddress = (params.address as string | undefined) || undefined;
      // Anti-phishing: refuse the LNURL-auth canonical phrase (signBip322Simple
      // also guards, but reject before showing any popup).
      assertSafeToSign(message);

      const confirmed = await showUserConfirmation({
        type: "WEBBTC_SIGN_MESSAGE",
        domain: domain || "Unknown Origin",
        params: { message, address: requestedAddress || "wallet address" },
      });
      if (!confirmed) throw new Error("Message signing cancelled by user");

      const mnemonic = getWalletMnemonic();
      if (!mnemonic) throw new Error("Wallet is locked");
      const connectionInfo = await adapter
        .getConnectionInfo()
        .catch(() => ({}) as { network?: string });
      const result = await runWithAuthority(() =>
        signBip322Simple({
          message,
          mnemonic,
          network: connectionInfo.network,
          requestedAddress,
        }),
      );
      return { message: result.message, signature: result.signature, address: result.address };
    }

    case "WEBBTC_FINALIZE_PSBT": {
      // Finalize a fully-signed PSBT and return the raw network tx hex. No
      // funds move yet (broadcast is a separate, separately-confirmed call),
      // but we still confirm so the user sees the dApp assembling a tx.
      const psbt = params.psbt as string;
      const meta = decodePsbtMeta(psbt, await getActiveBitcoinNetwork());
      if (!meta.isValid) {
        throw new Error("Invalid PSBT: could not decode the provided data");
      }
      const confirmed = await showUserConfirmation({
        type: "WEBBTC_FINALIZE_PSBT",
        domain: domain || "Unknown Origin",
        params: {
          inputCount: meta.inputCount,
          outputCount: meta.outputCount,
          outputs: meta.outputs,
          totalOutSats: meta.totalOutSats,
          feeSats: meta.feeSats,
        },
      });
      if (!confirmed) throw new Error("PSBT finalization cancelled by user");
      const { txHex, txid } = await runWithAuthority(() => finalizePsbt(psbt));
      return { hex: txHex, txHex, txid };
    }

    case "WEBBTC_BROADCAST_TX": {
      // Broadcasting publishes a transaction to the network — irreversible —
      // so always confirm. Prefer the active adapter's node; fall back to a
      // public Esplora broadcaster for the wallet's network.
      const txHex = (params.txHex ?? params.tx ?? params.hex) as string;
      const rawMeta = decodeRawTxMeta(txHex, await getActiveBitcoinNetwork());
      const confirmed = await showUserConfirmation({
        type: "WEBBTC_BROADCAST_TX",
        domain: domain || "Unknown Origin",
        params: {
          txBytes: Math.ceil(txHex.length / 2),
          ...(rawMeta ? { outputs: rawMeta.outputs, totalOutSats: rawMeta.totalOutSats } : {}),
        },
      });
      if (!confirmed) throw new Error("Broadcast cancelled by user");

      const broadcaster = adapter as unknown as {
        broadcastTransaction?: (hex: string) => Promise<{ txid: string }>;
      };
      if (typeof broadcaster.broadcastTransaction === "function") {
        return await runWithAuthority(() => broadcaster.broadcastTransaction!(txHex));
      }
      const connectionInfo = await adapter
        .getConnectionInfo()
        .catch(() => ({}) as { network?: string });
      return await runWithAuthority(() => broadcastViaEsplora(txHex, connectionInfo.network));
    }

    // ── window.bitcoin (Bitcoin Wallet Standard) ──────────────────────────
    case "BITCOINWALLET_GET_ACCOUNTS": {
      const mnemonic = getWalletMnemonic();
      if (!mnemonic) throw new Error("Wallet is locked");
      const accounts = deriveOnchainAccounts(mnemonic, await getActiveBitcoinNetwork());
      return { accounts: [accounts.p2wpkh.address, accounts.p2tr.address] };
    }

    case "BITCOINWALLET_GET_PUBLIC_KEY": {
      const mnemonic = getWalletMnemonic();
      if (!mnemonic) throw new Error("Wallet is locked");
      const accounts = deriveOnchainAccounts(mnemonic, await getActiveBitcoinNetwork());
      return { publicKey: accounts.p2wpkh.publicKey, address: accounts.p2wpkh.address };
    }

    case "BITCOINWALLET_SIGN_MESSAGE": {
      const message = params.message as string;
      const sigType = (params.type as "ecdsa" | "bip322-simple" | undefined) ?? "ecdsa";
      const requestedAddress = (params.address as string | undefined) || undefined;
      assertSafeToSign(message);
      const confirmed = await showUserConfirmation({
        type: "BITCOINWALLET_SIGN_MESSAGE",
        domain: domain || "Unknown Origin",
        params: { message, sigType },
      });
      if (!confirmed) throw new Error("Message signing cancelled by user");
      const mnemonic = getWalletMnemonic();
      if (!mnemonic) throw new Error("Wallet is locked");
      const network = await getActiveBitcoinNetwork();
      const result = await runWithAuthority(() =>
        signOnchainMessage({
          message,
          mnemonic,
          network,
          type: sigType,
          requestedAddress,
        }),
      );
      return { signature: result.signature, address: result.address, messageType: result.type };
    }

    case "BITCOINWALLET_SIGN_PSBT": {
      // Reuse the WEBBTC_SIGN_PSBT path (adapter/mnemonic signing + popup).
      const signInputs = toSignInputIndexes(params.options);
      const signed = (await handleWebAppRequest({
        type: "WEBBTC_SIGN_PSBT",
        params: { psbt: params.psbt, ...(signInputs ? { signInputs } : {}) },
        domain,
        origin,
      })) as { psbt: string };
      return { psbt: signed.psbt, hex: signed.psbt };
    }

    case "BITCOINWALLET_PUSH_PSBT": {
      // Finalize a signed PSBT and broadcast it (Unisat pushPsbt semantics).
      const psbt = params.psbt as string;
      const meta = decodePsbtMeta(psbt, await getActiveBitcoinNetwork());
      if (!meta.isValid) {
        throw new Error("Invalid PSBT: could not decode the provided data");
      }
      const confirmed = await showUserConfirmation({
        type: "WEBBTC_BROADCAST_TX",
        domain: domain || "Unknown Origin",
        params: {
          txBytes: Math.ceil(psbt.length / 2),
          outputs: meta.outputs,
          totalOutSats: meta.totalOutSats,
          feeSats: meta.feeSats,
        },
      });
      if (!confirmed) throw new Error("Broadcast cancelled by user");
      const { txHex } = finalizePsbt(psbt);
      const broadcaster = adapter as unknown as {
        broadcastTransaction?: (hex: string) => Promise<{ txid: string }>;
      };
      if (typeof broadcaster.broadcastTransaction === "function") {
        return await runWithAuthority(() => broadcaster.broadcastTransaction!(txHex));
      }
      const network = await getActiveBitcoinNetwork();
      return await runWithAuthority(() => broadcastViaEsplora(txHex, network));
    }

    case "BITCOINWALLET_SEND_BITCOIN": {
      // Reuse the WEBBTC_SEND_TRANSACTION path (adapter send + popup).
      return await handleWebAppRequest({
        type: "WEBBTC_SEND_TRANSACTION",
        params: { address: params.address, amount: Number(params.amount) },
        domain,
        origin,
      });
    }

    case "WEBBTC_SEND_TRANSACTION": {
      const address = params.address as string;
      const amount = Number(params.amount);
      const confirmed = await showUserConfirmation({
        type: "WEBBTC_SEND_TRANSACTION",
        domain: domain || "Unknown Origin",
        params: { address, amountSats: amount, layer: adapter.protocolName },
      });
      if (!confirmed) throw new Error("On-chain send cancelled by user");
      if (typeof adapter.sendBtcOnchain !== "function") {
        throw new Error("On-chain send not supported by active protocol");
      }
      const result = await sendBtcGuarded(
        adapter,
        { address, amount },
        {
          fromSite: true,
          dispatch: runWithAuthority,
          onLiquidBroadcast: () => noteLiquidTransactionBroadcast(),
        },
      );
      return { txid: (result as Record<string, unknown>).txid as string };
    }

    case "WEBBTC_SEND_PAYMENT": {
      if (!webbtcPayment) throw new Error("Missing resolved WebBTC payment target");
      const target = webbtcPayment;
      if (target.kind === "lightning") {
        const bolt11 = await assertSitePayableInvoice(protocolManager, target.invoice);
        const invoiceDetails = await decodeInvoiceWithFallback(protocolManager, target.invoice);
        assertBitcoinOnlyInvoice(invoiceDetails);
        const { amountMsat, amountSats, allowanceSats } = siteInvoicePaymentAmounts(
          invoiceDetails,
          bolt11,
        );
        const reservation = await reserveLightningSpend(
          origin,
          allowanceSats,
          lightningFeeCapSats({
            protocol: protocolManager.getActiveProtocol(),
            invoice: target.invoice,
          }),
        );
        if (!reservation.reserved) {
          const confirmed = await showUserConfirmation({
            type: "WEBLN_SEND_PAYMENT",
            domain: domain || "Unknown Origin",
            params: {
              invoice: target.invoice,
              amount: amountMsat ?? amountSats,
              amountSats: allowanceSats,
              amountMsat,
              description: invoiceDetails.description || "WebBTC Lightning payment",
              layer: protocolManager.getActiveProtocol() ?? undefined,
              allowance: reservation.hasAllowance
                ? { assetId: BTC_ALLOWANCE_ASSET, remaining: reservation.remaining }
                : undefined,
            },
          });
          if (!confirmed) throw new Error("WebBTC payment cancelled by user");
        }
        const { feeCapSats } = reservation;
        const payment = await executeSiteLightningPayment({
          manager: protocolManager,
          scope: origin,
          reservation,
          amountSats: allowanceSats,
          invoice: target.invoice,
          invoicePaymentHash: invoiceDetails.paymentHash || invoiceDetails.payment_hash,
          send: () =>
            runWithAuthority(() =>
              protocolManager.sendPayment({
                invoice: target.invoice,
                ...(feeCapSats === undefined ? {} : { maxFeeSats: feeCapSats }),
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

      const confirmed = await showUserConfirmation({
        type: "WEBBTC_SEND_TRANSACTION",
        domain: domain || "Unknown Origin",
        params: {
          address: target.address,
          amountSats: target.amountSats,
          layer: adapter.protocolName,
        },
      });
      if (!confirmed) throw new Error("WebBTC payment cancelled by user");
      if (typeof adapter.sendBtcOnchain !== "function") {
        throw new Error("On-chain send not supported by active protocol");
      }
      const result = await sendBtcGuarded(
        adapter,
        { address: target.address, amount: target.amountSats },
        {
          fromSite: true,
          dispatch: runWithAuthority,
          onLiquidBroadcast: () => noteLiquidTransactionBroadcast(),
        },
      );
      return { txid: (result as Record<string, unknown>).txid as string };
    }

    default:
      return UNHANDLED_BITCOIN_MESSAGE;
  }
}
