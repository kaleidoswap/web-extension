import type {
  LightningNwcBalanceView,
  LightningNwcStatusView,
} from "@/lib/runtime/background-api-protocol";

const CANONICAL_UNSIGNED_INTEGER = /^(0|[1-9]\d*)$/;
const MAX_SAFE_WHOLE_SATS = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_SAFE_PORTFOLIO_MSAT = MAX_SAFE_WHOLE_SATS * 1_000n + 999n;
const MAX_SAFE_PORTFOLIO_MSAT_DIGITS = MAX_SAFE_PORTFOLIO_MSAT.toString().length;

export const LIGHTNING_NWC_PORTFOLIO_CACHE_KEY = "balance:lightning-nwc:portfolio";

export interface LightningNwcPortfolioSnapshot {
  status: LightningNwcStatusView;
  balance: LightningNwcBalanceView | null;
  /** Sanitized marker only; provider error bodies never enter the UI cache. */
  balanceUnavailable: boolean;
}

export interface LightningNwcPortfolioApi {
  getStatus: () => Promise<LightningNwcStatusView>;
  getBalance: () => Promise<LightningNwcBalanceView>;
}

function exactSatStringFromMsat(msat: bigint): string {
  const whole = msat / 1_000n;
  const remainder = msat % 1_000n;
  if (remainder === 0n) return whole.toString();
  return `${whole}.${remainder.toString().padStart(3, "0").replace(/0+$/u, "")}`;
}

/**
 * Convert the sanitized NWC wire balance to whole satoshis without ever
 * passing an unchecked decimal string through Number(). Sub-satoshi millisats
 * are intentionally truncated because the portfolio UI is denominated in
 * whole sats. Both wire fields must describe the same exact amount.
 */
export function parseLightningNwcWholeSats(
  balance: LightningNwcBalanceView | null | undefined,
): number | null {
  if (
    !balance ||
    !CANONICAL_UNSIGNED_INTEGER.test(balance.balanceMsat) ||
    balance.balanceMsat.length > MAX_SAFE_PORTFOLIO_MSAT_DIGITS
  ) {
    return null;
  }

  let msat: bigint;
  try {
    msat = BigInt(balance.balanceMsat);
  } catch {
    return null;
  }

  if (balance.balanceSats !== exactSatStringFromMsat(msat)) return null;

  if (msat > MAX_SAFE_PORTFOLIO_MSAT) return null;
  const wholeSats = msat / 1_000n;

  const converted = Number(wholeSats);
  return Number.isSafeInteger(converted) && converted >= 0 ? converted : null;
}

/** Add an external-wallet balance once, failing closed if the sum is unsafe. */
export function addExternalLightningSats(
  internalSats: number,
  externalSats: number,
): { totalSats: number; externalContributionSats: number; safe: boolean } {
  if (
    !Number.isSafeInteger(internalSats) ||
    internalSats < 0 ||
    !Number.isSafeInteger(externalSats) ||
    externalSats < 0
  ) {
    return {
      totalSats: Number.isSafeInteger(internalSats) && internalSats >= 0 ? internalSats : 0,
      externalContributionSats: 0,
      safe: false,
    };
  }

  const totalSats = internalSats + externalSats;
  if (!Number.isSafeInteger(totalSats)) {
    return { totalSats: internalSats, externalContributionSats: 0, safe: false };
  }

  return { totalSats, externalContributionSats: externalSats, safe: true };
}

export function isExternalLightningSourceExpected(params: {
  selectedNode: "rln" | "nwc" | "lnd" | null;
  statusUnavailable: boolean;
  rlnReady: boolean;
  rlnConnecting: boolean;
  walletUnlocking: boolean;
  rlnConfigured: boolean;
  nwcLoading: boolean;
  nwcConfigured: boolean;
  nwcConnected: boolean;
}): boolean {
  if (params.statusUnavailable) return true;
  if (params.selectedNode === "rln") {
    return (
      params.rlnConnecting || (params.walletUnlocking && params.rlnConfigured) || params.rlnReady
    );
  }
  if (params.selectedNode === "nwc" || params.selectedNode === "lnd") {
    return params.nwcLoading || params.nwcConfigured || params.nwcConnected;
  }
  return params.nwcLoading;
}

/**
 * One validated portfolio read. The external balance endpoint is never called
 * for an unconfigured or offline provider.
 */
export async function fetchLightningNwcPortfolioSnapshot(
  api: LightningNwcPortfolioApi,
): Promise<LightningNwcPortfolioSnapshot> {
  const status = await api.getStatus();
  if (!status.configured || !status.connected) {
    return { status, balance: null, balanceUnavailable: false };
  }
  try {
    return { status, balance: await api.getBalance(), balanceUnavailable: false };
  } catch {
    return { status, balance: null, balanceUnavailable: true };
  }
}
