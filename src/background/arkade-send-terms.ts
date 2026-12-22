import { Estimator, networkFromOperatorInfo, type OperatorInfo } from "@arkade-os/sdk";
import { Address, OutScript } from "@scure/btc-signer";
import { hex } from "@scure/base";

import { arkadeClientManager } from "@/protocols/arkade/client-manager";

export interface ArkadeSendTerms {
  /** The operator's dust, in sats. */
  dustSat: number;
  /**
   * The operator's fee on a collaborative exit's on-chain output, taken out of
   * the exited amount. Null when no exit was asked about or it could not be priced.
   */
  offboardFeeSat: number | null;
}

function outputScriptHex(info: OperatorInfo, address: string): string {
  try {
    return hex.encode(OutScript.encode(Address(networkFromOperatorInfo(info)).decode(address)));
  } catch {
    return "";
  }
}

/** Price an exit's output with the operator's own fee program, as the exit itself will. */
export function estimateArkadeOffboardFeeSat(
  info: OperatorInfo,
  address: string,
  amountSat: number,
): number | null {
  try {
    const fee = new Estimator(info.fees?.intentFee ?? {}).evalOnchainOutput({
      amount: BigInt(amountSat),
      script: outputScriptHex(info, address),
    });
    return Number.isFinite(fee.satoshis) && fee.satoshis >= 0 ? fee.satoshis : null;
  } catch {
    return null;
  }
}

export async function readArkadeSendTerms(args: {
  address?: unknown;
  amount?: unknown;
}): Promise<ArkadeSendTerms> {
  const wallet = arkadeClientManager.getWallet();
  const info = await wallet.arkProvider.getInfo();
  const address = typeof args.address === "string" ? args.address.trim() : "";
  const amount = typeof args.amount === "number" ? args.amount : NaN;
  return {
    dustSat: Number(info.dust),
    offboardFeeSat:
      address && Number.isSafeInteger(amount) && amount > 0
        ? estimateArkadeOffboardFeeSat(info, address, amount)
        : null,
  };
}

/** Whether each commitment transaction has confirmed on-chain; unknown ones are left out. */
export async function readArkadeTxConfirmed(txids: unknown): Promise<Record<string, boolean>> {
  const wanted = (Array.isArray(txids) ? txids : [])
    .filter((txid): txid is string => typeof txid === "string" && /^[0-9a-f]{64}$/i.test(txid))
    .slice(0, 25);
  const wallet = arkadeClientManager.getWallet();
  const confirmed: Record<string, boolean> = {};
  await Promise.all(
    wanted.map(async (txid) => {
      try {
        confirmed[txid] = (await wallet.onchainProvider.getTxStatus(txid)).confirmed;
      } catch {
        // Unknown stays absent: never reported as confirmed.
      }
    }),
  );
  return confirmed;
}
