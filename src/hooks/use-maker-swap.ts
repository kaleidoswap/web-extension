import type { WalletAccounts } from "@/lib/wallet/accounts";
import { makerSwapEnvironment, type SwapEnvironment } from "@/lib/swap/environments";
/**
 * The maker-rs v2 venue as the swap screen sees it: whether it is configured,
 * its routes between this wallet's connected accounts, what each account can
 * spend, the swaps already made, and how to run a new one.
 *
 * Running a swap never asks the user for an invoice. A submarine route issues
 * one on the destination account; a reverse route pays the maker's from the
 * source account. Both happen on the review's confirm, so backing out of the
 * review leaves nothing behind on the maker.
 */

import { decodeInvoice as decodeBolt11Invoice } from "@getalby/lightning-tools";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useLightningNwcPortfolio } from "@/hooks/use-lightning-nwc-portfolio";
import { getLightningBalance, getOnchainBalance, useNodeData } from "@/hooks/use-node-data";
import { useNodeQuery } from "@/hooks/use-node-query";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import type {
  MakerV2AssetCapabilities,
  MakerV2Pairs,
  MakerV2SwapSummary,
} from "@/lib/runtime/background-api-protocol";
import { log } from "@/lib/log";

import {
  L_USDT_ASSET_IDS,
  USDT_RGB_CONTRACT_IDS,
  type BtcLightningTerms,
} from "@/components/swap/btc-lightning-model";
import {
  buildMakerRoutes,
  assetInvoiceAtConfirm,
  assetRouteReady,
  isHopPayout,
  readMakerTerms,
  submarineInvoiceForSend,
  sameEndpoint,
  makerAssetOf,
  reversePayer,
  type MakerAccount,
  type MakerEndpoint,
  type MakerEstimate,
  type MakerRoute,
} from "@/components/swap/maker-routes";

/** Rate drift the review tolerates between its estimate and the maker's lock. */
const APPROVED_RECEIVE_SLACK = 0.01;

const makerLog = log.scope("MakerSwap");

/** The swap list is local storage, kept current by the watcher; cheap to poll. */
const LIST_POLL_MS = 5_000;

/** The description a self-issued swap invoice carries in the account's history. */
const SWAP_INVOICE_DESCRIPTION = "KaleidoSwap swap";

export interface UseMakerSwap {
  readonly configured: boolean;
  readonly pairs: MakerV2Pairs | null;
  readonly pairsError: string | null;
  /** The maker's state or pairs are still on their way: routes may appear. */
  readonly loading: boolean;
  readonly routes: MakerRoute[];
  readonly balanceSat: (account: MakerAccount) => number | null;
  /** What an endpoint can spend, in its own smallest unit (sats or USDT units). */
  readonly balanceOf: (endpoint: MakerEndpoint) => number | null;
  /** Confirmed L-BTC in the Liquid account, which pays L-USDT routes' fees. */
  readonly lbtcSat: number | null;
  /** Whether the wallet engine can run each asset route; null until known. */
  readonly assetRoutes: MakerV2AssetCapabilities | null;
  readonly swaps: MakerV2SwapSummary[];
  readonly refreshSwaps: () => Promise<void>;
  /**
   * Create and fund (submarine) or create and pay (reverse). Resolves to the
   * swap id. `onCreated` fires with the id as soon as the swap exists on the
   * maker and is about to be funded, so a funding error still leaves the
   * caller looking at that swap rather than at a fresh confirm.
   */
  readonly execute: (
    route: MakerRoute,
    estimate: MakerEstimate,
    onCreated?: (swapId: string) => void,
  ) => Promise<string>;
}

/**
 * Funding threw after the swap was created. Whether the lockup went out is the
 * swap record's to say (`funded`/`fundingUnresolved`), never a retry's.
 */
export class MakerSwapFundingError extends Error {
  constructor(
    readonly swapId: string,
    cause: unknown,
  ) {
    super((cause as Error)?.message ?? String(cause));
    this.name = "MakerSwapFundingError";
  }
}

export function useMakerSwap(
  refreshKey: number,
  environment: SwapEnvironment,
  accounts: WalletAccounts,
): UseMakerSwap {
  const bitcoin = accounts.RGB_L1.connected;
  const spark = accounts.SPARK.connected;
  const lightningNode = accounts.RGB.connected;
  const arkade = accounts.ARKADE.connected;
  const liquid = accounts.LIQUID.connected;

  const [configured, setConfigured] = useState(false);
  const [stateKnown, setStateKnown] = useState(false);
  const [pairs, setPairs] = useState<MakerV2Pairs | null>(null);
  const [pairsError, setPairsError] = useState<string | null>(null);
  const [bitcoinSat, setBitcoinSat] = useState<number | null>(null);
  const [usdtRgbUnits, setUsdtRgbUnits] = useState<number | null>(null);
  const [lusdtUnits, setLusdtUnits] = useState<number | null>(null);
  const [lbtcSat, setLbtcSat] = useState<number | null>(null);
  const [assetRoutes, setAssetRoutes] = useState<MakerV2AssetCapabilities | null>(null);
  const [swaps, setSwaps] = useState<MakerV2SwapSummary[]>([]);

  useEffect(() => {
    let cancelled = false;
    backgroundApi
      .getMakerV2State()
      .then((state) => {
        if (cancelled) return;
        setConfigured(state.configured && makerSwapEnvironment(state.makerUrl) === environment);
        setAssetRoutes(state.assetRoutes ?? null);
      })
      .catch((err: unknown) => makerLog.warn("maker-rs v2 state unavailable", err))
      .finally(() => {
        if (!cancelled) setStateKnown(true);
      });
    return () => {
      cancelled = true;
    };
  }, [environment, refreshKey]);

  const { rgbNodeInfo, btcBalanceSpark } = useNodeData({
    enabled: configured && (spark || lightningNode),
    refreshInterval: 30_000,
  });
  const arkadeBalance = useNodeQuery(() => backgroundApi.getOnchainBalance("ARKADE"), {
    enabled: configured && arkade,
    refreshInterval: 30_000,
  });
  const intentsCard = useNodeQuery(() => backgroundApi.getArkadeIntentsCard(), {
    enabled: configured && arkade,
    refreshInterval: 30_000,
  });
  const intentsSend = intentsCard.data?.status === "live" && Boolean(intentsCard.data.send);
  const intentsReceive = intentsCard.data?.status === "live" && Boolean(intentsCard.data.receive);
  const external = useLightningNwcPortfolio({ enabled: configured, refreshInterval: 30_000 });
  const externalNode = external.status?.selectedNode;
  const externalReady =
    external.isConnected &&
    Boolean(external.status?.selectedConnected) &&
    (externalNode === "nwc" || externalNode === "lnd");

  const refreshSwaps = useCallback(async () => {
    try {
      setSwaps((await backgroundApi.listMakerV2Swaps()).swaps);
    } catch (err) {
      makerLog.warn("could not list swaps", err);
    }
  }, []);

  useEffect(() => {
    if (!configured) return;
    let cancelled = false;
    setPairsError(null);
    backgroundApi
      .listMakerV2Pairs()
      .then((next) => {
        if (!cancelled) setPairs(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) setPairsError((err as Error)?.message ?? String(err));
      });
    if (bitcoin) {
      backgroundApi
        .getOnchainBalance("RGB_L1")
        .then((balance) => {
          if (!cancelled) setBitcoinSat(getOnchainBalance(balance).confirmedSat);
        })
        .catch((err: unknown) => makerLog.warn("could not read the BTC balance", err));
      backgroundApi
        .listAssets("RGB_L1")
        .then((assets) => {
          if (!cancelled) setUsdtRgbUnits(assetUnits(assets, USDT_RGB_CONTRACT_IDS));
        })
        .catch((err: unknown) => makerLog.warn("could not read the USDT balance", err));
    }
    if (liquid) {
      backgroundApi
        .listAssets("LIQUID")
        .then((assets) => {
          if (!cancelled) setLusdtUnits(assetUnits(assets, L_USDT_ASSET_IDS));
        })
        .catch((err: unknown) => makerLog.warn("could not read the L-USDT balance", err));
      backgroundApi
        .getOnchainBalance("LIQUID")
        .then((balance) => {
          if (!cancelled) setLbtcSat(getOnchainBalance(balance).confirmedSat);
        })
        .catch((err: unknown) => makerLog.warn("could not read the L-BTC balance", err));
    }
    void refreshSwaps();
    const timer = setInterval(() => void refreshSwaps(), LIST_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [bitcoin, configured, liquid, refreshKey, refreshSwaps]);

  const routes = useMemo(
    () =>
      configured
        ? buildMakerRoutes(pairs, {
            bitcoin,
            spark,
            lightningNode,
            externalPay: false,
            externalInvoice: false,
            arkade,
            liquid,
            intentsSend,
            intentsReceive,
          })
        : [],
    [arkade, intentsSend, intentsReceive, bitcoin, configured, lightningNode, liquid, pairs, spark],
  );

  const balanceSat = useCallback(
    (account: MakerAccount): number | null => {
      switch (account) {
        case "RGB_L1":
          return bitcoinSat;
        case "SPARK":
          return btcBalanceSpark.data ? getOnchainBalance(btcBalanceSpark.data).confirmedSat : null;
        case "RGB_LN":
          return rgbNodeInfo.data ? getLightningBalance(rgbNodeInfo.data).localSat : null;
        case "EXTERNAL_LN":
          return externalReady ? external.balanceSats : null;
        case "ARKADE":
          // Preconfirmed VTXOs spend like settled ones on Arkade.
          return arkadeBalance.data ? getOnchainBalance(arkadeBalance.data).totalSat : null;
        case "LIQUID":
          return lbtcSat;
      }
    },
    [
      arkadeBalance.data,
      bitcoinSat,
      btcBalanceSpark.data,
      external.balanceSats,
      externalReady,
      lbtcSat,
      rgbNodeInfo.data,
    ],
  );

  const balanceOf = useCallback(
    (endpoint: MakerEndpoint): number | null => {
      const asset = makerAssetOf(endpoint);
      if (asset === "USDT-RGB") return usdtRgbUnits;
      if (asset === "L-USDT") return lusdtUnits;
      return balanceSat(endpoint.account);
    },
    [balanceSat, lusdtUnits, usdtRgbUnits],
  );

  const execute = useCallback(
    async (
      route: MakerRoute,
      estimate: MakerEstimate,
      onCreated?: (swapId: string) => void,
    ): Promise<string> => {
      if (route.kind === "intents")
        throw new Error("An Intents quote must be reviewed before funding");
      // Re-read publication and engine readiness at confirm. A suspended route
      // must not be created from the popup's stale catalogue.
      const [currentPairs, state] = await Promise.all([
        backgroundApi.listMakerV2Pairs(),
        backgroundApi.getMakerV2State(),
      ]);
      const published = buildMakerRoutes(currentPairs, {
        bitcoin: true,
        liquid: true,
        spark: false,
        lightningNode: true,
        externalPay: true,
        externalInvoice: true,
        arkade: true,
        intentsReceive: true,
      }).some(
        (candidate) =>
          candidate.kind === route.kind &&
          sameEndpoint(candidate.from, route.from) &&
          sameEndpoint(candidate.to, route.to),
      );
      if (!published || !assetRouteReady(route, state.assetRoutes)) {
        throw new Error("Route unavailable");
      }
      if (
        state.swapEnvironments?.[route.from.account === "RGB_LN" ? "RGB" : route.from.account] !==
          environment ||
        state.swapEnvironments?.[route.to.account === "RGB_LN" ? "RGB" : route.to.account] !==
          environment ||
        makerSwapEnvironment(state.makerUrl) !== environment
      )
        throw new Error("Route unavailable");
      if (route.kind === "submarine") {
        const from = makerAssetOf(route.from);
        const liveTerms = readMakerTerms(currentPairs, route);
        // An asset lockup is priced at the maker's live rate when it is
        // created: size the invoice from the terms read now, with headroom,
        // or a small move since the review makes the ask exceed `sendSat`.
        let invoiceSat = estimate.invoiceSat;
        if (from === "USDT-RGB" || from === "L-USDT") {
          invoiceSat = assetInvoiceAtConfirm(
            estimate.sendSat,
            estimate.invoiceSat,
            liveTerms.asset,
          );
          if (invoiceSat < estimate.invoiceSat * (1 - APPROVED_RECEIVE_SLACK)) {
            throw new Error(
              "The maker's rate moved from what you approved. Review the swap again.",
            );
          }
        }
        const invoice = isHopPayout(route)
          ? await openHopPayout(
              route.to,
              invoiceSat,
              liveTerms.payout ?? null,
              Math.max(1, Math.floor(estimate.receive * (1 - APPROVED_RECEIVE_SLACK))),
            )
          : await issueInvoice(route.to.account, invoiceSat);
        // Read the pin before the swap exists on the maker.
        const paymentHash = bolt11PaymentHash(invoice);
        const quote = await backgroundApi.quoteMakerV2Submarine({
          from,
          to: "BTC",
          invoice,
          destinationAccount: route.to.account,
        });
        // The review showed `sendSat` as what leaves the source account (sats,
        // or USDT units). The maker's ask is its own word; never lock more
        // than the user approved.
        if (quote.expectedAmount > estimate.sendSat) {
          const unit = from === "BTC" ? "sat" : `${from} units`;
          throw new Error(
            `The maker now asks for ${quote.expectedAmount} ${unit}, more than the ${estimate.sendSat} you approved. Review the swap again.`,
          );
        }
        onCreated?.(quote.id);
        try {
          // Pinned to the invoice this wallet just issued: the background
          // refuses to fund a swap that pays any other.
          await backgroundApi.fundMakerV2Submarine(quote.id, paymentHash);
        } catch (err) {
          await refreshSwaps().catch(() => undefined);
          throw new MakerSwapFundingError(quote.id, err);
        }
        await refreshSwaps();
        return quote.id;
      }

      if (route.kind === "chain") {
        // The same review guard as an L-USDT reverse: the review's receive,
        // less a little rate drift, is the least the background lets the maker lock.
        const minReceive = Math.max(1, Math.floor(estimate.receive * (1 - APPROVED_RECEIVE_SLACK)));
        const from = makerAssetOf(route.from) === "L-USDT" ? "L-USDT" : "BTC";
        const toAsset = makerAssetOf(route.to);
        const created = await backgroundApi.createMakerV2Chain({
          from,
          to: toAsset === "L-USDT" || toAsset === "L-BTC" ? toAsset : "BTC",
          amount: estimate.sendSat,
          minReceive,
        });
        if (created.lockAmount > estimate.sendSat || created.receiveAmount < minReceive) {
          throw new Error("The maker's terms moved from what you approved. Review the swap again.");
        }
        onCreated?.(created.id);
        await refreshSwaps();
        try {
          // Pinned to the claim preimage this wallet just made for the swap.
          await backgroundApi.fundMakerV2Submarine(created.id, created.claimHash);
        } catch (err) {
          await refreshSwaps().catch(() => undefined);
          throw new MakerSwapFundingError(created.id, err);
        }
        await refreshSwaps();
        return created.id;
      }

      const payer = reversePayer(route);
      if (!payer) throw new Error("This route has no Lightning account to pay from");
      const to = makerAssetOf(route.to);
      // The review's receive, less a little drift, is the least the background
      // lets the maker lock, checked at create before anything is paid.
      const minReceive = Math.max(1, Math.floor(estimate.receive * (1 - APPROVED_RECEIVE_SLACK)));
      const created = await backgroundApi.createMakerV2Reverse(estimate.sendSat, to, minReceive);
      if (created.onchainAmount < minReceive) {
        throw new Error("The maker would lock less than you approved. Review the swap again.");
      }
      onCreated?.(created.id);
      await refreshSwaps();
      try {
        await backgroundApi.payMakerV2Reverse(created.id, payer);
      } catch (err) {
        await refreshSwaps().catch(() => undefined);
        throw new MakerSwapFundingError(created.id, err);
      }
      await refreshSwaps();
      return created.id;
    },
    [environment, refreshSwaps],
  );

  const loading = !stateKnown || (configured && pairs === null && pairsError === null);

  return {
    configured,
    pairs,
    pairsError,
    loading,
    routes,
    balanceSat,
    balanceOf,
    lbtcSat,
    assetRoutes,
    swaps,
    refreshSwaps,
    execute,
  };
}

/** Spendable units of the first asset in `assets` whose id is one of `ids`, or 0. */
function assetUnits(
  assets: Array<{ id?: string; balance?: { available?: number } }> | null | undefined,
  ids: readonly string[],
): number {
  const asset = (assets ?? []).find((candidate) => candidate.id && ids.includes(candidate.id));
  const available = Number(asset?.balance?.available ?? 0);
  return Number.isFinite(available) ? available : 0;
}

/**
 * The payout leg of a hop submarine: a maker hold invoice of at most
 * `invoiceSat`, whose lockup this wallet claims. On the RGB-L1 account, a
 * Lightning → BTC or USDT-RGB reverse; on Arkade, an Intents receive sized so
 * its invoice fits.
 */
async function openHopPayout(
  endpoint: MakerEndpoint,
  invoiceSat: number,
  payout: BtcLightningTerms | null,
  /** The review's receive less a little drift: the least the payout may land. */
  minReceive: number,
): Promise<string> {
  if (!Number.isSafeInteger(invoiceSat) || invoiceSat <= 0) {
    throw new Error("The amount is too small to cover the swap fee");
  }
  const { account } = endpoint;
  if (account === "RGB_L1") {
    const created = await backgroundApi.createMakerV2Reverse(
      invoiceSat,
      makerAssetOf(endpoint),
      minReceive,
    );
    if (created.onchainAmount < minReceive) {
      throw new Error("The maker would lock less than you approved. Review the swap again.");
    }
    return created.invoice;
  }
  if (account !== "ARKADE") throw new Error(`${account} cannot receive this swap`);
  if (!payout) throw new Error("The maker offers no Lightning → Arkade route");
  const quote = await backgroundApi.quoteArkadeIntentsReceive(
    submarineInvoiceForSend(invoiceSat, payout),
  );
  if (quote.payAmountSats > invoiceSat) {
    throw new Error(
      "The Arkade receive now costs more than this swap pays. Review the swap again.",
    );
  }
  if (quote.expectedAmountSats < minReceive) {
    throw new Error("Arkade would receive less than you approved. Review the swap again.");
  }
  return quote.invoice;
}

/** An invoice for `amountSat` on one of this wallet's Lightning accounts. */
export async function issueInvoice(account: MakerAccount, amountSat: number): Promise<string> {
  if (!Number.isSafeInteger(amountSat) || amountSat <= 0) {
    throw new Error("The amount is too small to cover the swap fee");
  }
  if (account === "EXTERNAL_LN") {
    const created = await backgroundApi.lightningNwcCreateInvoice({
      amountSats: amountSat,
      description: SWAP_INVOICE_DESCRIPTION,
      requestId: crypto.randomUUID(),
    });
    return created.bolt11;
  }
  if (account !== "SPARK" && account !== "RGB_LN") {
    throw new Error(`${account} cannot receive this swap`);
  }
  const created = await backgroundApi.createInvoice(
    { amount: amountSat, description: SWAP_INVOICE_DESCRIPTION },
    account,
  );
  if (!created?.invoice) throw new Error("The account returned no invoice");
  return created.invoice;
}

/**
 * The payment hash of a BOLT11 invoice. Throws when it does not decode: the
 * hash pins what gets funded, so a send without it is refused, not unpinned.
 */
function bolt11PaymentHash(invoice: string): string {
  let hash: string | undefined;
  try {
    hash = (decodeBolt11Invoice(invoice) as { paymentHash?: string }).paymentHash?.toLowerCase();
  } catch {
    hash = undefined;
  }
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error("The invoice's payment hash could not be read, so the swap cannot be funded");
  }
  return hash;
}
