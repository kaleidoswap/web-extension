import {
  rgbInvoiceAssetMismatch,
  RGB_INVOICE_ASSET_MISMATCH,
} from "@/lib/transfers/invoice-decode";
import {
  useState,
  useEffect,
  useCallback,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import {
  classifyWithdrawDestination,
  normalizeWithdrawDecodedLnInvoice,
  normalizeWithdrawDecodedRgbInvoice,
  resolveWithdrawLightningInvoiceState,
  resolveWithdrawRgbInvoiceState,
  rgbInvoiceExpiryIssue,
  rgbInvoiceExpiryMessage,
  type WithdrawDetectedAddressType,
  type WithdrawDecodedLnInvoice,
  type WithdrawDecodedRgbInvoice,
} from "@/lib/transfers/execution";
import {
  isBip21Uri,
  decodeBip21,
  listBip21Options,
  isLiquidUri,
  decodeLiquidUri,
  type Bip21Option,
} from "@/lib/transfers/bip21";
import { detectCrossChainAddress, type CrossChainFamily } from "@/lib/transfers/crosschain";
import {
  resolveLnurlPayParams,
  decodeLnurlBech32,
  lnurlPayFixedAmountSat,
  LnurlUnreachableError,
  type ResolvedLnurlPay,
} from "@/lib/transfers/lnurl";
import { useWalletStore } from "@/store/wallet-store";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";
import type { WithdrawAssetOption } from "@/lib/transfers/withdraw-execution";
import { BTC_ASSET_ID } from "@/types/wallet";
import type { ProtocolType } from "@/protocols/types/base";
import type { ConnectionMap } from "@/lib/wallet/accounts";
import type { AccountId } from "@/lib/wallet/routing";
import { validateDestinationNetworkCompatibility } from "@/lib/wallet/networks";
import { looksLikeSparkAddress } from "@/lib/transfers/spark-address";
import { resolveLiquidUriPayment } from "@/lib/transfers/liquid-uri";
import { findRgbSendToRecipient } from "@/lib/transfers/rgb-transfer-phase";
import { groupWholeUnits } from "@/lib/assets/amounts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface UseWithdrawDestinationArgs {
  isConnected: ConnectionMap;
  firstConnectedProtocol: ProtocolType | undefined;
  allAssets: WithdrawAssetOption[];
  selectedAssetId: string;
  setSelectedAssetId: (id: string) => void;
  setAmount: (amount: string) => void;
  setWalletChoice: (choice: AccountId) => void;
  fetchBalance: (
    assetId: string,
    mode?: "spendable" | "offchain_outbound",
    protocol?: ProtocolType,
  ) => Promise<void>;
  witnessAmountSat: number;
  setWitnessAmountSat: (val: number) => void;
  toast: ReturnType<typeof import("kaleido-ui").useToast>["toast"];
}

export interface LnurlUnreachable {
  host: string;
  /** HTTP status when the host answered; absent for a network failure. */
  status?: number;
}

export interface WithdrawDestinationState {
  destination: string;
  setDestination: (val: string) => void;
  resolvedDestination: string;
  setResolvedDestination: (val: string) => void;
  addressType: WithdrawDetectedAddressType;
  isDecoding: boolean;
  validationError: string | null;
  setValidationError: Dispatch<SetStateAction<string | null>>;
  /** The error detection reported for the current destination, if any. */
  destinationError: string | null;
  decodedLnInvoice: WithdrawDecodedLnInvoice | null;
  setDecodedLnInvoice: (val: WithdrawDecodedLnInvoice | null) => void;
  decodedRgbInvoice: WithdrawDecodedRgbInvoice | null;
  lnurlPayData: ResolvedLnurlPay | null;
  isResolvingLnurl: boolean;
  /**
   * A recognised Lightning address / LNURL whose service could not be reached.
   * Not a format problem: `addressType` stays `lightning-address`/`lnurl-pay`.
   */
  lnurlUnreachable: LnurlUnreachable | null;
  /** Fetch the pay request of the current Lightning address / LNURL again. */
  retryLnurlResolution: () => void;
  lastDecodedPaymentHash: string | null;
  /** Non-null when a BIP21 URI with multiple payment options is pasted. */
  bip21Options: Bip21Option[] | null;
  /** Call this when the user picks an option from the BIP21 picker. */
  selectBip21Option: (option: Bip21Option) => void;
  /**
   * Non-null when the pasted destination is an EVM/Solana address — a
   * cross-chain (Orchestra) withdrawal. `addressType` is `"crosschain"` then.
   */
  crossChain: { family: CrossChainFamily; address: string } | null;
  handlePaste: () => void;
  clearDestination: () => void;
}

/**
 * Peek a pasted LNURL to see if it is an auth (login) request. Auth URLs embed
 * `tag=login` in the query per LUD-04, so we can detect them without a network
 * fetch. Used to divert LNURL-auth out of the withdraw flow (it isn't a
 * withdraw or pay) into the dedicated LNURL-auth view.
 */
function isLnurlAuth(input: string): boolean {
  const lower = input.trim().toLowerCase();
  if (!lower.startsWith("lnurl1") && !lower.startsWith("lightning:lnurl1")) return false;
  try {
    return new URL(decodeLnurlBech32(input)).searchParams.get("tag") === "login";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useWithdrawDestination(args: UseWithdrawDestinationArgs): WithdrawDestinationState {
  const {
    isConnected,
    firstConnectedProtocol,
    allAssets,
    selectedAssetId,
    setSelectedAssetId,
    setAmount,
    setWalletChoice,
    fetchBalance,
    witnessAmountSat,
    setWitnessAmountSat,
    toast,
  } = args;

  const { t } = useTranslation();
  const translateError = useTranslateCaughtError();

  // Store actions for diverting LNURL-auth to its dedicated view.
  const setPendingLnurlIntent = useWalletStore((s) => s.setPendingLnurlIntent);
  const setCurrentView = useWalletStore((s) => s.setCurrentView);
  const sparkNetwork = useWalletStore((s) => s.accounts.SPARK?.network);
  const liquidNetwork = useWalletStore((s) => s.accounts.LIQUID?.network);

  // ---- Core state ----
  const [destination, setDestination] = useState("");
  const [resolvedDestination, setResolvedDestination] = useState("");
  const [addressType, setAddressType] = useState<WithdrawDetectedAddressType>("unknown");
  const [isDecoding, setIsDecoding] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  // Kept apart from `validationError`, which payment failures also write, so
  // a detection error keeps Review blocked without blocking a retry.
  const [destinationError, setDestinationError] = useState<string | null>(null);
  const setDetectionError = useCallback((message: string | null) => {
    setValidationError(message);
    setDestinationError(message);
  }, []);

  // ---- Decoded invoice data ----
  const [decodedLnInvoice, setDecodedLnInvoice] = useState<WithdrawDecodedLnInvoice | null>(null);
  const [decodedRgbInvoice, setDecodedRgbInvoice] = useState<WithdrawDecodedRgbInvoice | null>(
    null,
  );

  // ---- LNURL state ----
  const [lnurlPayData, setLnurlPayData] = useState<ResolvedLnurlPay | null>(null);
  const [isResolvingLnurl, setIsResolvingLnurl] = useState(false);
  const [lnurlUnreachable, setLnurlUnreachable] = useState<LnurlUnreachable | null>(null);
  // What the current destination resolves through, for a retry.
  const lnurlTargetRef = useRef<{ input: string; kind: "lightning-address" | "lnurl-pay" } | null>(
    null,
  );

  // ---- Payment hash extracted during decode ----
  const [lastDecodedPaymentHash, setLastDecodedPaymentHash] = useState<string | null>(null);

  // ---- BIP21 multi-option picker ----
  const [bip21Options, setBip21Options] = useState<Bip21Option[] | null>(null);

  // ---- Cross-chain (Orchestra) EVM/Solana recipient ----
  const [crossChain, setCrossChain] = useState<{
    family: CrossChainFamily;
    address: string;
  } | null>(null);

  // ---- Debounce ref ----
  const decodeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped whenever the destination changes or a decode starts; a decode
  // whose generation is no longer current must not write any state.
  const decodeSeqRef = useRef(0);

  // =========================================================================
  // Address detection & invoice decoding
  // =========================================================================

  const resolveLnurlDestination = useCallback(
    async (
      input: string,
      kind: "lightning-address" | "lnurl-pay",
      isStale: () => boolean,
    ): Promise<void> => {
      lnurlTargetRef.current = { input, kind };
      setLnurlUnreachable(null);
      setDetectionError(null);
      setIsResolvingLnurl(true);
      try {
        const resolved = await resolveLnurlPayParams(input);
        if (isStale()) return;
        setLnurlPayData(resolved);

        // Auto-fill the amount when the service accepts exactly one.
        const fixedSat = lnurlPayFixedAmountSat(resolved.params);
        if (fixedSat !== null) setAmount(groupWholeUnits(String(fixedSat)));

        await fetchBalance(BTC_ASSET_ID);
      } catch (err) {
        if (isStale()) return;
        // The address was recognised; only its service failed. Neither case
        // is reported as an invalid format.
        if (err instanceof LnurlUnreachableError) {
          setLnurlUnreachable({ host: err.host, status: err.status });
        } else {
          setDetectionError(
            t(
              kind === "lightning-address"
                ? "errors.resolveLightningAddressFailed"
                : "errors.resolveLnurlFailed",
              { message: translateError(err) },
            ),
          );
        }
      } finally {
        if (!isStale()) setIsResolvingLnurl(false);
      }
    },
    [fetchBalance, setAmount, setDetectionError, t, translateError],
  );

  const retryLnurlResolution = useCallback(() => {
    const target = lnurlTargetRef.current;
    if (!target) return;
    const seq = ++decodeSeqRef.current;
    void resolveLnurlDestination(target.input, target.kind, () => seq !== decodeSeqRef.current);
  }, [resolveLnurlDestination]);

  const detectAndDecode = useCallback(
    async (input: string) => {
      const seq = ++decodeSeqRef.current;
      const isStale = () => seq !== decodeSeqRef.current;

      setDecodedLnInvoice(null);
      setDecodedRgbInvoice(null);
      setLnurlPayData(null);
      setIsResolvingLnurl(false);
      setLnurlUnreachable(null);
      lnurlTargetRef.current = null;
      setDetectionError(null);
      setLastDecodedPaymentHash(null);
      setCrossChain(null);

      if (!input) {
        setAddressType("unknown");
        setResolvedDestination("");
        return;
      }

      setIsDecoding(true);
      setAmount("");

      try {
        const trimmed = input.trim();

        // ---- BIP21 URI handling ----
        // bitcoin:<address>?ark=<arkAddress>&amount=<btc>&lightning=<invoice>
        if (isBip21Uri(trimmed)) {
          const bip21 = decodeBip21(trimmed);
          if (!bip21) {
            setAddressType("invalid");
            setResolvedDestination("");
            setDetectionError("Invalid BIP21 URI format.");
            setIsDecoding(false);
            return;
          }

          // Pre-fill amount when encoded in the URI (BTC -> sats)
          if (bip21.amount !== undefined && bip21.amount > 0) {
            const sats = Math.round(bip21.amount * 100_000_000);
            setAmount(groupWholeUnits(String(sats)));
          }

          const options = listBip21Options(bip21);
          if (options.length === 0) {
            setAddressType("invalid");
            setResolvedDestination("");
            setDetectionError("BIP21 URI contains no usable address.");
            setIsDecoding(false);
            return;
          }

          // Multiple options → show picker; single option → resolve directly.
          if (options.length > 1) {
            setBip21Options(options);
            setAddressType("unknown");
            setIsDecoding(false);
            return;
          }

          // Single option: resolve transparently.
          const [only] = options;
          setBip21Options(null);
          // fall through to standard classification below
          const effectiveAddress = only.value;
          setResolvedDestination(effectiveAddress);
          const classifiedType = classifyWithdrawDestination(effectiveAddress);

          if (classifiedType === "bitcoin") {
            setAddressType("bitcoin");
            setSelectedAssetId(BTC_ASSET_ID);
            await fetchBalance(BTC_ASSET_ID);
            if (isStale()) return;
          } else if (classifiedType === "lightning") {
            setAddressType("lightning");
            setSelectedAssetId(BTC_ASSET_ID);
            try {
              const lnDecodeProtocol: ProtocolType | undefined = isConnected.RGB
                ? "RGB_LN"
                : firstConnectedProtocol;
              const decoded = await backgroundApi.decodeInvoice(effectiveAddress, lnDecodeProtocol);
              if (isStale()) return;
              const invoice = normalizeWithdrawDecodedLnInvoice(
                decoded as unknown as Record<string, unknown>,
                { rawInvoice: effectiveAddress },
              );
              setDecodedLnInvoice(invoice);
              setLastDecodedPaymentHash(invoice.paymentHash);
              const nextState = resolveWithdrawLightningInvoiceState({
                invoice,
                assets: allAssets,
              });
              setSelectedAssetId(nextState.selectedAssetId);
              setAmount(nextState.amount);
              await fetchBalance(nextState.balanceRequest.assetId, nextState.balanceRequest.mode);
              if (isStale()) return;
            } catch (err: unknown) {
              if (isStale()) return;
              setDetectionError(
                t("errors.decodeLightningInvoiceFailed", { message: translateError(err) }),
              );
              setAddressType("invalid");
            }
          } else if (classifiedType === "arkade") {
            setAddressType("arkade");
            setSelectedAssetId(BTC_ASSET_ID);
            setWalletChoice("ARKADE");
            if (!isConnected.ARKADE) {
              setDetectionError(
                "Error: Arkade wallet is not connected. Connect Arkade before sending to an Ark address.",
              );
            } else {
              await fetchBalance(BTC_ASSET_ID, "spendable", "ARKADE");
              if (isStale()) return;
            }
          } else if (classifiedType === "spark") {
            setAddressType("spark");
            setWalletChoice("SPARK");
            setSelectedAssetId(BTC_ASSET_ID);
            const sparkNetworkError = sparkNetwork
              ? validateDestinationNetworkCompatibility({
                  destination: effectiveAddress,
                  addressType: "spark",
                  accountNetwork: sparkNetwork,
                })
              : null;
            if (!isConnected.SPARK) {
              setDetectionError(
                "Error: Spark wallet is not connected. Connect Spark before sending to a Spark address.",
              );
            } else if (sparkNetworkError) {
              setDetectionError(sparkNetworkError);
            } else {
              await fetchBalance(BTC_ASSET_ID, "spendable", "SPARK");
              if (isStale()) return;
            }
          } else if (classifiedType === "liquid") {
            setAddressType("liquid");
            // Mirror the plain-address branch: keep BTC ("BTC on Liquid"), keep a
            // pre-selected Liquid asset, else default to a Liquid asset — never
            // the L-BTC policy row (layer BTC_LIQUID), which the selector hides.
            const isBtcSelected = selectedAssetId === BTC_ASSET_ID;
            const preSelected = allAssets.find(
              (a) =>
                a.asset_id === selectedAssetId &&
                a.protocol === "LIQUID" &&
                a.layer !== "BTC_LIQUID",
            );
            const firstLiquid = allAssets.find(
              (a) => a.protocol === "LIQUID" && a.layer !== "BTC_LIQUID",
            );
            const effectiveAssetId = isBtcSelected
              ? BTC_ASSET_ID
              : preSelected
                ? selectedAssetId
                : (firstLiquid?.asset_id ?? BTC_ASSET_ID);
            setSelectedAssetId(effectiveAssetId);
            if (!isConnected.LIQUID) {
              setDetectionError(
                "Error: Liquid wallet is not connected. Connect Liquid before sending to a Liquid address.",
              );
            } else {
              await fetchBalance(effectiveAssetId, "spendable", "LIQUID");
              if (isStale()) return;
            }
          } else {
            setAddressType("invalid");
            setDetectionError("Unsupported address type in BIP21 URI.");
          }

          setIsDecoding(false);
          return;
        }

        // ---- Liquid payment URI ----
        // liquidnetwork:<address>?amount=<whole units>&assetid=<hex>
        // The scheme wraps a Liquid address the base classifier can't see through,
        // and carries the target asset + amount. Parse it, then drive the same
        // Liquid path as a bare address.
        if (isLiquidUri(trimmed)) {
          let liquidUri: ReturnType<typeof decodeLiquidUri>;
          try {
            liquidUri = decodeLiquidUri(trimmed);
          } catch (err) {
            setAddressType("invalid");
            setResolvedDestination("");
            setDetectionError(translateError(err));
            setIsDecoding(false);
            return;
          }
          if (!liquidUri) {
            setAddressType("invalid");
            setResolvedDestination("");
            setDetectionError("Invalid Liquid URI format.");
            setIsDecoding(false);
            return;
          }

          const liquidAddress = liquidUri.address;
          setResolvedDestination(liquidAddress);
          if (classifyWithdrawDestination(liquidAddress) !== "liquid") {
            setAddressType("invalid");
            setDetectionError("Liquid URI does not contain a valid Liquid address.");
            setIsDecoding(false);
            return;
          }
          setAddressType("liquid");

          // Scheme, address and account must name one chain, and the asset and
          // its amount unit are resolved without guessing: L-BTC from its pinned
          // id, anything else only once the inventory knows its precision.
          const resolved = resolveLiquidUriPayment({
            uri: liquidUri,
            liquidNetwork,
            assets: allAssets,
          });
          if (!resolved.ok) {
            setDetectionError(resolved.error);
            setIsDecoding(false);
            return;
          }
          const effectiveAssetId = resolved.assetId;
          setSelectedAssetId(effectiveAssetId);
          if (resolved.amountDisplay !== undefined) setAmount(resolved.amountDisplay);

          if (!isConnected.LIQUID) {
            setDetectionError(
              "Error: Liquid wallet is not connected. Connect Liquid before sending to a Liquid address.",
            );
          } else {
            await fetchBalance(effectiveAssetId, "spendable", "LIQUID");
            if (isStale()) return;
          }

          setIsDecoding(false);
          return;
        }

        // TEMPORARY: an LNURL-auth (tag=login) is neither a withdraw nor a pay,
        // but accepting it here lets us drive a service's LNURL-auth (e.g. LN
        // Markets) from the withdraw panel for testing. Hand off to the
        // dedicated LNURL-auth view, which holds a user gesture and can request
        // the service host permission before the background signs the callback.
        if (isLnurlAuth(trimmed)) {
          setIsDecoding(false);
          setPendingLnurlIntent({ type: "auth", lnurl: trimmed });
          setCurrentView("lnurl-auth");
          return;
        }

        setResolvedDestination(trimmed);
        const classifiedType = classifyWithdrawDestination(trimmed);

        // ----- Lightning invoice -----
        if (classifiedType === "lightning") {
          setAddressType("lightning");
          setSelectedAssetId(BTC_ASSET_ID);

          try {
            const invoice = firstConnectedProtocol
              ? normalizeWithdrawDecodedLnInvoice(
                  (await backgroundApi.decodeInvoice(
                    trimmed,
                    isConnected.RGB ? "RGB_LN" : firstConnectedProtocol,
                  )) as unknown as Record<string, unknown>,
                  { rawInvoice: trimmed },
                )
              : normalizeWithdrawDecodedLnInvoice({}, { rawInvoice: trimmed });
            if (isStale()) return;
            if (!invoice.paymentHash || !invoice.expiresAt) {
              throw new Error("Invalid BOLT11 invoice");
            }

            setDecodedLnInvoice(invoice);
            setLastDecodedPaymentHash(invoice.paymentHash);
            const nextState = resolveWithdrawLightningInvoiceState({
              invoice,
              assets: allAssets,
            });
            setSelectedAssetId(nextState.selectedAssetId);
            setAmount(nextState.amount);
            await fetchBalance(nextState.balanceRequest.assetId, nextState.balanceRequest.mode);
          } catch (err: unknown) {
            if (isStale()) return;
            setDetectionError(
              t("errors.decodeLightningInvoiceFailed", { message: translateError(err) }),
            );
            setAddressType("invalid");
          }
        }
        // ----- RGB invoice -----
        else if (classifiedType === "rgb") {
          setAddressType("rgb");

          try {
            const decoded = await backgroundApi.decodeRgbInvoice(trimmed, "RGB_LN");
            if (isStale()) return;
            const rgbInvoice = normalizeWithdrawDecodedRgbInvoice(
              decoded as unknown as Record<string, unknown>,
            );

            setDecodedRgbInvoice(rgbInvoice);
            // BTC is the generic Send entry point; an opened RGB asset must not
            // silently switch to a different contract when an invoice is pasted.
            if (
              selectedAssetId !== BTC_ASSET_ID &&
              rgbInvoiceAssetMismatch(rgbInvoice.asset_id, selectedAssetId)
            ) {
              setDetectionError(RGB_INVOICE_ASSET_MISMATCH);
              return;
            }
            const expiry = rgbInvoiceExpiryIssue(rgbInvoice.expiration_timestamp);
            if (expiry) {
              setDetectionError(rgbInvoiceExpiryMessage(expiry, t));
              return;
            }
            const nextState = resolveWithdrawRgbInvoiceState({
              invoice: rgbInvoice,
              assets: allAssets,
              witnessAmountSat,
              selectedAssetId,
            });

            if (nextState.selectedAssetId) {
              setSelectedAssetId(nextState.selectedAssetId);
            }
            setAmount(nextState.amount);
            if (nextState.validationMessage) {
              setDetectionError(nextState.validationMessage);
            }
            if (nextState.nextWitnessAmountSat) {
              setWitnessAmountSat(nextState.nextWitnessAmountSat);
            }
            if (nextState.balanceRequest) {
              await fetchBalance(nextState.balanceRequest.assetId, nextState.balanceRequest.mode);
            }
            const paidAssetId = rgbInvoice.asset_id ?? nextState.selectedAssetId;
            if (rgbInvoice.recipient_id && paidAssetId) {
              // Best-effort: the send itself still refuses a used recipient id.
              let transfers: backgroundApi.NodeTransfer[] | undefined;
              try {
                ({ transfers } = await backgroundApi.listNodeTransfers(
                  { asset_id: paidAssetId },
                  isConnected.RGB_L1 ? "RGB_L1" : "RGB_LN",
                ));
              } catch {
                transfers = undefined;
              }
              if (isStale()) return;
              if (findRgbSendToRecipient(transfers, rgbInvoice.recipient_id)) {
                setDetectionError(t("errors.rgbInvoiceAlreadyPaid"));
              }
            }
          } catch (err: unknown) {
            if (isStale()) return;
            setDetectionError(t("errors.decodeRgbInvoiceFailed", { message: translateError(err) }));
            setAddressType("invalid");
          }
        }
        // ----- Spark address -----
        else if (classifiedType === "spark") {
          setAddressType("spark");
          setWalletChoice("SPARK");

          // Preserve pre-selected Spark token; default to BTC
          const preSelected = allAssets.find(
            (a) => a.asset_id === selectedAssetId && a.protocol === "SPARK",
          );
          const effectiveAssetId = preSelected ? selectedAssetId : BTC_ASSET_ID;
          setSelectedAssetId(effectiveAssetId);

          const sparkNetworkError = sparkNetwork
            ? validateDestinationNetworkCompatibility({
                destination: trimmed,
                addressType: "spark",
                accountNetwork: sparkNetwork,
              })
            : null;
          if (!isConnected.SPARK) {
            setDetectionError(
              "Error: Spark wallet is not connected. Connect Spark before sending to a Spark address.",
            );
          } else if (sparkNetworkError) {
            setDetectionError(sparkNetworkError);
          } else {
            await fetchBalance(effectiveAssetId, "spendable", "SPARK");
          }
        }
        // ----- Arkade address -----
        else if (classifiedType === "arkade") {
          setAddressType("arkade");
          setSelectedAssetId(BTC_ASSET_ID);
          setWalletChoice("ARKADE");

          if (!isConnected.ARKADE) {
            setDetectionError(
              "Error: Arkade wallet is not connected. Connect Arkade before sending to an Ark address.",
            );
          } else {
            await fetchBalance(BTC_ASSET_ID, "spendable", "ARKADE");
          }
        }
        // ----- Bitcoin address -----
        else if (classifiedType === "bitcoin") {
          setAddressType("bitcoin");
          setSelectedAssetId(BTC_ASSET_ID);
          await fetchBalance(BTC_ASSET_ID);
        }
        // ----- Liquid address -----
        else if (classifiedType === "liquid") {
          setAddressType("liquid");
          // Keep BTC ("BTC on Liquid" → send L-BTC) or a pre-selected Liquid asset
          // (USDt); otherwise default to a Liquid asset. One confidential address
          // receives any Liquid asset, so the address alone doesn't pin the asset.
          const isBtcSelected = selectedAssetId === BTC_ASSET_ID;
          // Exclude the L-BTC policy row (layer BTC_LIQUID) — it's represented
          // by the unified BTC entry and never appears in the asset selector.
          const preSelected = allAssets.find(
            (a) =>
              a.asset_id === selectedAssetId && a.protocol === "LIQUID" && a.layer !== "BTC_LIQUID",
          );
          const firstLiquid = allAssets.find(
            (a) => a.protocol === "LIQUID" && a.layer !== "BTC_LIQUID",
          );
          const effectiveAssetId = isBtcSelected
            ? BTC_ASSET_ID
            : preSelected
              ? selectedAssetId
              : (firstLiquid?.asset_id ?? BTC_ASSET_ID);
          setSelectedAssetId(effectiveAssetId);
          if (!isConnected.LIQUID) {
            setDetectionError(
              "Error: Liquid wallet is not connected. Connect Liquid before sending to a Liquid address.",
            );
          } else {
            await fetchBalance(effectiveAssetId, "spendable", "LIQUID");
          }
        }
        // ----- Lightning address -----
        else if (classifiedType === "lightning-address") {
          setAddressType("lightning-address");
          setSelectedAssetId(BTC_ASSET_ID);
          await resolveLnurlDestination(trimmed, "lightning-address", isStale);
        }
        // ----- LNURL-pay -----
        else if (classifiedType === "lnurl-pay") {
          setAddressType("lnurl-pay");
          setSelectedAssetId(BTC_ASSET_ID);
          await resolveLnurlDestination(trimmed, "lnurl-pay", isStale);
        }
        // ----- Cross-chain (EVM / Solana) recipient -----
        // Only reached when the shared classifier didn't recognise the string,
        // so this never shadows a Bitcoin/Spark/Lightning/RGB/Liquid address.
        else if (detectCrossChainAddress(trimmed)) {
          const detected = detectCrossChainAddress(trimmed)!;
          setAddressType("crosschain");
          setResolvedDestination(detected.normalized);
          setCrossChain({ family: detected.family, address: detected.normalized });
        }
        // ----- Invalid -----
        else if (looksLikeSparkAddress(trimmed)) {
          setAddressType("invalid");
          setDetectionError("Invalid Spark address. Check that it was copied completely.");
        } else {
          setAddressType("invalid");
          setDetectionError(
            "Invalid address format. Please enter a valid Bitcoin, Spark, Arkade, Lightning, RGB, or EVM/Solana address.",
          );
        }
      } catch (err: unknown) {
        if (isStale()) return;
        setAddressType("invalid");
        setDetectionError(t("errors.decodeInputFailed", { message: translateError(err) }));
      } finally {
        if (!isStale()) setIsDecoding(false);
      }
    },
    [
      allAssets,
      isConnected,
      firstConnectedProtocol,
      fetchBalance,
      witnessAmountSat,
      selectedAssetId,
      setAmount,
      setSelectedAssetId,
      setWalletChoice,
      setWitnessAmountSat,
      setPendingLnurlIntent,
      setCurrentView,
      setDetectionError,
      resolveLnurlDestination,
      sparkNetwork,
      liquidNetwork,
      t,
      translateError,
    ],
  );

  const detectAndDecodeRef = useRef(detectAndDecode);

  useEffect(() => {
    detectAndDecodeRef.current = detectAndDecode;
  }, [detectAndDecode]);

  // =========================================================================
  // Debounced detection when destination changes
  // =========================================================================

  useEffect(() => {
    if (decodeTimeoutRef.current) {
      clearTimeout(decodeTimeoutRef.current);
    }
    decodeSeqRef.current++;
    // Drop the previous destination's detection right away so it never shows
    // against the new input during the debounce.
    setAddressType("unknown");
    setResolvedDestination("");
    setDecodedLnInvoice(null);
    setDecodedRgbInvoice(null);
    setValidationError(null);
    setDestinationError(null);
    setLnurlPayData(null);
    setIsResolvingLnurl(false);
    setLnurlUnreachable(null);
    lnurlTargetRef.current = null;
    setCrossChain(null);
    // A previous URI's option picker, and the payment hash of a previous
    // invoice, belong to that destination: neither may stay actionable, or
    // be read by execution, while this one is still being decoded.
    setBip21Options(null);
    setLastDecodedPaymentHash(null);
    if (!destination) {
      setIsDecoding(false);
      return;
    }
    // Decoding is in progress from the first keystroke, not from when the
    // debounce fires, so Review stays closed for the whole gap.
    setIsDecoding(true);
    decodeTimeoutRef.current = setTimeout(() => {
      detectAndDecodeRef.current(destination);
    }, 400);
    return () => {
      if (decodeTimeoutRef.current) clearTimeout(decodeTimeoutRef.current);
    };
  }, [destination]);

  // =========================================================================
  // Paste from clipboard
  // =========================================================================

  const handlePaste = useCallback(async () => {
    try {
      if (!navigator.clipboard?.readText) {
        toast({
          title: "Paste unavailable",
          description: "Clipboard access is not available in this browser context",
          variant: "destructive",
        });
        return;
      }

      const text = (await navigator.clipboard.readText()).trim();
      if (text) {
        setDestination(text);
        return;
      }

      toast({
        title: "Clipboard empty",
        description: "There is no text to paste",
      });
    } catch {
      toast({
        title: "Paste failed",
        description: "Could not read clipboard",
        variant: "destructive",
      });
    }
  }, [toast]);

  // =========================================================================
  // Clear all destination-related state
  // =========================================================================

  const clearDestination = useCallback(() => {
    decodeSeqRef.current++;
    setDestination("");
    setResolvedDestination("");
    setAddressType("unknown");
    setDecodedLnInvoice(null);
    setDecodedRgbInvoice(null);
    setValidationError(null);
    setDestinationError(null);
    setLnurlPayData(null);
    setIsResolvingLnurl(false);
    setLnurlUnreachable(null);
    lnurlTargetRef.current = null;
    setLastDecodedPaymentHash(null);
    setBip21Options(null);
    setCrossChain(null);
  }, []);

  // Called when the user picks one option from the BIP21 picker.
  const selectBip21Option = useCallback((option: Bip21Option) => {
    setBip21Options(null);
    detectAndDecodeRef.current(option.value);
  }, []);

  return {
    destination,
    setDestination,
    resolvedDestination,
    setResolvedDestination,
    addressType,
    isDecoding,
    validationError,
    setValidationError,
    destinationError,
    decodedLnInvoice,
    setDecodedLnInvoice,
    decodedRgbInvoice,
    lnurlPayData,
    isResolvingLnurl,
    lnurlUnreachable,
    retryLnurlResolution,
    lastDecodedPaymentHash,
    bip21Options,
    selectBip21Option,
    crossChain,
    handlePaste,
    clearDestination,
  };
}
