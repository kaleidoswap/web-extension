import { useEffect } from "react";
import { BTC_ASSET_ID } from "@/components/deposit/amount-helpers";
import type { AccountId, BtcReceiveAccount } from "@/lib/wallet/routing";
import type { AccountReceiveResult } from "@/lib/transfers/deposit-execution";
import type { NetworkType, ArkSubMode, DepositRefs } from "./types";

export function useDepositResetState(args: {
  step: "asset-selection" | "generate-invoice";
  network: NetworkType;
  selectedAssetId: string;
  walletChoice: BtcReceiveAccount;
  btcSelectedAccount: AccountId;
  arkSubMode: ArkSubMode;
  setArkSubMode: (mode: ArkSubMode) => void;
  setAddress: (value: string) => void;
  setRecipientId: (value: string) => void;
  setAmount: (value: string) => void;
  setInvoiceStatus: (value: string | null) => void;
  setAccountReceiveResult: (value: AccountReceiveResult | null) => void;
  refs: DepositRefs;
}) {
  const {
    step,
    network,
    selectedAssetId,
    walletChoice,
    btcSelectedAccount,
    arkSubMode,
    setArkSubMode,
    setAddress,
    setRecipientId,
    setAmount,
    setInvoiceStatus,
    setAccountReceiveResult,
    refs,
  } = args;
  const { addressRef, generatedBtcAmountRef, generatedRgbLnAmountRef } = refs;

  useEffect(() => {
    if (step !== "generate-invoice") return;
    addressRef.current = "";
    setAddress("");
    setRecipientId("");
    setAmount("");
    setInvoiceStatus(null);
    setAccountReceiveResult(null);
    generatedBtcAmountRef.current = "";
    generatedRgbLnAmountRef.current = "";
    if (network !== "arkade") setArkSubMode("ark");
    // `btcSelectedAccount` must be a dependency, not just `network`: picking
    // Liquid reuses the "onchain" network key (kaleido-ui has no Liquid key),
    // so `network` never actually changes when the user switches to/from
    // Liquid — without this, addressRef.current stays populated with the
    // previous account's address and the auto-generate effect (guarded on
    // addressRef.current being empty) never regenerates for the new account.
  }, [
    step,
    network,
    btcSelectedAccount,
    setArkSubMode,
    setAddress,
    setRecipientId,
    setAmount,
    setInvoiceStatus,
    setAccountReceiveResult,
    addressRef,
    generatedBtcAmountRef,
    generatedRgbLnAmountRef,
  ]);

  useEffect(() => {
    if (step !== "generate-invoice" || selectedAssetId !== BTC_ASSET_ID) return;
    addressRef.current = "";
    setAddress("");
    setInvoiceStatus(null);
    setAccountReceiveResult(null);
    generatedBtcAmountRef.current = "";
  }, [
    step,
    selectedAssetId,
    walletChoice,
    setAddress,
    setInvoiceStatus,
    setAccountReceiveResult,
    addressRef,
    generatedBtcAmountRef,
  ]);

  useEffect(() => {
    if (step !== "generate-invoice" || network !== "arkade") return;
    addressRef.current = "";
    setAddress("");
    generatedBtcAmountRef.current = "";
  }, [step, network, arkSubMode, setAddress, addressRef, generatedBtcAmountRef]);
}
