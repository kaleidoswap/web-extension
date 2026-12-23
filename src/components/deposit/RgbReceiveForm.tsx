import { ReceiveAmountChoice } from "./ReceiveAmountChoice";
import { useState, useEffect, useRef, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { AssetIcon, Button, cn, Icon, RgbNetworkIcon } from "kaleido-ui";

import { formatDurationLong } from "./duration";
import { RgbExpiryField } from "./RgbExpiryField";
import { BottomSheet, Field, InfoButton } from "./rgb-form-primitives";
import { RGB_INPUT_CLASS } from "./rgb-form-styles";
import { trustedAssetLogo } from "@/lib/assets/known-assets";
import { USDT_MAINNET_CAP, type UsdtMainnetCap } from "@/lib/wallet/rgb-mainnet";

// ---------------------------------------------------------------------------
// Receive mode (blinded / witness)
// ---------------------------------------------------------------------------

/**
 * The blinded-vs-witness explainer. The choice decides who provides the UTXO
 * the asset lands on, which in turn decides what each side has to have ready —
 * that's the part users get wrong, so it's spelled out per mode.
 */
function ReceiveModeSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const rows: ReadonlyArray<[string, string, string]> = [
    ["Privacy", "High (blinded UTXO)", "Standard (address)"],
    ["Your cost", "1 slot (~1,350 sats)", "0 sats (sender pays)"],
    ["Amount", "Any or fixed", "Any or fixed"],
    ["Reuse", "Up to 5× per UTXO", "Unlimited"],
    ["Best for", "Everyday private receives", "First receive with 0 BTC"],
  ];
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Blinded vs witness"
      testId="rgb-receive-mode-sheet"
    >
      <div className="overflow-hidden rounded-xl border border-white/10 text-xs">
        <div className="grid grid-cols-[76px_1fr_1fr] bg-white/[0.06] font-bold">
          <div className="p-2 text-white/45" />
          <div className="p-2 text-center text-primary">Blinded</div>
          <div className="p-2 text-center text-white">Witness</div>
        </div>
        {rows.map(([label, blinded, witness]) => (
          <div
            key={label}
            className="grid grid-cols-[76px_1fr_1fr] items-center border-t border-white/[0.06]"
          >
            <div className="p-2 text-xxs font-semibold text-white/55">{label}</div>
            <div className="p-2 text-center text-xxs text-white/85">{blinded}</div>
            <div className="p-2 text-center text-xxs text-white/85">{witness}</div>
          </div>
        ))}
      </div>
    </BottomSheet>
  );
}

function ReceiveModeSelector({
  usePrivacy,
  setUsePrivacy,
  colorableUtxoCount,
  freeColorableOutpoint,
  blindedNeedsBtc = false,
  btcConfirming = false,
  onPrepareSlots,
  preparingSlots = false,
  prepareSlotsError = null,
}: {
  usePrivacy: boolean;
  setUsePrivacy: (value: boolean) => void;
  colorableUtxoCount?: number;
  /** Short outpoint of a free colorable UTXO, when one is known. */
  freeColorableOutpoint?: string;
  /** No receiving slot and no BTC to prepare one: blinded cannot work yet. */
  blindedNeedsBtc?: boolean;
  /** No free slot yet, but the wallet's bitcoin (or new slots) is still confirming. */
  btcConfirming?: boolean;
  onPrepareSlots?: () => void | Promise<void>;
  preparingSlots?: boolean;
  prepareSlotsError?: string | null;
}) {
  const { t } = useTranslation();
  const [explainerOpen, setExplainerOpen] = useState(false);
  const blindedUnavailable = usePrivacy && colorableUtxoCount === 0;

  return (
    <>
      <Field
        label={t("rgbUx.receiveMode")}
        action={
          <InfoButton
            onClick={() => setExplainerOpen(true)}
            label="What is the difference between blinded and witness?"
          />
        }
      >
        <div className="grid grid-cols-2 gap-2">
          {[
            {
              key: true,
              label: "Blinded",
              caption: btcConfirming
                ? "Confirming"
                : blindedNeedsBtc
                  ? "Needs bitcoin"
                  : colorableUtxoCount && colorableUtxoCount > 0
                    ? `${colorableUtxoCount} ${colorableUtxoCount === 1 ? "slot" : "slots"} ready`
                    : "More privacy",
              icon: "shield" as const,
            },
            {
              key: false,
              label: t("rgbUx.witnessMode"),
              caption: "0 sats · instant",
              icon: "bolt" as const,
            },
          ].map((mode) => (
            <button
              key={String(mode.key)}
              type="button"
              data-testid={`rgb-receive-mode-${mode.key ? "blinded" : "witness"}`}
              data-active={usePrivacy === mode.key}
              aria-pressed={usePrivacy === mode.key}
              disabled={mode.key && (blindedNeedsBtc || btcConfirming)}
              onClick={() => setUsePrivacy(mode.key)}
              className={cn(
                "min-h-24 rounded-xl border p-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50",
                usePrivacy === mode.key
                  ? "border-primary/60 bg-primary/10 text-primary"
                  : "border-white/10 bg-white/3 text-white/80 hover:bg-white/5",
              )}
            >
              <span className="mb-2 flex items-center justify-between">
                <Icon name={mode.icon} className="text-icon-md" />
                {usePrivacy === mode.key && <Icon name="check" className="text-icon-sm" />}
              </span>
              <span className="block text-sm font-semibold">{mode.label}</span>
              <span className="mt-1 block text-xs text-white/70">{mode.caption}</span>
            </button>
          ))}
        </div>

        {btcConfirming ? (
          <p data-testid="rgb-receive-blinded-confirming" className="text-xs text-white/60">
            Bitcoin in this wallet is still confirming. Blinded is available once it confirms;
            witness works now.
          </p>
        ) : (
          blindedNeedsBtc && (
            <p data-testid="rgb-receive-blinded-needs-btc" className="text-xs text-white/60">
              Blinded needs a little BTC in this wallet. Witness works now.
            </p>
          )
        )}

        {!usePrivacy &&
          !blindedNeedsBtc &&
          !btcConfirming &&
          colorableUtxoCount === 0 &&
          onPrepareSlots && (
            <button
              type="button"
              data-testid="rgb-receive-prepare-one-click"
              onClick={() => void onPrepareSlots()}
              disabled={preparingSlots}
              className="flex items-center gap-1.5 text-xs font-semibold text-primary disabled:opacity-60"
            >
              <Icon
                name={preparingSlots ? "autorenew" : "shield"}
                className={cn("text-icon-sm", preparingSlots && "ks-refresh-spin animate-spin")}
              />
              {preparingSlots ? t("receivePrivacy.preparing") : t("receivePrivacy.prepare")}
            </button>
          )}
        {prepareSlotsError && (
          <p role="alert" className="text-xs text-warning">
            {t("receivePrivacy.failed", { error: prepareSlotsError })}
          </p>
        )}

        {usePrivacy && freeColorableOutpoint && !blindedUnavailable && (
          <p className="px-0.5 text-tiny leading-snug text-white/45">
            {t("rgbUx.willUseColorable", { outpoint: freeColorableOutpoint })}
          </p>
        )}
      </Field>

      <ReceiveModeSheet open={explainerOpen} onClose={() => setExplainerOpen(false)} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Asset picker
// ---------------------------------------------------------------------------

export interface RgbAssetOption {
  asset_id: string;
  ticker?: string;
  name?: string;
  icon?: string;
}

/** New/unbound receive, or a searchable existing contract. Never issues an asset. */
function RgbAssetPicker({
  options,
  assetId,
  rgbNetwork,
  onChange,
}: {
  options: RgbAssetOption[];
  assetId: string;
  rgbNetwork: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = options.find((option) => option.asset_id === assetId);
  const needle = query.trim().toLocaleLowerCase();
  const matches = options.filter((option) =>
    [option.ticker, option.name, option.asset_id].some((value) =>
      value?.toLocaleLowerCase().includes(needle),
    ),
  );
  useEffect(() => {
    if (open) search.current?.focus();
  }, [open]);
  const choose = (id: string) => {
    onChange(id);
    setOpen(false);
    setQuery("");
    setLimit(50);
    trigger.current?.focus();
  };
  const assetIcon = (option?: RgbAssetOption) =>
    option ? (
      <AssetIcon
        ticker={option.ticker || "RGB"}
        logoUri={trustedAssetLogo("RGB_L1", rgbNetwork, option.asset_id)}
        networkLogoSrc="/icons/rgb/rgb-protocol.webp"
        size={32}
      />
    ) : (
      <RgbNetworkIcon className="size-8 shrink-0" alt="" />
    );
  return (
    <Field
      label="RGB asset"
      help={assetId ? "The invoice only accepts this asset." : t("rgbUx.anyAssetAmountHint")}
    >
      <div data-testid="rgb-receive-asset-picker" className="space-y-2">
        <button
          ref={trigger}
          type="button"
          aria-expanded={open}
          aria-controls="rgb-receive-asset-options"
          data-testid="rgb-receive-asset-toggle"
          onClick={() => setOpen(!open)}
          className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-primary/30 bg-primary/10 p-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          {assetIcon(selected)}
          <span className="min-w-0 flex-1 break-words text-sm font-semibold">
            {assetId ? selected?.ticker || selected?.name || assetId : "New RGB asset"}
          </span>
          <Icon name="expand_more" className={cn("text-icon-sm shrink-0", open && "rotate-180")} />
        </button>
        {open && (
          <div
            id="rgb-receive-asset-options"
            className="space-y-2"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setOpen(false);
                trigger.current?.focus();
              }
            }}
          >
            <input
              ref={search}
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setLimit(50);
              }}
              aria-label="Search assets..."
              placeholder="Search assets..."
              className={RGB_INPUT_CLASS}
              data-testid="rgb-receive-asset-search"
            />
            <button
              type="button"
              data-testid="rgb-receive-asset-new"
              aria-pressed={!assetId}
              onClick={() => choose("")}
              className="flex min-h-12 w-full items-center gap-3 rounded-lg bg-white/5 px-3 py-2 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            >
              <Icon name="add_circle" className="text-icon-lg text-primary" />
              <span>New RGB asset</span>
              {!assetId && <Icon name="check" className="ml-auto text-icon-sm text-primary" />}
            </button>
            <div
              className="max-h-56 overflow-y-auto overscroll-contain space-y-1"
              data-testid="rgb-receive-owned-assets"
            >
              {matches.slice(0, limit).map((option) => (
                <button
                  key={option.asset_id}
                  type="button"
                  data-testid={`rgb-receive-asset-${option.asset_id}`}
                  aria-pressed={assetId === option.asset_id}
                  onClick={() => choose(option.asset_id)}
                  title={option.asset_id}
                  className="flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                >
                  {assetIcon(option)}
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">
                      {option.ticker || option.name || "RGB asset"}
                    </span>
                    {option.name && option.name !== option.ticker && (
                      <span className="block break-words text-xs text-white/65">{option.name}</span>
                    )}
                    <span className="block font-mono text-xs text-white/50">
                      {option.asset_id.slice(0, 12)}…{option.asset_id.slice(-8)}
                    </span>
                  </span>
                  {assetId === option.asset_id && (
                    <Icon name="check" className="text-icon-sm text-primary" />
                  )}
                </button>
              ))}
              {matches.length > limit && (
                <button
                  type="button"
                  onClick={() => setLimit(limit + 50)}
                  className="min-h-11 w-full text-sm text-primary"
                >
                  Show more assets
                </button>
              )}
              {matches.length === 0 && (
                <p role="status" className="p-3 text-sm text-white/65">
                  No matching assets.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </Field>
  );
}

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------

export interface RgbReceiveFormProps {
  rgbNetwork: string;
  /** Ticker of the asset being received, when a concrete one was picked. */
  assetTicker?: string;
  /** Decimals of the selected asset — shown next to the amount field. */
  assetPrecision?: number;
  /** Asset id the invoice will be bound to ("" ⇒ accepts any RGB asset). */
  assetId: string;
  /** Provided for the "receive any / new asset" flow: makes the asset pickable. */
  onAssetIdChange?: (value: string) => void;
  /** RGB assets the wallet holds — the only ones the invoice can be bound to. */
  assetOptions?: RgbAssetOption[];
  amount: string;
  onAmountChange: (event: ChangeEvent<HTMLInputElement>) => void;
  /** Unit label for the amount field (ticker, or "units"). */
  unitLabel: string;
  expirySeconds: number;
  onExpiryChange: (seconds: number) => void;
  /** Confirmations required before settlement; defaults to 3, minimum 1. */
  minConfirmations: number;
  onMinConfirmationsChange: (value: number) => void;
  /** Number of transfers this invoice can receive (rgb-lib quota, default 1). */
  quota?: number;
  onQuotaChange?: (value: number) => void;
  /** How received amounts are validated ('Whatever' default, 'Exact', 'AtLeast'). */
  amountPolicy?: "Whatever" | "Exact" | "AtLeast";
  onAmountPolicyChange?: (value: "Whatever" | "Exact" | "AtLeast") => void;
  /** True for non-fungible UDA collectibles (hides multi-use quota). */
  isCollectible?: boolean;
  /** True ⇒ blinded receive; false ⇒ witness receive. */
  usePrivacy: boolean;
  setUsePrivacy: (value: boolean) => void;
  /** Spare (uncolored) UTXOs available for a blinded receive; undefined ⇒ loading. */
  colorableUtxoCount?: number;
  /** Short outpoint of a free colorable UTXO for the blinded hint. */
  freeColorableOutpoint?: string;
  /** Set after a blinded receive failed for want of a colorable UTXO. */
  needsColorableUtxos: boolean;
  onOpenCreateUtxos?: () => void;
  /** No receiving slot and no BTC to prepare one: blinded cannot work yet. */
  blindedNeedsBtc?: boolean;
  btcConfirming?: boolean;
  /** Create the default receiving slots in one click, then switch to blinded. */
  onPrepareSlots?: () => void | Promise<void>;
  preparingSlots?: boolean;
  prepareSlotsError?: string | null;
  /** A line under a fixed asset, e.g. what a first USDT receive accepts. */
  assetNote?: string;
  /** The contract this receive is meant for (USDT), shown so the user can check what arrives. */
  expectedAssetId?: string | null;
  /** Mainnet USDT allowance: the amount becomes required and bounded. */
  amountCap?: UsdtMainnetCap | null;
  loading: boolean;
  onGenerate: () => void | Promise<void>;
}

/**
 * RGB on-chain receive form — the editable surface of `createRgbInvoice`.
 *
 * Every argument the call takes is exposed here (asset, amount/assignment,
 * expiry, blinded-vs-witness), each with a one-line explanation of what it
 * changes for the person paying. Replaces kaleido-ui's generic
 * `DepositPreGeneration` on this path, which showed a static summary card and
 * left the invoice parameters at their hard-coded defaults.
 */
export function RgbReceiveForm({
  rgbNetwork,
  assetTicker,
  assetPrecision,
  assetId,
  onAssetIdChange,
  assetOptions = [],
  amount,
  onAmountChange,
  unitLabel,
  expirySeconds,
  onExpiryChange,
  minConfirmations,
  onMinConfirmationsChange,
  quota = 1,
  onQuotaChange,
  amountPolicy = "Whatever",
  onAmountPolicyChange,
  isCollectible = false,
  usePrivacy,
  setUsePrivacy,
  colorableUtxoCount,
  freeColorableOutpoint,
  needsColorableUtxos,
  onOpenCreateUtxos,
  blindedNeedsBtc = false,
  btcConfirming = false,
  onPrepareSlots,
  preparingSlots = false,
  prepareSlotsError = null,
  assetNote,
  expectedAssetId = null,
  amountCap = null,
  loading,
  onGenerate,
}: RgbReceiveFormProps) {
  // The blinded path consumes a spare UTXO — offer creating one instead of a
  // Generate button that would fail. `needsColorableUtxos` covers the case
  // where generation already failed for that reason.
  const mustCreateUtxos =
    !blindedNeedsBtc &&
    Boolean(onOpenCreateUtxos) &&
    (needsColorableUtxos || (usePrivacy && colorableUtxoCount === 0));

  const { t } = useTranslation();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [fixedAmount, setFixedAmount] = useState(amount.trim() !== "");
  // An amount that is set is never hidden: it would end up in the invoice unseen.
  useEffect(() => {
    if (amount.trim() !== "") setFixedAmount(true);
  }, [amount]);
  const confirmationsValid = Number.isSafeInteger(minConfirmations) && minConfirmations >= 1;
  const [amountValid, setAmountValid] = useState(true);
  const hasAsset = assetId.trim() !== "";
  // The mainnet USDT cap is advice: the wallet can't stop a sender paying more,
  // so it warns instead of blocking.
  const capReached = amountCap !== null && amountCap.remaining <= 0;
  const remainingLabel = amountCap
    ? amountCap.remaining.toLocaleString("en-US", { maximumFractionDigits: 6 })
    : "";
  const requestedAmount = Number(amount);
  const overCap =
    amountCap !== null &&
    !capReached &&
    Number.isFinite(requestedAmount) &&
    requestedAmount > amountCap.remaining;
  const blindedMaxQuota = 5;
  const quotaOverBlindedLimit = usePrivacy && quota > blindedMaxQuota;
  const blocked = (hasAsset && fixedAmount && !amountValid) || quotaOverBlindedLimit;

  return (
    <div className="space-y-4">
      {onAssetIdChange ? (
        <RgbAssetPicker
          options={assetOptions}
          assetId={assetId}
          rgbNetwork={rgbNetwork}
          onChange={onAssetIdChange}
        />
      ) : (
        <div className="flex items-center gap-3 rounded-xl bg-white/5 p-3">
          <AssetIcon
            ticker={assetTicker || "RGB"}
            logoUri={trustedAssetLogo("RGB_L1", rgbNetwork, hasAsset ? assetId : expectedAssetId)}
            size={32}
            networkLogoSrc={
              hasAsset || expectedAssetId ? "/icons/rgb/rgb-protocol.webp" : undefined
            }
          />
          <div className="min-w-0">
            <p className="break-words text-base font-semibold">
              {assetTicker || (hasAsset ? "RGB asset" : "New RGB asset")}
            </p>
            {!assetTicker && <p className="text-sm text-white/70">RGB asset</p>}
            {assetNote && (
              <p data-testid="rgb-receive-asset-note" className="mt-1 text-xs text-warning">
                {assetNote}
              </p>
            )}
            {!hasAsset && expectedAssetId && (
              <div
                data-testid="rgb-receive-expected-asset"
                className="mt-1.5 flex items-start gap-1"
              >
                <p className="min-w-0 text-xxs text-white/60">
                  <span className="font-semibold">{t("usdtHome.expectedContract")}</span>{" "}
                  <span className="break-all font-mono">{expectedAssetId}</span>
                </p>
                <button
                  type="button"
                  aria-label={t("usdtHome.copyContractId")}
                  onClick={() =>
                    void navigator.clipboard?.writeText(expectedAssetId).catch(() => {})
                  }
                  className="shrink-0 text-white/60 transition-colors hover:text-white"
                >
                  <Icon name="content_copy" className="text-icon-sm" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {amountCap && (
        <p
          role="note"
          data-testid="rgb-receive-usdt-cap"
          className={cn(
            "rounded-xl p-3 text-xs leading-relaxed",
            capReached || overCap ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning",
          )}
        >
          {capReached
            ? `This wallet already holds ${USDT_MAINNET_CAP} USDT or more, the most we recommend on mainnet during the beta. You can still receive, at your own risk.`
            : overCap
              ? `This is more than the ${remainingLabel} USDT left under the recommended ${USDT_MAINNET_CAP} USDT per wallet. You can still receive it, at your own risk.`
              : `We recommend at most ${USDT_MAINNET_CAP} USDT per wallet on mainnet during the beta. Ask the sender for at most ${remainingLabel} USDT.`}
        </p>
      )}

      {/* Both blinded and witness RGB invoices support Any or Fixed amounts. */}
      {hasAsset && (
        <div
          role="radiogroup"
          aria-label="Invoice amount"
          className="grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1"
        >
          {[
            { fixed: false, label: "Any amount", testId: "rgb-receive-any-amount" },
            { fixed: true, label: "Fixed amount", testId: "rgb-receive-fixed-amount" },
          ].map((option) => (
            <button
              key={option.label}
              type="button"
              role="radio"
              aria-checked={fixedAmount === option.fixed}
              data-testid={option.testId}
              onClick={() => {
                setFixedAmount(option.fixed);
                if (!option.fixed && amount) {
                  onAmountChange({ target: { value: "" } } as ChangeEvent<HTMLInputElement>);
                }
              }}
              className={cn(
                "min-h-9 rounded-lg px-2 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
                fixedAmount === option.fixed
                  ? "bg-primary/15 text-primary"
                  : "text-white/70 hover:bg-white/5",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}

      {/* An amount means nothing without an asset to count it in. */}
      {hasAsset && fixedAmount && (
        <ReceiveAmountChoice
          key={assetId}
          amount={amount}
          precision={assetPrecision}
          required
          onValidityChange={setAmountValid}
        >
          <Field
            label={`Amount (${unitLabel})`}
            hint={
              assetPrecision === undefined
                ? undefined
                : assetPrecision === 0
                  ? "whole units"
                  : `${assetPrecision} decimals`
            }
            help={
              amount
                ? "The sender's wallet pre-fills this amount and can't pay a different one."
                : undefined
            }
          >
            <input
              type="text"
              value={amount}
              onChange={onAmountChange}
              placeholder="0"
              aria-label="Receive amount"
              aria-invalid={!amountValid && amount.trim() !== ""}
              inputMode="decimal"
              data-testid="rgb-receive-amount"
              className={RGB_INPUT_CLASS}
            />
          </Field>
        </ReceiveAmountChoice>
      )}

      <ReceiveModeSelector
        usePrivacy={usePrivacy}
        setUsePrivacy={setUsePrivacy}
        colorableUtxoCount={colorableUtxoCount}
        freeColorableOutpoint={freeColorableOutpoint}
        blindedNeedsBtc={blindedNeedsBtc}
        btcConfirming={btcConfirming}
        onPrepareSlots={onPrepareSlots}
        preparingSlots={preparingSlots}
        prepareSlotsError={prepareSlotsError}
      />

      <button
        type="button"
        aria-expanded={advancedOpen}
        data-testid="rgb-receive-advanced-toggle"
        onClick={() => setAdvancedOpen((open) => !open)}
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/10 px-3 py-3 text-left transition-colors hover:bg-white/3"
      >
        <span className="text-sm font-medium text-white/80">Advanced</span>
        <span className="flex min-w-0 items-center gap-1.5 text-sm text-white/70">
          <span className="break-words text-right">{formatDurationLong(expirySeconds)}</span>
          <Icon
            name="expand_more"
            className={cn("text-icon-sm transition-transform", advancedOpen && "rotate-180")}
          />
        </span>
      </button>

      {advancedOpen && (
        <div className="space-y-3" data-testid="rgb-receive-advanced">
          {!isCollectible && onQuotaChange && (
            <div className="space-y-1.5" data-testid="rgb-receive-quota">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-white/80">Number of uses</span>
                <span className="text-xxs text-white/45">
                  {usePrivacy ? `Max ${blindedMaxQuota} (blinded)` : "Unlimited (witness)"}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[1, 3, 5, 10].map((q) => {
                  const overLimit = usePrivacy && q > blindedMaxQuota;
                  const active = quota === q;
                  return (
                    <button
                      key={q}
                      type="button"
                      disabled={overLimit}
                      data-testid={`rgb-receive-quota-${q}`}
                      onClick={() => onQuotaChange(q)}
                      className={cn(
                        "rounded-xl border py-1.5 text-xs font-bold transition-colors",
                        active
                          ? "border-primary/60 bg-primary/15 text-primary"
                          : "border-white/10 bg-white/[0.04] text-white/75 hover:bg-white/[0.08]",
                        overLimit && "cursor-not-allowed opacity-35",
                      )}
                    >
                      {q}×
                    </button>
                  );
                })}
              </div>
              {quotaOverBlindedLimit ? (
                <p role="alert" className="text-xxs text-danger">
                  Blinded invoices support at most {blindedMaxQuota} uses per UTXO. Reduce to{" "}
                  {blindedMaxQuota} or switch to witness.
                </p>
              ) : (
                usePrivacy &&
                quota > 1 && (
                  <p className="text-xxs text-warning">
                    A reusable blinded invoice keeps its UTXO reserved until expiry.
                  </p>
                )
              )}
            </div>
          )}

          <RgbExpiryField expirySeconds={expirySeconds} onExpiryChange={onExpiryChange} />

          <Field label="Minimum confirmations">
            <input
              type="number"
              min={1}
              step={1}
              value={Number.isNaN(minConfirmations) ? "" : minConfirmations}
              onChange={(event) =>
                onMinConfirmationsChange(
                  event.target.value === "" ? NaN : Number(event.target.value),
                )
              }
              aria-label="Minimum confirmations"
              aria-invalid={!confirmationsValid}
              aria-describedby={!confirmationsValid ? "rgb-confirmations-error" : undefined}
              data-testid="rgb-receive-confirmations"
              className={RGB_INPUT_CLASS}
            />
          </Field>

          {onAmountPolicyChange && hasAsset && fixedAmount && (
            <div className="space-y-1.5">
              <span className="text-xs font-semibold text-white/80">Amount policy</span>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ["Whatever", "Flexible"],
                    ["Exact", "Exact"],
                    ["AtLeast", "At least"],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => onAmountPolicyChange(val)}
                    className={cn(
                      "rounded-xl border py-1.5 text-xs font-bold transition-colors",
                      amountPolicy === val
                        ? "border-primary/60 bg-primary/15 text-primary"
                        : "border-white/10 bg-white/[0.04] text-white/75",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {!confirmationsValid && (
        <p id="rgb-confirmations-error" role="alert" className="text-sm text-warning">
          Enter a whole number of confirmations, at least 1.
        </p>
      )}

      {mustCreateUtxos && (
        <div role="note" className="rounded-xl border border-white/10 bg-white/5 p-3">
          <p className="text-sm leading-relaxed text-white/80">
            Needs one Bitcoin transaction to prepare a receiving slot. You review the fee first.
          </p>
        </div>
      )}

      {mustCreateUtxos ? (
        <Button
          variant="cta"
          size="cta"
          onClick={onOpenCreateUtxos}
          data-testid="rgb-receive-prepare"
          disabled={loading || !confirmationsValid || blocked}
        >
          <span className="flex items-center justify-center gap-2">
            <Icon name="add_circle" className="text-icon-md" />
            Prepare and generate invoice
          </span>
        </Button>
      ) : (
        <Button
          variant="cta"
          size="cta"
          onClick={() => void onGenerate()}
          disabled={loading || !confirmationsValid || blocked}
          data-testid="rgb-receive-generate"
        >
          <span className="flex items-center justify-center gap-2">
            <Icon
              name={loading ? "autorenew" : "qr_code_2"}
              className={cn("text-icon-md", loading && "ks-refresh-spin animate-spin")}
            />
            {loading ? "Generating…" : "Generate invoice"}
          </span>
        </Button>
      )}
    </div>
  );
}
