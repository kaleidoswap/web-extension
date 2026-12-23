import {
  isFreeRgbReceiveSlot,
  rgbUtxoFreeSlots,
  waitForRgbReceiveSlot,
} from "@/lib/transfers/rgb-receive-preparation";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { ANY_RGB_ASSET_ID, USDT_RGB_RECEIVE_ID } from "./deposit/picker-assets";
import { useState, useEffect, useCallback, useMemo, useLayoutEffect, useRef } from "react";
import { useWalletStore } from "@/store/wallet-store";

import {
  type Asset,
  BTC_ASSET_ID,
  RGB_HTLC_MIN_SAT,
  MSATS_PER_SAT,
} from "./deposit/amount-helpers";
import { ErrorBoundary, type DepositSelectionAsset, type DepositAccountId } from "kaleido-ui";
import { DepositInvoiceGeneration } from "./deposit/DepositInvoiceGeneration";
import { ReceiveAssetPicker } from "./deposit/ReceiveAssetPicker";
import { buildDepositPickerAssets } from "./deposit/picker-assets";
import {
  CreateRgbUtxosModal,
  DEFAULT_NUM_UTXOS,
  DEFAULT_UTXO_SIZE,
} from "@/components/rgb/CreateRgbUtxosModal";
import { countVanillaInputs, estimateCreateUtxosFeeSats } from "@/components/rgb/create-utxos-fee";

/** Above this fee rate (sat/vB) the one-click preparation asks for a review. */
const ONE_CLICK_MAX_FEE_RATE = 20;
/** How long a one-click broadcast blocks another one while its slots confirm. */
const SLOT_PREP_WAIT_MS = 60 * 60 * 1000;
import { resolveReceiveAccounts } from "@/lib/transfers/route-resolver";
import { getAssetFamily, type AccountId, type BtcReceiveAccount } from "@/lib/wallet/routing";
import { readValidBtcDepositRoute } from "@/lib/transfers/btc-deposit-route";
import { useConnection } from "@/hooks/use-connection";
import { useRgbChannels } from "@/hooks/use-rgb-channels";
import {
  useDepositGeneration,
  type NetworkType,
  type ArkSubMode,
} from "@/hooks/use-deposit-generation";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import { useTranslateCaughtError } from "@/lib/errors/translate-caught-error";
import { isKnownUsdtAsset, usdtRgbContractId } from "@/lib/assets/known-assets";
import { usdtMainnetCap } from "@/lib/wallet/rgb-mainnet";
import {
  resolveLightningDepositProvider,
  resolveRgbAccountTitle,
} from "@/lib/transfers/external-lightning";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type DepositStep = "asset-selection" | "generate-invoice";
type NewAssetAccount = "RGB" | "SPARK" | "ARKADE" | "LIQUID" | null;

const NEW_SPARK_ASSET_ID = "new:SPARK";
const NEW_ARKADE_ASSET_ID = "new:ARKADE";
const NEW_LIQUID_ASSET_ID = "new:LIQUID";

// ---------------------------------------------------------------------------
// Inner component (wrapped by error boundary)
// ---------------------------------------------------------------------------

function DepositInner() {
  const assetInventory = useWalletStore((state) => state.assetInventory);
  const loadAssets = useWalletStore((state) => state.loadAssets);
  const setCurrentView = useWalletStore((state) => state.setCurrentView);
  const goBack = useWalletStore((state) => state.goBack);
  const depositPreSelectedAssetId = useWalletStore((state) => state.depositPreSelectedAssetId);
  const setDepositPreSelectedAssetId = useWalletStore(
    (state) => state.setDepositPreSelectedAssetId,
  );
  const lastBtcDepositRoute = useWalletStore((state) => state.lastBtcDepositRoute);
  const setLastBtcDepositRoute = useWalletStore((state) => state.setLastBtcDepositRoute);

  const { isConnected } = useConnection();
  // RGB account = either backing. (Keep raw isConnected.RGB for LN-only features.)
  const rgbConnected = isConnected.RGB || isConnected.RGB_L1;

  // Refresh RGB assets every time the deposit screen opens
  useEffect(() => {
    loadAssets();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Step management ----
  const [step, setStep] = useState<DepositStep>("asset-selection");
  const [selectedAssetId, setSelectedAssetId] = useState<string>(BTC_ASSET_ID);
  const [isNewAsset, setIsNewAsset] = useState(false);
  const [newAssetId, setNewAssetId] = useState("");
  const [newAssetAccount, setNewAssetAccount] = useState<NewAssetAccount>(null);
  const [receiveUsdt, setReceiveUsdt] = useState(false);

  // ---- Asset selection UI ----
  const [searchQuery, setSearchQuery] = useState("");

  // ---- Wallet picker (BTC only, when both wallets are connected) ----
  const [walletChoice, setWalletChoice] = useState<BtcReceiveAccount>("RGB");

  // ---- Network + Arkade sub-mode ----
  const [network, setNetwork] = useState<NetworkType>("onchain");
  // "Deposit BTC via Liquid": Liquid is its own BTC destination account, but it
  // isn't a NetworkType value (kaleido-ui has no Liquid key), so track the
  // selection separately and fold it into btcSelectedAccount below.
  const [btcLiquidSelected, setBtcLiquidSelected] = useState(false);
  const [externalLightningSelected, setExternalLightningSelected] = useState(false);
  const [lightningNwcStatus, setLightningNwcStatus] =
    useState<backgroundApi.LightningNwcStatusView | null>(null);
  const [lightningNwcBalanceSats, setLightningNwcBalanceSats] = useState<string | undefined>(
    undefined,
  );
  const [arkSubMode, setArkSubMode] = useState<ArkSubMode>("ark");

  const refreshLightningNwc = useCallback(async () => {
    try {
      const status = await backgroundApi.lightningNwcGetStatus();
      setLightningNwcStatus(status);
      if (!status.connected || !status.configured) {
        setLightningNwcBalanceSats(undefined);
        setExternalLightningSelected(false);
        return;
      }
      const balanceView = await backgroundApi.lightningNwcGetBalance();
      setLightningNwcBalanceSats(balanceView.balanceSats);
    } catch {
      setLightningNwcBalanceSats(undefined);
    }
  }, []);

  useEffect(() => {
    void refreshLightningNwc();
  }, [refreshLightningNwc]);

  // ---- RGB on-chain privacy toggle ----
  const [usePrivacy, setUsePrivacy] = useState(true);
  // Witness needs no preparation: it is the default until the wallet has a
  // free colorable UTXO, unless the user picked a mode.
  const [privacyChosen, setPrivacyChosen] = useState(false);
  const choosePrivacy = useCallback((value: boolean) => {
    setPrivacyChosen(true);
    setUsePrivacy(value);
  }, []);
  const [preparingSlots, setPreparingSlots] = useState(false);
  const [prepareSlotsError, setPrepareSlotsError] = useState<string | null>(null);
  const translateError = useTranslateCaughtError();

  // ---- Colorable UTXOs modal (RGB on-chain receive only) ----
  const [showCreateUtxosModal, setShowCreateUtxosModal] = useState(false);

  // Available colorable (uncolored) UTXOs for a blinded RGB receive. Fetched
  // when the RGB on-chain receive screen is open; refreshed after the create-UTXO
  // modal closes. `undefined` = unknown/loading.
  const [colorableUtxoCount, setColorableUtxoCount] = useState<number | undefined>(undefined);
  const [freeColorableOutpoint, setFreeColorableOutpoint] = useState<string | undefined>(undefined);
  // Spendable BTC of the RGB wallet: preparing a receiving slot spends it.
  const [rgbBtcSpendable, setRgbBtcSpendable] = useState<number | undefined>(undefined);
  // Bitcoin on its way into the RGB wallet (unconfirmed change, a recent slot
  // preparation): blinded becomes possible once it confirms.
  const [rgbBtcConfirming, setRgbBtcConfirming] = useState(false);
  useEffect(() => {
    if (step !== "generate-invoice" || network !== "onchain" || !rgbConnected) {
      setColorableUtxoCount(undefined);
      setFreeColorableOutpoint(undefined);
      setRgbBtcSpendable(undefined);
      setRgbBtcConfirming(false);
      return;
    }
    let cancelled = false;
    void backgroundApi
      .getRgbDetailedBalance()
      .then((balance) => {
        if (cancelled) return;
        const spendable = Number(balance?.vanilla?.spendable ?? 0);
        setRgbBtcSpendable(spendable);
        setRgbBtcConfirming(Number(balance?.vanilla?.future ?? 0) > spendable);
      })
      .catch(() => {
        if (!cancelled) setRgbBtcSpendable(undefined);
      });
    void backgroundApi
      .listRgbUnspents()
      .then((res) => {
        if (cancelled) return;
        const free = (res.unspents ?? []).filter((u) => isFreeRgbReceiveSlot(u));
        const totalFreeSlots = free.reduce((sum, u) => sum + rgbUtxoFreeSlots(u), 0);
        setColorableUtxoCount(totalFreeSlots);
        const out = free[0]?.utxo?.outpoint;
        if (out) {
          const [tx, vout] = out.split(":");
          setFreeColorableOutpoint(
            tx && tx.length > 10
              ? `${tx.slice(0, 4)}…${tx.slice(-4)}${vout != null ? `:${vout}` : ""}`
              : out,
          );
        } else {
          setFreeColorableOutpoint(undefined);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setColorableUtxoCount(undefined);
          setFreeColorableOutpoint(undefined);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [step, network, rgbConnected, showCreateUtxosModal]);

  const [recentSlotPrep, setRecentSlotPrep] = useState(false);
  useEffect(() => {
    if (colorableUtxoCount !== 0) return;
    let live = true;
    void chrome.storage.local
      .get(STORAGE_KEYS.RGB_L1_SLOT_PREP_AT)
      .then((stored) => {
        const at = Number(stored[STORAGE_KEYS.RGB_L1_SLOT_PREP_AT]) || 0;
        if (live) setRecentSlotPrep(Date.now() - at < SLOT_PREP_WAIT_MS);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [colorableUtxoCount, preparingSlots]);
  // Minimum BTC required to create 1 colorable UTXO (1000 sats) + modest fee.
  const MIN_BLINDED_SLOT_COST_SATS = 1350;
  const btcConfirming = colorableUtxoCount === 0 && (rgbBtcConfirming || recentSlotPrep);
  const blindedNeedsBtc =
    colorableUtxoCount === 0 &&
    rgbBtcSpendable !== undefined &&
    rgbBtcSpendable < MIN_BLINDED_SLOT_COST_SATS &&
    !btcConfirming;
  useEffect(() => {
    if (blindedNeedsBtc || (!privacyChosen && colorableUtxoCount === 0)) setUsePrivacy(false);
  }, [blindedNeedsBtc, colorableUtxoCount, privacyChosen]);

  // One click from witness to blinded: create the default receiving slots,
  // wait for them, then switch to the private mode. Same safeguards as the
  // review modal: one run at a time, no spend while a free slot exists or an
  // earlier broadcast (even from a closed popup) is still confirming, and an
  // unknown or high fee or a short balance goes to the modal for review.
  const prepareInFlight = useRef(false);
  const prepareSlots = useCallback(async () => {
    if (prepareInFlight.current) return;
    prepareInFlight.current = true;
    setPreparingSlots(true);
    setPrepareSlotsError(null);
    // Claimed before any await: another popup or tab running this sees the
    // claim and waits for the same slots instead of spending again.
    const claim = Date.now();
    let claimed = false;
    let broadcast = false;
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_SLOT_PREP_AT);
      const broadcastAt = Number(stored[STORAGE_KEYS.RGB_L1_SLOT_PREP_AT]) || 0;
      const recentBroadcast = claim - broadcastAt < SLOT_PREP_WAIT_MS;
      if (!recentBroadcast) {
        await chrome.storage.local.set({ [STORAGE_KEYS.RGB_L1_SLOT_PREP_AT]: claim });
        claimed = true;
      }
      const release = () => chrome.storage.local.remove(STORAGE_KEYS.RGB_L1_SLOT_PREP_AT);
      const { unspents } = await backgroundApi.listRgbUnspents();
      if (claimed && !unspents.some(isFreeRgbReceiveSlot)) {
        let feeRate: number | null = null;
        try {
          const fee = await backgroundApi.estimateRgbFee(6);
          if (fee?.fee_rate) feeRate = Math.max(1, Math.round(fee.fee_rate));
        } catch {
          // an unknown fee goes to the review below
        }
        const balance = await backgroundApi.getRgbDetailedBalance();
        const cost =
          feeRate === null
            ? Infinity
            : DEFAULT_NUM_UTXOS * DEFAULT_UTXO_SIZE +
              estimateCreateUtxosFeeSats(DEFAULT_NUM_UTXOS, feeRate, countVanillaInputs(unspents));
        if (
          feeRate === null ||
          feeRate > ONE_CLICK_MAX_FEE_RATE ||
          cost > balance.vanilla.spendable
        ) {
          await release();
          setShowCreateUtxosModal(true);
          return;
        }
        // Another context claimed in between: let it spend, wait for its slots.
        const latest = await chrome.storage.local.get(STORAGE_KEYS.RGB_L1_SLOT_PREP_AT);
        if (Number(latest[STORAGE_KEYS.RGB_L1_SLOT_PREP_AT]) === claim) {
          try {
            await backgroundApi.createRgbUtxos({
              num: DEFAULT_NUM_UTXOS,
              size: DEFAULT_UTXO_SIZE,
              feeRate,
              upTo: false,
            });
            broadcast = true;
          } catch (err) {
            await release();
            throw err;
          }
        }
      } else if (claimed) {
        // a free slot already exists: nothing to spend
        await release();
      }
      setColorableUtxoCount(await waitForRgbReceiveSlot(() => backgroundApi.listRgbUnspents()));
      await chrome.storage.local.remove(STORAGE_KEYS.RGB_L1_SLOT_PREP_AT);
      choosePrivacy(true);
    } catch (err) {
      // a failure before the spend must not block the next try
      if (claimed && !broadcast) {
        await chrome.storage.local.remove(STORAGE_KEYS.RGB_L1_SLOT_PREP_AT).catch(() => {});
      }
      setPrepareSlotsError(translateError(err));
    } finally {
      prepareInFlight.current = false;
      setPreparingSlots(false);
    }
  }, [choosePrivacy, translateError]);

  // ---- Channel management ----
  const channelsEnabled = step === "generate-invoice" && isConnected.RGB;
  const { channels, isLoading: channelsLoading } = useRgbChannels({
    enabled: channelsEnabled,
    intervalMs: 3000,
  });

  // ---------------------------------------------------------------------------
  // An RGB receive not bound to an asset the wallet holds: any asset, or the
  // first USDT.
  const startNewRgbReceive = (usdt: boolean) => {
    setReceiveUsdt(usdt);
    setIsNewAsset(true);
    setNewAssetAccount("RGB");
    setNewAssetId("");
    setSelectedAssetId("");
    setStep("generate-invoice");
    setNetwork("onchain");
    setBtcLiquidSelected(false);
    setExternalLightningSelected(false);
  };
  // "RGB asset" on the picker: reuse an open request or make one, no form.
  const [quickRgb, setQuickRgb] = useState(false);
  // Opened with an asset already chosen (e.g. from AssetDetail): the picker was
  // never shown, so back leaves Deposit instead of revealing it.
  const openedWithAsset = useRef(false);

  // Open a BTC receive on the rail the user used last. Returns false when none
  // is remembered, or the account it names is no longer connected.
  const applyRememberedBtcRoute = useCallback((): boolean => {
    const remembered = readValidBtcDepositRoute(lastBtcDepositRoute, isConnected);
    if (!remembered) return false;
    setWalletChoice(remembered.walletChoice);
    setNetwork(remembered.network);
    setArkSubMode(remembered.variant === "boarding" ? "boarding" : "ark");
    setBtcLiquidSelected(remembered.variant === "liquid");
    setExternalLightningSelected(false);
    setStep("generate-invoice");
    return true;
  }, [lastBtcDepositRoute, isConnected]);

  // Pre-select asset from AssetDetail → skip step 1
  // ---------------------------------------------------------------------------
  useLayoutEffect(() => {
    if (!depositPreSelectedAssetId) return;
    setDepositPreSelectedAssetId(null);
    openedWithAsset.current = true;
    // "Receive USDT" before the wallet holds it: a new RGB asset on-chain.
    if (
      depositPreSelectedAssetId === ANY_RGB_ASSET_ID ||
      depositPreSelectedAssetId === USDT_RGB_RECEIVE_ID
    ) {
      startNewRgbReceive(depositPreSelectedAssetId === USDT_RGB_RECEIVE_ID);
      return;
    }
    setSelectedAssetId(depositPreSelectedAssetId);
    setIsNewAsset(false);
    setNewAssetAccount(null);
    // The Receive button opens BTC directly: it must land on the last rail used,
    // as picking BTC from the list does, not always on-chain.
    if (depositPreSelectedAssetId === BTC_ASSET_ID && applyRememberedBtcRoute()) return;
    setStep("generate-invoice");
    setNetwork("onchain");
    setBtcLiquidSelected(false);
    setExternalLightningSelected(false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------------------
  // Asset list
  // ---------------------------------------------------------------------------

  const allAssets: Asset[] = useMemo(() => {
    const btc: Asset = {
      asset_id: BTC_ASSET_ID,
      name: "Bitcoin",
      ticker: "BTC",
      precision: 0,
    };
    const owned = buildDepositPickerAssets(assetInventory, {
      RGB: isConnected.RGB,
      RGB_L1: isConnected.RGB_L1,
      SPARK: isConnected.SPARK,
      ARKADE: isConnected.ARKADE,
      LIQUID: isConnected.LIQUID,
    });
    return [btc, ...owned];
  }, [
    assetInventory,
    isConnected.RGB,
    isConnected.RGB_L1,
    isConnected.SPARK,
    isConnected.ARKADE,
    isConnected.LIQUID,
  ]);

  const filteredAssets = useMemo(
    () =>
      allAssets.filter(
        (asset) =>
          asset.ticker?.toLowerCase().includes(searchQuery.toLowerCase()) ||
          asset.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
          asset.asset_id?.toLowerCase().includes(searchQuery.toLowerCase()),
      ),
    [allAssets, searchQuery],
  );

  // Mainnet RGB USDT is capped per wallet while this is a beta.
  const rgbL1Network = useWalletStore((state) => state.accounts.RGB_L1.network);
  const rgbUsdtCap = useMemo(() => {
    if (rgbL1Network !== "mainnet") return null;
    const usdtId = usdtRgbContractId("mainnet");
    const receivingUsdt =
      receiveUsdt || (usdtId !== null && (selectedAssetId === usdtId || newAssetId === usdtId));
    if (!receivingUsdt) return null;
    const held = assetInventory.find(
      (asset) =>
        asset.asset_id === usdtId && (asset.accountId === "RGB_L1" || asset.accountId === "RGB"),
    );
    return usdtMainnetCap(held?.balance.total ?? 0, held?.precision ?? 6);
  }, [rgbL1Network, receiveUsdt, selectedAssetId, newAssetId, assetInventory]);

  const ownedRgbAssets = useMemo(
    () =>
      allAssets.filter((asset) => asset.accountId === "RGB" && asset.asset_id !== ANY_RGB_ASSET_ID),
    [allAssets],
  );

  // A "new RGB asset" receive can be bound to an asset the wallet holds; once
  // it is, ticker and precision come from that asset.
  const selectedAsset: Asset | null = isNewAsset
    ? newAssetAccount === "RGB"
      ? (ownedRgbAssets.find((asset) => asset.asset_id === newAssetId.trim()) ??
        (receiveUsdt
          ? { asset_id: "", ticker: "USDT", name: "USDT", precision: 6 }
          : {
              asset_id: "",
              ticker: "RGB",
              name: "New RGB asset",
              precision: 8,
            }))
      : newAssetAccount === "SPARK"
        ? { asset_id: NEW_SPARK_ASSET_ID, ticker: "Spark", name: "New Spark Asset", precision: 8 }
        : newAssetAccount === "ARKADE"
          ? {
              asset_id: NEW_ARKADE_ASSET_ID,
              ticker: "Arkade",
              name: "New Arkade Asset",
              precision: 8,
            }
          : newAssetAccount === "LIQUID"
            ? {
                asset_id: NEW_LIQUID_ASSET_ID,
                ticker: "Liquid",
                name: "New Liquid Asset",
                precision: 8,
                accountId: "LIQUID" as const,
              }
            : null
    : (allAssets.find((a) => a.asset_id === selectedAssetId) ?? null);

  // ---------------------------------------------------------------------------
  // Max deposit / lightning availability
  // ---------------------------------------------------------------------------

  const effectiveAssetId = isNewAsset
    ? newAssetAccount === "RGB"
      ? newAssetId.trim() || selectedAssetId
      : newAssetAccount === "SPARK"
        ? NEW_SPARK_ASSET_ID
        : newAssetAccount === "ARKADE"
          ? NEW_ARKADE_ASSET_ID
          : newAssetAccount === "LIQUID"
            ? NEW_LIQUID_ASSET_ID
            : selectedAssetId
    : selectedAssetId;

  const isSparkLightning =
    network === "lightning" &&
    effectiveAssetId === BTC_ASSET_ID &&
    isConnected.SPARK &&
    (!rgbConnected || walletChoice === "SPARK");

  const calculateMaxDepositAmount = useCallback(
    (assetIdToCheck: string): number => {
      if (assetIdToCheck === BTC_ASSET_ID) {
        if (channels.length === 0) return 0;
        const htlcLimits = channels.map(
          (c) => (c.next_outbound_htlc_limit_msat ?? 0) / MSATS_PER_SAT,
        );
        const maxHtlc = Math.max(...htlcLimits);
        if (maxHtlc <= 0) return 0;
        return Math.max(0, maxHtlc - RGB_HTLC_MIN_SAT);
      } else {
        const assetChannels = channels.filter(
          (c) => c.asset_id === assetIdToCheck && (c.is_usable || c.ready),
        );
        if (assetChannels.length === 0) return 0;
        const maxRemote = Math.max(...assetChannels.map((c) => c.asset_remote_amount ?? 0));
        return maxRemote > 0 ? maxRemote : -1;
      }
    },
    [channels],
  );

  const maxDepositAmount = useMemo(() => {
    if (network !== "lightning") return 0;
    if (isSparkLightning) return -1;
    return calculateMaxDepositAmount(effectiveAssetId);
  }, [network, effectiveAssetId, calculateMaxDepositAmount, isSparkLightning]);

  const isLightningAvailable = useMemo(() => {
    if (effectiveAssetId === BTC_ASSET_ID && isConnected.SPARK) return true;
    if (channels.length === 0) return false;
    if (effectiveAssetId === BTC_ASSET_ID) {
      return channels.some((c) => (c.next_outbound_htlc_limit_msat ?? 0) > 0);
    }
    return channels.some((c) => c.asset_id === effectiveAssetId && (c.is_usable || c.ready));
  }, [channels, effectiveAssetId, isConnected.SPARK]);

  // Whether the RGB (RLN) account's *own* channels can serve a Lightning
  // receive — same formula as `isLightningAvailable` minus its "Spark is
  // connected" short-circuit. That short-circuit answers a screen-level
  // question ("is there any BTC Lightning path at all") and is right for
  // `isLightningAvailable`'s other use (the RGB-asset auto-switch-off-
  // Lightning effect, where it's moot since Spark can't carry RGB assets
  // anyway). The receive-route resolver's RGB-specific gate needs RGB's own
  // answer, or a channel-less RLN node — merely because Spark also happens to
  // be connected — showed up as a usable BTC Lightning rail it could never
  // actually pay through.
  const isRgbLightningAvailable = useMemo(() => {
    if (channels.length === 0) return false;
    if (effectiveAssetId === BTC_ASSET_ID) {
      return channels.some((c) => (c.next_outbound_htlc_limit_msat ?? 0) > 0);
    }
    return channels.some((c) => c.asset_id === effectiveAssetId && (c.is_usable || c.ready));
  }, [channels, effectiveAssetId]);

  // ---------------------------------------------------------------------------
  // Derive which account is selected for BTC (used for unified receive).
  //
  // `walletChoice` carries the account the user picked, so it is the source of
  // truth for the "onchain" and "lightning" rails — several accounts serve
  // each (Spark onboards BTC on-chain, Arkade takes Lightning through Intents).
  // `network` wins for the single-account rails it names, so a stale
  // walletChoice cannot override an explicit rail.
  const btcSelectedAccount: AccountId = btcLiquidSelected
    ? "LIQUID"
    : network === "arkade"
      ? "ARKADE"
      : network === "spark"
        ? "SPARK"
        : walletChoice;

  // ---------------------------------------------------------------------------
  // Deposit generation hook (replaces 30+ state vars and 6+ effects)
  // ---------------------------------------------------------------------------

  const gen = useDepositGeneration({
    step: externalLightningSelected ? "asset-selection" : step,
    selectedAssetId,
    effectiveAssetId,
    selectedAsset,
    isNewAsset,
    newAssetAccount,
    network,
    setNetwork,
    walletChoice,
    arkSubMode,
    setArkSubMode,
    usePrivacy,
    maxDepositAmount,
    isLightningAvailable,
    isConnected,
    btcSelectedAccount,
  });

  // ---------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------

  const handleAddNewAsset = (account: Exclude<NewAssetAccount, null> = "RGB") => {
    setIsNewAsset(true);
    setNewAssetAccount(account);
    setNewAssetId("");
    setSearchQuery("");
    if (account === "SPARK") {
      setSelectedAssetId(NEW_SPARK_ASSET_ID);
      setStep("generate-invoice");
      setNetwork("spark");
      return;
    }
    if (account === "ARKADE") {
      setSelectedAssetId(NEW_ARKADE_ASSET_ID);
      setStep("generate-invoice");
      setNetwork("arkade");
      setArkSubMode("ark");
      return;
    }
    if (account === "LIQUID") {
      // Liquid receive is asset-agnostic — one confidential address receives any
      // Liquid asset. Reuse the "onchain" network key (Liquid detection is via
      // newAssetAccount); the generation hook routes to the Liquid address.
      setSelectedAssetId(NEW_LIQUID_ASSET_ID);
      setStep("generate-invoice");
      setNetwork("onchain");
      return;
    }
    // RGB: go straight to the receive screen — the (optional) asset id is entered
    // inline there, alongside the privacy mode + colorable-UTXO availability.
    setSelectedAssetId("");
    setNetwork("onchain");
    setStep("generate-invoice");
  };

  const handleSelectAndGo = useCallback(
    async (asset: Asset) => {
      if (asset.asset_id === ANY_RGB_ASSET_ID) {
        setIsNewAsset(true);
        setNewAssetAccount("RGB");
        setNewAssetId("");
        setSelectedAssetId("");
        setNetwork("onchain");
        setStep("generate-invoice");
        return;
      }
      setSelectedAssetId(asset.asset_id);
      setIsNewAsset(false);
      setNewAssetAccount(null);
      setNewAssetId("");
      setBtcLiquidSelected(false);
      setExternalLightningSelected(false);

      // SPARK / ARKADE tokens always receive on their native network — skip
      // the destination-account modal and route straight to step 2.
      if (asset.accountId === "SPARK") {
        setWalletChoice("SPARK");
        setNetwork("spark");
        setStep("generate-invoice");
        return;
      }
      if (asset.accountId === "ARKADE") {
        setNetwork("arkade");
        setArkSubMode("ark");
        setStep("generate-invoice");
        return;
      }
      if (asset.accountId === "LIQUID") {
        // Liquid (L-BTC / USDt): one confidential address, no destination modal.
        // Reuse the "onchain" network key (kaleido-ui has no Liquid key); the
        // generation hook detects Liquid by the asset's accountId.
        setNetwork("onchain");
        setStep("generate-invoice");
        return;
      }

      const routeAccounts = isConnected;
      // Prefer the asset's known accountId when available; fall back to the
      // ticker heuristic for legacy entries with no accountId set.
      const assetFamily =
        asset.accountId === "RGB" ? "RGB" : getAssetFamily(asset.asset_id, asset.ticker);

      // Remembered BTC rail: once the user has explicitly picked a
      // method/account on the receive screen, that choice — not the
      // Lightning-via-Spark default below — is what a returning deposit
      // opens on, as long as the account it names is still connected.
      if (assetFamily === "BTC" && applyRememberedBtcRoute()) return;

      // Default BTC deposit: a Lightning invoice paid into Spark. It's the
      // fastest receive path and needs no channel liquidity, so it beats the
      // on-chain / native-account defaults below whenever Spark is connected.
      if (assetFamily === "BTC" && routeAccounts.SPARK) {
        setWalletChoice("SPARK");
        setNetwork("lightning");
        setStep("generate-invoice");
        return;
      }

      const available = resolveReceiveAccounts({ assetFamily, accounts: routeAccounts });

      if (available.length > 1) {
        // Route silently on the ARKADE > SPARK > RGB priority; users can
        // change network from the receive screen.
        const preferred: AccountId = available.includes("ARKADE")
          ? "ARKADE"
          : available.includes("SPARK")
            ? "SPARK"
            : "RGB";
        setNetwork(preferred === "SPARK" ? "spark" : preferred === "ARKADE" ? "arkade" : "onchain");
        setStep("generate-invoice");
        return;
      }

      setNetwork("onchain");
      setStep("generate-invoice");
    },
    [isConnected, applyRememberedBtcRoute],
  );

  const handleBack = () => {
    // Opened from the home USDT card: back returns there, not to the asset list.
    if (receiveUsdt || openedWithAsset.current) {
      goBack("dashboard");
      return;
    }
    if (step === "generate-invoice") {
      setStep("asset-selection");
      setExternalLightningSelected(false);
      gen.resetGeneration();
    } else {
      goBack("dashboard");
    }
  };

  // Done CTA on the deposit success screen — invoice paid → return home.
  const handleDone = () => {
    setCurrentView("dashboard");
  };

  // ---------------------------------------------------------------------------
  // STEP 1: Asset Selection
  // ---------------------------------------------------------------------------

  if (step === "asset-selection") {
    const holdsRgbUsdt = assetInventory.some(
      (asset) =>
        (asset.accountId === "RGB" || asset.accountId === "RGB_L1") &&
        isConnected[asset.accountId] &&
        isKnownUsdtAsset(asset.accountId, asset.accountNetwork, asset.asset_id),
    );
    return (
      <ReceiveAssetPicker
        onBack={() => goBack("dashboard")}
        onBridge={() => setCurrentView("bridge")}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        filteredAssets={filteredAssets as unknown as DepositSelectionAsset[]}
        onSelectAsset={(asset) => void handleSelectAndGo(asset as unknown as Asset)}
        onQuickRgb={
          isConnected.RGB_L1
            ? () => {
                setQuickRgb(true);
                startNewRgbReceive(false);
              }
            : undefined
        }
        onReceiveUsdt={
          isConnected.RGB_L1 && !holdsRgbUsdt ? () => startNewRgbReceive(true) : undefined
        }
        handleAddNewAsset={handleAddNewAsset}
        isRgbConnected={rgbConnected}
        isSparkConnected={isConnected.SPARK}
        isArkadeConnected={isConnected.ARKADE}
        isLiquidConnected={isConnected.LIQUID}
      />
    );
  }

  // ---------------------------------------------------------------------------
  // STEP 2: Generate Invoice
  // ---------------------------------------------------------------------------

  const lightningProvider = resolveLightningDepositProvider({
    selectedNode: lightningNwcStatus?.selectedNode ?? null,
    rlnConnected:
      lightningNwcStatus?.selectedNode === "rln" &&
      Boolean(lightningNwcStatus.selectedConnected && isConnected.RGB),
    nwcConnected:
      (lightningNwcStatus?.selectedNode === "nwc" || lightningNwcStatus?.selectedNode === "lnd") &&
      Boolean(lightningNwcStatus.connected && lightningNwcStatus.selectedConnected),
    nwcCanCreateInvoice:
      lightningNwcStatus?.selectedNode === "lnd"
        ? Boolean(lightningNwcStatus.connected && lightningNwcStatus.selectedConnected)
        : (lightningNwcStatus?.capabilities?.includes("createInvoice") ?? false),
  });

  return (
    <>
      <DepositInvoiceGeneration
        handleBack={handleBack}
        handleDone={handleDone}
        selectedAsset={selectedAsset}
        selectedAssetId={selectedAssetId}
        isNewAsset={isNewAsset}
        rgbReceiveUsdt={receiveUsdt}
        rgbUsdtCap={rgbUsdtCap}
        rgbExpectedUsdtId={receiveUsdt ? usdtRgbContractId(rgbL1Network) : null}
        rgbQuickReceive={quickRgb}
        onRgbQuickReceiveHandled={() => setQuickRgb(false)}
        channelsLoading={channelsLoading}
        channels={channels}
        network={network}
        setNetwork={setNetwork}
        isLightningAvailable={isRgbLightningAvailable}
        isRgbConnected={rgbConnected}
        isRlnConnected={isConnected.RGB}
        isRgbL1Connected={isConnected.RGB_L1}
        onBtcRouteChosen={(chosenNetwork, chosenWalletChoice, variant) =>
          setLastBtcDepositRoute({
            network: chosenNetwork,
            walletChoice: chosenWalletChoice,
            ...(variant ? { variant } : {}),
          })
        }
        rgbAccountTitle={resolveRgbAccountTitle({
          externalRoute: lightningProvider.route,
          // isConnected.RGB is the RLN node account specifically; the node-less
          // RGB wallet is RGB_L1, and rgbConnected is the OR of the two.
          rlnConnected: isConnected.RGB,
        })}
        isSparkConnected={isConnected.SPARK}
        isArkadeConnected={isConnected.ARKADE}
        isLiquidConnected={isConnected.LIQUID}
        onSelectBtcLiquid={() => {
          setExternalLightningSelected(false);
          setBtcLiquidSelected(true);
          setNetwork("onchain");
          setLastBtcDepositRoute({ network: "onchain", walletChoice: "RGB", variant: "liquid" });
        }}
        onResetBtcLiquid={() => setBtcLiquidSelected(false)}
        btcLiquidActive={btcLiquidSelected}
        lightningProviderRoute={lightningProvider.route}
        lightningBalanceSats={lightningNwcBalanceSats}
        lightningProviderActive={externalLightningSelected}
        onSelectLightning={() => {
          setBtcLiquidSelected(false);
          setExternalLightningSelected(true);
          setNetwork("lightning");
        }}
        onResetLightning={() => setExternalLightningSelected(false)}
        onLightningSettled={() => void refreshLightningNwc()}
        isSparkLightning={isSparkLightning}
        maxDepositAmount={maxDepositAmount}
        usePrivacy={usePrivacy}
        setUsePrivacy={choosePrivacy}
        onPrepareSlots={prepareSlots}
        blindedNeedsBtc={blindedNeedsBtc}
        btcConfirming={btcConfirming}
        preparingSlots={preparingSlots}
        prepareSlotsError={prepareSlotsError}
        walletChoice={walletChoice}
        setWalletChoice={setWalletChoice}
        arkSubMode={arkSubMode}
        setArkSubMode={setArkSubMode}
        btcSelectedAccount={btcSelectedAccount as DepositAccountId}
        gen={gen}
        needsColorableUtxos={gen.needsColorableUtxos}
        onOpenCreateUtxos={() => setShowCreateUtxosModal(true)}
        newAssetId={newAssetId}
        setNewAssetId={setNewAssetId}
        ownedRgbAssets={ownedRgbAssets}
        colorableUtxoCount={colorableUtxoCount}
        freeColorableOutpoint={freeColorableOutpoint}
      />
      <CreateRgbUtxosModal
        open={showCreateUtxosModal}
        onClose={() => setShowCreateUtxosModal(false)}
        onCreated={async () => {
          const count = await waitForRgbReceiveSlot(() => backgroundApi.listRgbUnspents());
          setColorableUtxoCount(count);
          await gen.generateInvoice();
          setShowCreateUtxosModal(false);
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Exported component — wraps inner component with error boundary
// ---------------------------------------------------------------------------

export function Deposit() {
  const setCurrentView = useWalletStore((s) => s.setCurrentView);

  return (
    <ErrorBoundary onReset={() => setCurrentView("dashboard")}>
      <DepositInner />
    </ErrorBoundary>
  );
}
