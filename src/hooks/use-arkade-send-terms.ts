import { useEffect, useState } from "react";

import * as backgroundApi from "@/lib/runtime/background-api-protocol";

interface ArkadeSendTermsState {
  /** The operator's dust; undefined until read (callers fall back to the default). */
  dustSat: number | undefined;
  /** The exit fee for the current offboard; undefined while unknown. */
  offboardFeeSat: number | undefined;
  /** The wallet's own on-chain boarding address, once read. */
  boardingAddress: string | undefined;
}

/**
 * The Arkade operator's terms for the Send screen: its dust, the fee on an
 * exit to `offboard.address`, and this wallet's boarding address.
 */
export function useArkadeSendTerms(args: {
  connected: boolean;
  offboard: { address: string; amountSat: number } | null;
}): ArkadeSendTermsState {
  const { connected, offboard } = args;
  const [dustSat, setDustSat] = useState<number | undefined>();
  const [boardingAddress, setBoardingAddress] = useState<string | undefined>();
  const [offboardFee, setOffboardFee] = useState<{ key: string; feeSat: number } | null>(null);

  useEffect(() => {
    if (!connected) return;
    let live = true;
    void backgroundApi
      .getArkSendTerms()
      .then((terms) => {
        if (live && terms.dustSat > 0) setDustSat(terms.dustSat);
      })
      .catch(() => {});
    void backgroundApi
      .getReceiveAddress("boarding", "ARKADE")
      .then((address) => {
        if (live && address?.address) setBoardingAddress(address.address);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [connected]);

  const offboardAddress = offboard?.address ?? "";
  const offboardAmount = offboard?.amountSat ?? 0;
  const offboardKey = `${offboardAddress}:${offboardAmount}`;
  useEffect(() => {
    if (!connected || !offboardAddress || !(offboardAmount > 0)) return;
    let live = true;
    const timer = setTimeout(() => {
      void backgroundApi
        .getArkSendTerms({ address: offboardAddress, amount: offboardAmount })
        .then((terms) => {
          if (!live) return;
          if (terms.dustSat > 0) setDustSat(terms.dustSat);
          if (terms.offboardFeeSat !== null) {
            setOffboardFee({ key: offboardKey, feeSat: terms.offboardFeeSat });
          }
        })
        .catch(() => {});
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [connected, offboardAddress, offboardAmount, offboardKey]);

  return {
    dustSat,
    offboardFeeSat: offboardFee?.key === offboardKey ? offboardFee.feeSat : undefined,
    boardingAddress,
  };
}
