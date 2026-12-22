import { getSessionMnemonic } from "@/background/session";
import {
  createMakerV2ReverseSwap,
  resolveMakerV2Url,
  sdkClaimsFromFeeOutput,
  type MakerV2ReverseQuote,
  type ReverseSwapTarget,
} from "@/background/maker-v2";
import {
  assertLiquidFeeReserve,
  ensureMakerV2WatchAlarm,
  makerV2SettleDeps,
  settleAddressFor,
} from "@/background/maker-v2-settle";
import type { MiddlewareDeps } from "./middleware";
import { assertMakerAccountEnvironment } from "./swap-environments";

/**
 * Create a reverse swap this wallet claims itself: the popup's Lightning
 * receive, and a page's `window.rgb.createReverseSwap()`. The claim always
 * pays this wallet's own account on the payout chain; the caller picks the
 * asset, never the destination.
 */
export async function createWalletReverseSwap(
  deps: MiddlewareDeps,
  request: {
    amountSats: number;
    to?: ReverseSwapTarget;
    minReceive?: number;
    dapp?: { origin: string; makerUrl: string };
  },
): Promise<MakerV2ReverseQuote> {
  const mnemonic = await getSessionMnemonic();
  if (!mnemonic) throw new Error("Unlock the wallet before creating a swap");
  const { amountSats, to = "L-BTC", minReceive } = request;
  if (to !== "BTC" && to !== "L-BTC" && to !== "USDT-RGB" && to !== "L-USDT") {
    throw new Error(`Unsupported payout ${String(to)}`);
  }
  await assertMakerAccountEnvironment(
    await resolveMakerV2Url(),
    to === "BTC" || to === "USDT-RGB" ? "RGB_L1" : "LIQUID",
  );
  const settleDeps = makerV2SettleDeps(deps, getSessionMnemonic);
  // An L-USDT claim pays its fee in L-BTC through a wallet-funded PSET:
  // without both, the lockup could never be claimed. An SDK that claims
  // from the lockup's own L-BTC defers this to MAKER_V2_PAY_REVERSE, once
  // the maker has said whether its lockup carries that L-BTC.
  if (to === "L-USDT" && !sdkClaimsFromFeeOutput()) {
    await settleDeps.getLiquidPsetFunder?.();
    await assertLiquidFeeReserve(settleDeps);
  }
  // A USDT-RGB payout goes to an RGB-L1 witness receive made when the claim
  // is built; refuse up front if the RGB engine cannot build it.
  if (to === "USDT-RGB") await settleDeps.getRgbHtlcWallet?.();
  const claimAddress =
    to === "USDT-RGB"
      ? undefined
      : await settleAddressFor(settleDeps, to === "BTC" ? "bitcoin" : "liquid");
  const quote = await createMakerV2ReverseSwap(mnemonic, {
    amountSats,
    claimAddress,
    to,
    ...(minReceive !== undefined ? { minReceive } : {}),
    dapp: request.dapp,
  });
  // The watcher is what claims the lockup once the invoice is paid.
  await ensureMakerV2WatchAlarm();
  return quote;
}
