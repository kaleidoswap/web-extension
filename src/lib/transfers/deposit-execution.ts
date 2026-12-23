import { log } from "@/lib/log";
import { toEngineProtocol } from "@/lib/wallet/routing";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type { AccountId, BtcReceiveAccount } from "@/lib/wallet/routing";
import type { RouteResolverAccounts } from "@/lib/transfers/route-resolver";
import { resolveBtcReceiveProtocol } from "@/lib/transfers/route-resolver";
import {
  DEFAULT_INVOICE_EXPIRY_SEC,
  RGB_HTLC_MIN_SAT,
  RGB_INVOICE_DEFAULT_EXPIRY_SEC,
  RGB_RECEIVE_MIN_CONFIRMATIONS,
} from "@/lib/config";
import { BTC_ASSET_ID, type NetworkType } from "@/types/wallet";
import {
  buildArkadeReceiveUri,
  buildRgbReceiveUri,
  buildSparkReceiveUri,
} from "@/lib/transfers/bip21";
import type { TransferValidationIssue } from "./shared";

const NEW_SPARK_ASSET_ID = "new:SPARK";
const NEW_ARKADE_ASSET_ID = "new:ARKADE";

/**
 * One name for the on-chain rail, shared by every account that serves it.
 *
 * Three literals ("Bitcoin (L1)" from Spark, "BTC Address" from the RGB node,
 * "Bitcoin Address" from RGB_L1) described the same thing, and only this one is
 * present in the static-translation dictionary — the other two rendered in
 * English whatever language was selected. Each screen shows a single account's
 * addresses, so the account is already established by the chip the user picked
 * and the label does not need to re-state it.
 */
export const BITCOIN_ADDRESS_LABEL = "Bitcoin Address";

export interface BtcReceiveGenerationPlan {
  kind: "address" | "invoice";
  protocol: AccountId;
  assetId?: string;
  invoiceRequest?: { amount: number; expirySeconds: number };
  bip21LightningProtocol?: Extract<AccountId, "RGB" | "SPARK">;
  bip21AmountSats?: number;
  successDescription: string;
}

export type DepositGenerationPlan =
  | {
      kind: "btc";
      request: BtcReceiveGenerationPlan;
    }
  | {
      kind: "rgb-lightning";
      request: {
        asset: string;
        assetAmount: number;
        /** BTC leg carried alongside the RGB asset over the HTLC, in sats.
            RGB LN payments must move a small amount of BTC with the asset;
            defaults to RGB_HTLC_MIN_SAT (3000) when the user doesn't override. */
        amount: number;
        expirySeconds: number;
      };
      successDescription: string;
    }
  | {
      kind: "rgb-onchain";
      request: {
        assetId?: string;
        witness: boolean;
        assignment?: { type: "Fungible"; value: number };
        durationSeconds: number;
        minConfirmations: number;
        quota?: number;
        receiveAmountPolicy?: "Whatever" | "Exact" | "AtLeast";
      };
      successDescription: string;
    };

/**
 * User-editable inputs of an RGB invoice (`createRgbInvoice`). Every field is
 * optional — omitted values fall back to the wallet defaults, which is what the
 * receive screen starts from before the user touches anything.
 */
export interface RgbInvoiceOptions {
  /** Invoice lifetime in seconds — how long the sender has to pay it. */
  durationSeconds?: number;
  /**
   * Confirmations the incoming transfer needs before it counts as settled.
   * Defaults to RGB_RECEIVE_MIN_CONFIRMATIONS; clamped to a positive integer.
   */
  minConfirmations?: number;
  /** Number of transfers this invoice can receive (rgb-lib quota, default 1). */
  quota?: number;
  /** How received amounts are validated ('Whatever' default, 'Exact', 'AtLeast'). */
  receiveAmountPolicy?: "Whatever" | "Exact" | "AtLeast";
}

export interface AccountReceiveAddress {
  label: string;
  value: string;
  network: "onchain" | "lightning" | "spark" | "arkade" | "liquid";
  /** Amount the address / invoice is bound to, in sats. Surfaced as a
      tag in the BtcUnifiedReceive row so the user can see at a glance
      what amount the LN / Spark invoice / BIP21 link encodes. */
  amountSats?: number;
}

export interface AccountReceiveResult {
  qrValue: string;
  qrLabel: string;
  addresses: AccountReceiveAddress[];
  lightningProtocol?: "RGB" | "SPARK";
  /** The raw Lightning invoice string (if any), used for status polling */
  lightningInvoice?: string;
}

function resolveBip21LightningProtocol(args: {
  walletChoice: BtcReceiveAccount;
  accounts: RouteResolverAccounts;
}): Extract<AccountId, "RGB" | "SPARK"> | undefined {
  const { walletChoice, accounts } = args;

  if (walletChoice === "SPARK" && accounts.SPARK) return "SPARK";
  if (accounts.RGB) return "RGB";
  if (accounts.SPARK) return "SPARK";
  return undefined;
}

export function validateDepositGeneration(args: {
  network: NetworkType;
  selectedAssetId: string;
  hasBtcReceiveAccount: boolean;
  enteredAmountRaw: number;
  maxDepositAmount: number;
  selectedAssetTicker?: string | null;
  formatMaxAmount: (rawAmount: number) => string;
  t: (key: string, options?: Record<string, unknown>) => string;
}): TransferValidationIssue | null {
  const {
    network,
    selectedAssetId,
    hasBtcReceiveAccount,
    enteredAmountRaw,
    maxDepositAmount,
    selectedAssetTicker,
    formatMaxAmount,
    t,
  } = args;

  if (selectedAssetId === BTC_ASSET_ID) {
    if (!hasBtcReceiveAccount) {
      return {
        title: "No wallet connected",
        description: "Please connect a wallet first.",
      };
    }
    return null;
  }

  if (network !== "lightning") {
    return null;
  }

  if (maxDepositAmount === 0) {
    return {
      title: "No channels available",
      description: t("errors.noLightningChannelsFor", {
        ticker: selectedAssetTicker ?? selectedAssetId,
      }),
    };
  }

  // Zero-amount is valid for RGB Lightning (creates an amountless invoice)
  // Only reject if a positive amount exceeds the max
  if (enteredAmountRaw > 0 && maxDepositAmount > 0 && enteredAmountRaw > maxDepositAmount) {
    return {
      title: "Amount too high",
      description: t("errors.maxDepositIs", {
        amount: formatMaxAmount(maxDepositAmount),
        ticker: selectedAssetTicker ?? "units",
      }),
    };
  }

  return null;
}

/**
 * Generate all receive addresses for a given account in parallel and return
 * a unified result with a QR value and individual copiable addresses.
 */
export async function executeAccountReceive(
  account: AccountId,
  isConnected: Record<AccountId, boolean>,
  amountSats?: number,
): Promise<AccountReceiveResult> {
  // `isConnected` used to derive the LN protocol for the ARKADE branch. Keep it in the signature for now to
  // avoid touching every caller while the deposit flow is being reshaped.
  void isConnected;
  const amt = amountSats && amountSats > 0 ? amountSats : 0;

  if (account === "SPARK") {
    // Spark: no-amount requests should show the reusable Spark address. Once
    // the user asks for an exact amount, promote the amount-bound Spark invoice
    // as the primary QR target.
    const lnProtocol = "SPARK" as const;
    const sparkInvoicePromise: Promise<unknown> =
      amt > 0
        ? backgroundApi.createSparkInvoice({
            amount: amt,
            expirySeconds: DEFAULT_INVOICE_EXPIRY_SEC,
          })
        : Promise.resolve(null);
    const [sparkAddressResult, sparkInvoiceResult, lnResult, onchainResult] =
      await Promise.allSettled([
        backgroundApi.getReceiveAddress("SPARK", "SPARK"),
        sparkInvoicePromise,
        backgroundApi.createInvoice(
          // `layer: "BTC_LN"` is required — without it the Spark adapter's
          // createInvoice falls through to a native Spark sats invoice, so the
          // "Lightning Invoice" row would show a Spark invoice instead of a
          // BOLT11.
          { amount: amt, expirySeconds: DEFAULT_INVOICE_EXPIRY_SEC, layer: "BTC_LN" },
          lnProtocol,
        ),
        backgroundApi.getReceiveAddress(BTC_ASSET_ID, "SPARK"),
      ]);

    const sparkAddress =
      sparkAddressResult.status === "fulfilled"
        ? (sparkAddressResult.value?.address ?? (sparkAddressResult.value as unknown as string))
        : null;
    const sparkInvoice =
      sparkInvoiceResult.status === "fulfilled" && sparkInvoiceResult.value
        ? typeof sparkInvoiceResult.value === "string"
          ? sparkInvoiceResult.value
          : ((sparkInvoiceResult.value as { invoice?: string }).invoice ?? null)
        : null;
    const lnInvoice =
      lnResult.status === "fulfilled"
        ? (lnResult.value?.invoice ?? (lnResult.value as unknown as string))
        : null;
    const onchainAddr =
      onchainResult.status === "fulfilled"
        ? (onchainResult.value?.address ?? (onchainResult.value as unknown as string))
        : null;

    const addresses: AccountReceiveAddress[] = [];
    if (sparkAddress)
      addresses.push({ label: "Spark Address", value: sparkAddress, network: "spark" });
    if (sparkInvoice)
      addresses.push({
        label: "Spark Invoice",
        value: sparkInvoice,
        network: "spark",
        amountSats: amt,
      });
    if (lnInvoice)
      addresses.push({
        // Names the venue, like the Arkade row below. A BOLT11 issued here
        // settles into the Spark balance, which is what the community report
        // ("received over Lightning, showed on Spark") was about.
        label: "Lightning Invoice → Spark",
        value: lnInvoice,
        network: "lightning",
        amountSats: amt,
      });
    // Spark's onboarding address is still an on-chain Bitcoin address, so it
    // carries the shared label rather than a Spark-specific one.
    if (onchainAddr)
      addresses.push({ label: BITCOIN_ADDRESS_LABEL, value: onchainAddr, network: "onchain" });

    const qrValue = buildSparkReceiveUri({
      lightning: lnInvoice,
      spark: sparkInvoice ?? sparkAddress,
      onchain: onchainAddr,
      amountSats: amt,
    });

    return {
      qrValue,
      qrLabel: onchainAddr
        ? "Bitcoin URI"
        : lnInvoice
          ? "Lightning URI"
          : sparkInvoice
            ? "Spark Invoice"
            : "Spark Address",
      addresses,
      lightningProtocol: lnInvoice ? lnProtocol : undefined,
      lightningInvoice: lnInvoice ?? undefined,
    };
  }

  if (account === "ARKADE") {
    // Arkade: ark address + boarding address + a Lightning invoice from the
    // Intents corridor. The invoice is the solver's hold invoice; paying it
    // arms the swap, and the watch alarm's reconcile pass claims the lockup
    // that follows, so nothing here has to stay resident to finish it.
    //
    // The solver is selectable per network — ours, Ark Labs', or none — and
    // there is no silent fallback around that choice. The corridor cannot
    // issue an amountless invoice, so it is only attempted for a positive
    // amount.
    const lnPromise: Promise<unknown> =
      amt > 0
        ? backgroundApi
            .quoteArkadeIntentsReceive(amt)
            .then((quote) => quote.invoice)
            .catch((error: unknown) => {
              // A receive flow still works without the LN option: the ark and
              // boarding addresses are unaffected. No solver configured, an
              // amount outside its limits, or a missing claim-daemon key all
              // land here and simply mean "no Lightning option this time".
              log.warn("[deposit] No Intents corridor invoice for Arkade:", error);
              return null;
            })
        : Promise.resolve(null);

    const [arkResult, boardingResult, lnResult] = await Promise.allSettled([
      backgroundApi.getReceiveAddress(undefined, "ARKADE"),
      backgroundApi.getReceiveAddress("boarding", "ARKADE"),
      lnPromise,
    ]);

    const arkAddr =
      arkResult.status === "fulfilled"
        ? (arkResult.value?.address ?? (arkResult.value as unknown as string))
        : null;
    const boardingAddr =
      boardingResult.status === "fulfilled"
        ? (boardingResult.value?.address ?? (boardingResult.value as unknown as string))
        : null;
    const lnInvoice =
      lnResult.status === "fulfilled" && lnResult.value
        ? typeof lnResult.value === "string"
          ? lnResult.value
          : ((lnResult.value as { invoice?: string }).invoice ?? null)
        : null;

    const addresses: AccountReceiveAddress[] = [];
    if (arkAddr) addresses.push({ label: "Arkade Address", value: arkAddr, network: "arkade" });
    if (boardingAddr)
      addresses.push({
        label: "Onchain Boarding Address",
        value: boardingAddr,
        network: "onchain",
      });
    if (lnInvoice)
      addresses.push({
        label: "Lightning Invoice → Arkade",
        value: lnInvoice,
        network: "lightning",
        amountSats: amt,
      });

    const qrValue = buildArkadeReceiveUri({
      boarding: boardingAddr,
      ark: arkAddr,
      lightning: lnInvoice,
      amountSats: amt,
    });

    return {
      qrValue,
      qrLabel: "Bitcoin URI",
      addresses,
      // Corridor swaps don't expose a Lightning status endpoint — the
      // watch alarm claims the lockup and the deposit-detection
      // balance poller surfaces it. Leave `lightningProtocol` undefined to
      // skip the unsupported status-poll path.
      lightningProtocol: undefined,
      lightningInvoice: undefined,
    };
  }

  if (account === "LIQUID") {
    // Liquid: a single confidential address receives L-BTC and any Liquid asset
    // (USDt, …) — no per-asset invoice, no Lightning. Tag it with the "liquid"
    // network so the receive rows render the Liquid glyph/colours (kaleido-ui's
    // NETWORK_CONFIG now carries a dedicated `liquid` entry) rather than the
    // Bitcoin on-chain icon.
    const liquidResult = await backgroundApi
      .getReceiveAddress(undefined, "LIQUID")
      .catch(() => null);
    const liquidAddr = liquidResult?.address ?? (liquidResult as unknown as string) ?? null;
    const addresses: AccountReceiveAddress[] = [];
    if (liquidAddr)
      addresses.push({ label: "Liquid Address", value: liquidAddr, network: "liquid" });
    return {
      qrValue: liquidAddr ?? "",
      qrLabel: "Liquid Address",
      addresses,
      lightningProtocol: undefined,
      lightningInvoice: undefined,
    };
  }

  if (account === "RGB_L1") {
    // Node-less RGB on Bitcoin L1. This is the only account whose BTC stays on
    // L1 — nothing onboards, converts or involves a counterparty — so it owns
    // "plain Bitcoin". Previously no branch existed here and the only on-chain
    // address came from the RGB_LN node, which meant users with no node
    // connected were shown no Bitcoin address at all.
    const l1Result = await backgroundApi
      .getReceiveAddress(BTC_ASSET_ID, "RGB_L1")
      .catch(() => null);
    const l1Addr = l1Result?.address ?? (l1Result as unknown as string) ?? null;

    const addresses: AccountReceiveAddress[] = [];
    if (l1Addr) addresses.push({ label: BITCOIN_ADDRESS_LABEL, value: l1Addr, network: "onchain" });

    return {
      qrValue: buildRgbReceiveUri({ onchain: l1Addr, amountSats: amt }),
      qrLabel: "Bitcoin URI",
      addresses,
      lightningProtocol: undefined,
      lightningInvoice: undefined,
    };
  }

  // RGB account: fetch on-chain address + lightning invoice
  const lnProtocol = "RGB_LN" as const;
  // Only ask the node for an invoice when it is the selected Lightning node:
  // otherwise the background refuses it and the receive screen logs an error.
  const rlnSelected = await Promise.resolve()
    .then(() => backgroundApi.lightningNwcGetStatus())
    .then((status) => status.selectedNode === "rln" && !status.selectionIssue)
    .catch(() => true);
  const [onchainResult, lnResult] = await Promise.allSettled([
    backgroundApi.getReceiveAddress(BTC_ASSET_ID, "RGB_LN"),
    rlnSelected
      ? backgroundApi.createInvoice(
          { amount: amt, expirySeconds: DEFAULT_INVOICE_EXPIRY_SEC },
          lnProtocol,
        )
      : Promise.reject(new Error("The RGB Lightning node is not selected")),
  ]);

  const onchainAddr =
    onchainResult.status === "fulfilled"
      ? (onchainResult.value?.address ?? (onchainResult.value as unknown as string))
      : null;
  const lnInvoice =
    lnResult.status === "fulfilled"
      ? (lnResult.value?.invoice ?? (lnResult.value as unknown as string))
      : null;

  const qrValue = buildRgbReceiveUri({
    onchain: onchainAddr,
    lightning: lnInvoice,
    amountSats: amt,
  });

  const addresses: AccountReceiveAddress[] = [];
  if (onchainAddr)
    addresses.push({ label: BITCOIN_ADDRESS_LABEL, value: onchainAddr, network: "onchain" });
  if (lnInvoice)
    addresses.push({
      label: "Lightning Invoice",
      value: lnInvoice,
      network: "lightning",
      amountSats: amt,
    });

  return {
    qrValue,
    qrLabel: "Bitcoin URI",
    addresses,
    lightningProtocol: lnInvoice ? "RGB" : undefined,
    lightningInvoice: lnInvoice ?? undefined,
  };
}

/**
 * Regenerate only the Lightning invoice and rebuild the QR value.
 * Static addresses (on-chain, ark, spark) remain unchanged.
 */
export async function regenerateAccountLightning(
  currentResult: AccountReceiveResult,
  account: AccountId,
  isConnected: Record<AccountId, boolean>,
  amountSats?: number,
): Promise<AccountReceiveResult> {
  // See comment in executeAccountReceive — kept for caller-signature stability.
  void isConnected;
  const amt = amountSats && amountSats > 0 ? amountSats : 0;

  // Liquid has a single reusable confidential address and no Lightning leg —
  // there's nothing to regenerate when the amount changes. Returning the
  // current result unchanged also avoids the else-branch below misclassifying
  // it as an RGB receive and rebuilding a bogus bitcoin: URI.
  if (account === "LIQUID") return currentResult;

  // Determine which path generates the new Lightning invoice. Arkade goes
  // through the Intents corridor and only when amount > 0; RGB and Spark use
  // their own LN endpoints.
  let lnProtocol: "RGB" | "SPARK" | undefined;
  if (account === "SPARK") {
    lnProtocol = "SPARK";
  } else if (account === "ARKADE") {
    lnProtocol = undefined; // handled separately below, over the corridor
  } else {
    lnProtocol = "RGB";
  }

  let newLnInvoice: string | null = null;
  let newLnLabel = "Lightning Invoice";
  if (account === "ARKADE" && amt > 0) {
    try {
      // Same corridor the first invoice came from.
      const quote = await backgroundApi.quoteArkadeIntentsReceive(amt);
      newLnInvoice = quote.invoice ?? null;
      newLnLabel = "Lightning Invoice → Arkade";
    } catch (error) {
      log.warn("[deposit] No corridor invoice for the new Arkade amount:", error);
    }
  } else if (lnProtocol) {
    try {
      const resp = await backgroundApi.createInvoice(
        // `layer: "BTC_LN"` forces a BOLT11 — without it the Spark adapter
        // returns a native Spark sats invoice into the "Lightning Invoice" row.
        // Harmless for RGB_LN (its createInvoice already defaults to BOLT11).
        { amount: amt, expirySeconds: DEFAULT_INVOICE_EXPIRY_SEC, layer: "BTC_LN" },
        toEngineProtocol(lnProtocol),
      );
      newLnInvoice = resp?.invoice ?? (resp as unknown as string) ?? null;
    } catch {
      // Keep previous invoice if regeneration fails
    }
  }

  // Rebuild addresses: replace lightning entry
  const addresses = currentResult.addresses.filter((a) => a.network !== "lightning");
  if (newLnInvoice) {
    addresses.push({
      label: newLnLabel,
      value: newLnInvoice,
      network: "lightning",
      amountSats: amt,
    });
  }

  // Regenerate Spark invoice when amount changes. For amountless Spark
  // receives, keep the reusable Spark address as the primary QR target.
  if (account === "SPARK") {
    addresses.splice(
      0,
      addresses.length,
      ...addresses.filter((a) => !(a.network === "spark" && a.label === "Spark Invoice")),
    );
    if (!addresses.some((a) => a.network === "spark" && a.label === "Spark Address")) {
      try {
        const resp = await backgroundApi.getReceiveAddress("SPARK", "SPARK");
        const sparkAddress = resp?.address ?? (resp as unknown as string);
        if (sparkAddress) {
          addresses.unshift({ label: "Spark Address", value: sparkAddress, network: "spark" });
        }
      } catch {
        // Keep previous Spark data if the address fetch fails
      }
    }

    if (amt > 0) {
      try {
        const resp = await backgroundApi.createSparkInvoice({
          amount: amt,
          expirySeconds: DEFAULT_INVOICE_EXPIRY_SEC,
        });
        const newSparkInvoice = resp?.invoice ?? (resp as unknown as string);
        if (newSparkInvoice) {
          const sparkAddressIdx = addresses.findIndex(
            (a) => a.network === "spark" && a.label === "Spark Address",
          );
          const insertIdx = sparkAddressIdx >= 0 ? sparkAddressIdx + 1 : 0;
          addresses.splice(insertIdx, 0, {
            label: "Spark Invoice",
            value: newSparkInvoice,
            network: "spark",
            amountSats: amt,
          });
        }
      } catch {
        // Keep previous Spark data if invoice generation fails
      }
    }
  }

  // Rebuild QR value via per-account builder
  let qrValue: string;
  let qrLabel = currentResult.qrLabel;
  if (account === "SPARK") {
    const sparkInvoice =
      addresses.find((a) => a.network === "spark" && a.label === "Spark Invoice")?.value ?? null;
    const sparkAddress =
      addresses.find((a) => a.network === "spark" && a.label === "Spark Address")?.value ?? null;
    const onchainAddr = addresses.find((a) => a.network === "onchain")?.value ?? null;
    qrValue = buildSparkReceiveUri({
      lightning: newLnInvoice,
      spark: sparkInvoice ?? sparkAddress,
      onchain: onchainAddr,
      amountSats: amt,
    });
    qrLabel = onchainAddr
      ? "Bitcoin URI"
      : newLnInvoice
        ? "Lightning URI"
        : sparkInvoice
          ? "Spark Invoice"
          : sparkAddress
            ? "Spark Address"
            : currentResult.qrLabel;
  } else if (account === "ARKADE") {
    qrValue = buildArkadeReceiveUri({
      boarding: currentResult.addresses.find((a) => a.network === "onchain")?.value,
      ark: currentResult.addresses.find((a) => a.network === "arkade")?.value,
      lightning: newLnInvoice,
      amountSats: amt,
    });
  } else {
    qrValue = buildRgbReceiveUri({
      onchain: currentResult.addresses.find((a) => a.network === "onchain")?.value,
      lightning: newLnInvoice,
      amountSats: amt,
    });
  }

  // Corridor invoices for Arkade have no status-poll endpoint,
  // so don't expose them as polling targets — deposit detection is via
  // balance change.
  const isArkadeCorridor = account === "ARKADE";

  return {
    qrValue,
    qrLabel,
    addresses,
    lightningProtocol: isArkadeCorridor
      ? undefined
      : newLnInvoice
        ? lnProtocol
        : currentResult.lightningProtocol,
    lightningInvoice: isArkadeCorridor
      ? undefined
      : (newLnInvoice ?? currentResult.lightningInvoice),
  };
}

// ---------------------------------------------------------------------------
// Legacy per-method BTC receive (still used for non-BTC deposits)
// ---------------------------------------------------------------------------

export function buildBtcReceiveGenerationPlan(args: {
  network: NetworkType;
  walletChoice: BtcReceiveAccount;
  arkSubMode: "ark" | "boarding";
  amountSats: number;
  accounts: RouteResolverAccounts;
}): BtcReceiveGenerationPlan {
  const { network, walletChoice, arkSubMode, amountSats, accounts } = args;
  const protocol = resolveBtcReceiveProtocol({ network, walletChoice, accounts });

  if (!protocol) {
    throw new Error("No compatible account is connected for this receive route");
  }

  if (network === "spark") {
    return amountSats > 0
      ? {
          kind: "invoice",
          protocol: "SPARK",
          invoiceRequest: { amount: amountSats, expirySeconds: DEFAULT_INVOICE_EXPIRY_SEC },
          successDescription: "Spark invoice ready",
        }
      : {
          kind: "address",
          protocol: "SPARK",
          assetId: "SPARK",
          successDescription: "Spark address ready",
        };
  }

  if (network === "arkade") {
    return {
      kind: "address",
      protocol: "ARKADE",
      assetId: arkSubMode === "boarding" ? "boarding" : undefined,
      bip21LightningProtocol:
        arkSubMode === "ark"
          ? resolveBip21LightningProtocol({ walletChoice, accounts })
          : undefined,
      bip21AmountSats: arkSubMode === "ark" && amountSats > 0 ? amountSats : undefined,
      successDescription: "Arkade address ready",
    };
  }

  if (network === "lightning") {
    return {
      kind: "invoice",
      protocol,
      invoiceRequest: {
        amount: amountSats,
        expirySeconds: DEFAULT_INVOICE_EXPIRY_SEC,
      },
      successDescription: "Lightning invoice generated",
    };
  }

  return {
    kind: "address",
    protocol,
    assetId: BTC_ASSET_ID,
    successDescription: "BTC address generated",
  };
}

export async function executeBtcReceiveGenerationPlan(
  plan: BtcReceiveGenerationPlan,
): Promise<{ value: string; successDescription: string }> {
  if (plan.kind === "invoice") {
    const response =
      plan.protocol === "SPARK"
        ? await backgroundApi.createSparkInvoice(plan.invoiceRequest!)
        : await backgroundApi.createInvoice(plan.invoiceRequest!, toEngineProtocol(plan.protocol));
    return {
      value: response?.invoice ?? (response as unknown as string),
      successDescription: plan.successDescription,
    };
  }

  // For Arkade ark mode, just return the Arkade address directly
  if (plan.protocol === "ARKADE" && plan.assetId !== "boarding") {
    const arkResponse = await backgroundApi.getReceiveAddress(plan.assetId, plan.protocol);
    const arkAddress = arkResponse?.address ?? (arkResponse as unknown as string);

    return {
      value: arkAddress,
      successDescription: plan.successDescription,
    };
  }

  const response = await backgroundApi.getReceiveAddress(
    plan.assetId,
    toEngineProtocol(plan.protocol),
  );
  return {
    value: response?.address ?? (response as unknown as string),
    successDescription: plan.successDescription,
  };
}

export function buildDepositGenerationPlan(args: {
  network: NetworkType;
  assetId: string;
  walletChoice: BtcReceiveAccount;
  arkSubMode: "ark" | "boarding";
  amountRaw: number;
  usePrivacy: boolean;
  accounts: RouteResolverAccounts;
  /** BTC leg (sats) for an RGB-over-Lightning receive; defaults to the HTLC minimum. */
  lnBtcAmountSats?: number;
  /** User overrides for the RGB invoice (expiry / min confirmations). */
  rgbOptions?: RgbInvoiceOptions;
}): DepositGenerationPlan {
  const {
    network,
    assetId,
    walletChoice,
    arkSubMode,
    amountRaw,
    usePrivacy,
    accounts,
    rgbOptions,
  } = args;
  const durationSeconds = args.rgbOptions?.durationSeconds ?? RGB_INVOICE_DEFAULT_EXPIRY_SEC;
  const requestedConfirmations = args.rgbOptions?.minConfirmations ?? RGB_RECEIVE_MIN_CONFIRMATIONS;
  const minConfirmations = Number.isSafeInteger(requestedConfirmations)
    ? Math.max(1, requestedConfirmations)
    : RGB_RECEIVE_MIN_CONFIRMATIONS;
  // Clamp the RGB-LN BTC leg up to the HTLC minimum — a smaller carrier amount
  // is rejected by the node, so treat anything below the floor as the floor.
  const lnBtcAmountSats = Math.max(args.lnBtcAmountSats ?? 0, RGB_HTLC_MIN_SAT);

  if (assetId === BTC_ASSET_ID) {
    return {
      kind: "btc",
      request: buildBtcReceiveGenerationPlan({
        network,
        walletChoice,
        arkSubMode,
        amountSats: amountRaw,
        accounts,
      }),
    };
  }

  // SPARK / ARKADE token deposits — and the "new asset" sentinels — share the
  // same on-network receive flow as BTC on those networks: a single Spark or
  // Arkade address that any token can be sent to. For Spark tokens, do not
  // pass amountRaw through to createSparkInvoice: that invoice is sats-only,
  // not token-bound.
  if (network === "spark" || assetId === NEW_SPARK_ASSET_ID) {
    return {
      kind: "btc",
      request: buildBtcReceiveGenerationPlan({
        network: "spark",
        walletChoice,
        arkSubMode,
        amountSats: assetId === BTC_ASSET_ID ? amountRaw : 0,
        accounts,
      }),
    };
  }

  if (network === "arkade" || assetId === NEW_ARKADE_ASSET_ID) {
    return {
      kind: "btc",
      request: buildBtcReceiveGenerationPlan({
        network: "arkade",
        walletChoice,
        arkSubMode: "ark",
        amountSats: amountRaw,
        accounts,
      }),
    };
  }

  if (network === "lightning") {
    return {
      kind: "rgb-lightning",
      request: {
        asset: assetId,
        assetAmount: amountRaw,
        amount: lnBtcAmountSats,
        expirySeconds: durationSeconds,
      },
      successDescription: "Lightning invoice generated",
    };
  }

  const quota =
    rgbOptions?.quota != null && Number.isSafeInteger(rgbOptions.quota) && rgbOptions.quota > 1
      ? usePrivacy
        ? Math.min(5, rgbOptions.quota)
        : rgbOptions.quota
      : undefined;
  const receiveAmountPolicy =
    amountRaw > 0 &&
    (rgbOptions?.receiveAmountPolicy === "Exact" || rgbOptions?.receiveAmountPolicy === "AtLeast")
      ? rgbOptions.receiveAmountPolicy
      : undefined;

  return {
    kind: "rgb-onchain",
    request: {
      assetId: assetId === "" ? undefined : assetId,
      witness: !usePrivacy,
      assignment: amountRaw > 0 ? { type: "Fungible", value: amountRaw } : undefined,
      durationSeconds,
      minConfirmations,
      ...(quota ? { quota } : {}),
      ...(receiveAmountPolicy ? { receiveAmountPolicy } : {}),
    },
    successDescription: "RGB address generated",
  };
}

export function resolveDepositWalletChoice(args: {
  preferredWalletChoice: BtcReceiveAccount;
  accounts: RouteResolverAccounts;
}): BtcReceiveAccount {
  const { preferredWalletChoice, accounts } = args;

  // Honour the pick whenever that account is actually connected. Equivalent to
  // the previous RGB/SPARK-only logic, but no longer discards a choice of
  // Arkade (or RGB_L1) by falling through to RGB.
  if (accounts[preferredWalletChoice]) return preferredWalletChoice;
  if (accounts.SPARK) return "SPARK";
  return "RGB";
}

/**
 * Read the invoice expiry off an RGB invoice response. Both backings report it
 * as a unix timestamp in seconds, but under different key spellings (the
 * node-less wasm adapter camel-cases it, the RLN node returns the raw JSON
 * field). Returns undefined when the backend didn't stamp one.
 */
function readExpirationTimestamp(response: unknown): number | undefined {
  if (typeof response !== "object" || response === null) return undefined;
  const record = response as Record<string, unknown>;
  const raw = record.expirationTimestamp ?? record.expiration_timestamp;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export async function executeDepositGenerationPlan(plan: DepositGenerationPlan): Promise<{
  value: string;
  recipientId?: string;
  successDescription: string;
  /** Unix seconds the generated RGB invoice expires at, when the backend reports one. */
  expiresAt?: number;
}> {
  if (plan.kind === "btc") {
    const result = await executeBtcReceiveGenerationPlan(plan.request);
    return {
      value: result.value,
      successDescription: result.successDescription,
    };
  }

  if (plan.kind === "rgb-lightning") {
    // `request.amount` is the BTC leg (sats) carried with the RGB asset — the
    // engine multiplies it to msat. Passing it explicitly overrides the
    // adapter's hard-coded 3000-sat default so the user's chosen BTC amount
    // (>= RGB_HTLC_MIN_SAT) is encoded in the invoice.
    const response = await backgroundApi.createInvoice(plan.request, "RGB_LN");
    return {
      value: response?.invoice ?? (response as unknown as string),
      successDescription: plan.successDescription,
    };
  }

  const hasExtraOptions = plan.request.quota != null || plan.request.receiveAmountPolicy != null;
  const response = await backgroundApi.createRgbInvoice(
    plan.request.assetId,
    plan.request.witness,
    plan.request.assignment,
    plan.request.durationSeconds,
    plan.request.minConfirmations,
    ...(hasExtraOptions
      ? [
          {
            quota: plan.request.quota,
            receiveAmountPolicy: plan.request.receiveAmountPolicy,
          },
        ]
      : []),
  );

  const invoice = response as { invoice?: string } | string;
  const value = typeof invoice === "string" ? invoice : invoice.invoice;
  const recipientId =
    typeof response === "object" && response !== null && "recipient_id" in response
      ? String((response as { recipient_id?: string }).recipient_id ?? "")
      : "";

  if (!value) {
    throw new Error("Invalid response from RGB invoice generation");
  }

  return {
    value,
    recipientId,
    successDescription: plan.successDescription,
    expiresAt: readExpirationTimestamp(response),
  };
}

export async function generateDepositReceive(args: {
  network: NetworkType;
  assetId: string;
  walletChoice: BtcReceiveAccount;
  arkSubMode: "ark" | "boarding";
  amountRaw: number;
  usePrivacy: boolean;
  accounts: RouteResolverAccounts;
  /** BTC leg (sats) for an RGB-over-Lightning receive; defaults to the HTLC minimum. */
  lnBtcAmountSats?: number;
  /** User overrides for the RGB invoice (expiry / min confirmations). */
  rgbOptions?: RgbInvoiceOptions;
}): Promise<{
  value: string;
  recipientId?: string;
  successDescription: string;
  expiresAt?: number;
}> {
  return executeDepositGenerationPlan(buildDepositGenerationPlan(args));
}
