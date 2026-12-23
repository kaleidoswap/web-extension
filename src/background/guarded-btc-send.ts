/**
 * The one way out for an on-chain BTC or L-BTC send, whether the popup or a
 * connected site asked for it: one send at a time per account, refused while
 * an earlier one is unresolved, and judged against the pre-send history.
 */
import { DappAuthorityChangedError } from "@/background/dapp-authority";
import {
  assertNoUnresolvedBtcOutcome,
  attachBtcTransferVerdict,
  isBtcSendGuarded,
  isMissingTxidError,
  recoveredSendError,
  recoverSentTxid,
  requireBtcHistorySnapshot,
} from "@/background/btc-send-guard";
import {
  assertLiquidDrainMatchesReview,
  assertNoUnresolvedLiquidOutcome,
  attachLiquidTransferVerdict,
  LIQUID_LBTC_SEND_KEY,
  requireLiquidHistorySnapshot,
} from "@/background/liquid-send-guard";
import { rememberOwnSpend } from "@/background/own-spends";
import { ProviderRequestError } from "@/background/provider-errors";
import { withExclusiveSend } from "@/background/send-exclusivity";
import { log } from "@/lib/log";
import { liquidSentTxid } from "@/lib/transfers/liquid-send-outcome";
import type { IProtocolAdapter } from "@/protocols/types/base";

type SendBtcOnchain = NonNullable<IProtocolAdapter["sendBtcOnchain"]>;
type SendRequest = Parameters<SendBtcOnchain>[0];
type SendResult = Awaited<ReturnType<SendBtcOnchain>>;

interface GuardedBtcSendOptions {
  /** Liquid only: drain the balance, as long as it is still the reviewed amount. */
  readonly sendMax?: boolean;
  readonly onLiquidBroadcast?: () => void;
  /**
   * A site asked: a refusal over an earlier send names nothing about it, and
   * leaves the hold for the wallet's own send screen to explain and clear.
   */
  readonly fromSite?: boolean;
  /**
   * Wraps the wallet call alone, so a site's authority is checked after the
   * guard's own reads. It throws DappAuthorityChangedError only before the call.
   */
  readonly dispatch?: (send: () => Promise<SendResult>) => Promise<SendResult>;
}

export async function sendBtcGuarded(
  adapter: IProtocolAdapter,
  request: SendRequest,
  options: GuardedBtcSendOptions = {},
): Promise<SendResult> {
  const {
    sendMax = false,
    fromSite = false,
    onLiquidBroadcast,
    dispatch = (send) => send(),
  } = options;
  const send = (params: SendRequest) => dispatch(() => adapter.sendBtcOnchain!(params));

  const assertNoHold = async (check: () => Promise<void>) => {
    try {
      await check();
    } catch (error) {
      if (!fromSite) throw error;
      throw new ProviderRequestError(
        "An earlier send from this account has to be checked first. Open KaleidoSwap and send from there.",
        "EARLIER_SEND_UNRESOLVED",
      );
    }
  };

  if (adapter.protocolName === "LIQUID") {
    // An L-BTC send has the same one-shot risk as an asset send; its
    // outcome is judged by the Liquid guard, against the pre-send history.
    return await withExclusiveSend("LIQUID", async () => {
      await assertNoHold(() =>
        assertNoUnresolvedLiquidOutcome(adapter, LIQUID_LBTC_SEND_KEY, { keepHold: fromSite }),
      );
      // Send-max is an explicit drain in the wdk (fee deducted from what the
      // recipient gets), bound to the reviewed amount: it goes out only while
      // that is still the whole balance.
      if (sendMax) await assertLiquidDrainMatchesReview(adapter, request.address, request.amount);
      const snapshot = await requireLiquidHistorySnapshot(adapter);
      try {
        const sent = await send((sendMax ? { ...request, sendMax: true } : request) as SendRequest);
        onLiquidBroadcast?.();
        await rememberOwnSpend(liquidSentTxid(sent));
        return sent;
      } catch (error) {
        if (error instanceof DappAuthorityChangedError) throw error;
        await attachLiquidTransferVerdict(
          adapter,
          error,
          LIQUID_LBTC_SEND_KEY,
          snapshot,
          request.amount,
        );
        throw error;
      }
    });
  }

  if (isBtcSendGuarded(adapter.protocolName)) {
    // An accepted send that came back without a txid is a payment in the
    // mempool, not a failure to retry: recover the txid from the history
    // where it shows, and otherwise hold the account until it does.
    return await withExclusiveSend(adapter.protocolName, async () => {
      await assertNoHold(() => assertNoUnresolvedBtcOutcome(adapter, { keepHold: fromSite }));
      const snapshot = await requireBtcHistorySnapshot(adapter);
      try {
        const sent = await send(request);
        await rememberOwnSpend((sent as { txid?: string } | null)?.txid);
        return sent;
      } catch (error) {
        if (error instanceof DappAuthorityChangedError) throw error;
        if (isMissingTxidError(error)) {
          const txid = await recoverSentTxid(adapter, snapshot, request.amount);
          if (txid) {
            log.warn("[Background] BTC send accepted without a txid; recovered it from history", {
              protocol: adapter.protocolName,
              txid,
            });
            await rememberOwnSpend(txid);
            // Recovered by matching, not reported by the node: the send
            // screen keeps the destination blocked and points at the
            // transaction to verify, never a confirmed payment.
            throw recoveredSendError(txid);
          }
        }
        await attachBtcTransferVerdict(adapter, error, snapshot, request.amount);
        throw error;
      }
    });
  }

  return await send(request);
}
