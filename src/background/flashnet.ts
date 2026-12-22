import { sparkClientManager } from "@/protocols/spark/client-manager";
import {
  FLASHNET_REWARDS_API_URL,
  getFlashnetUsdbTokenAddress,
  getFlashnetNetworkForSpark,
  type FlashnetNetwork,
} from "@/protocols/types/flashnet";

export interface FlashnetBalanceWire {
  balance: string;
  usdbBalance: string;
}

export interface FlashnetRewardsWire {
  pubkey: string;
  usdbBalanceRaw: string;
  usdbBalanceDisplay: string;
  volumeUtcTodaySwapSats: string;
  volumeUtcTodaySwapCount: number;
  rewardsBracket: number | null;
  rewardsPercent: number | null;
  estimatedSatsToday: string;
  excludedReason?: string;
  unavailableReason?: string;
}

export interface FlashnetRewardsPayoutWire {
  day: string;
  usdbBalanceRaw: string;
  usdbBalanceDisplay: string;
  volumeSwapSats: string;
  rewardsBracket: number | null;
  annualRewardsBps: number | null;
  rewardsPayoutSats: string;
  endorsementsPayoutSats: string;
  payoutSats: string;
  status: string;
  txId: string;
  createdAt: string;
  paidAt: string;
}

export interface FlashnetRewardsPayoutsWire {
  pubkey: string;
  payouts: FlashnetRewardsPayoutWire[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
  };
  excludedReason?: string;
  unavailableReason?: string;
}

function toHexPubkey(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value instanceof Uint8Array) {
    return Array.from(value)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }
  return "";
}

function normalizeBigIntString(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value).toString();
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : "0";
  }
  return "0";
}

function normalizeNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

async function getSparkIdentityPubkey(): Promise<string> {
  const wallet = sparkClientManager.getWallet();
  return toHexPubkey(await wallet.getIdentityPublicKey());
}

async function fetchRewardsEndpoint(
  pathname: string,
  searchParams?: Record<string, string>,
): Promise<{
  status: number;
  body: unknown;
}> {
  const url = new URL(pathname, FLASHNET_REWARDS_API_URL);
  if (searchParams) {
    Object.entries(searchParams).forEach(([key, value]) => {
      if (value !== "") url.searchParams.set(key, value);
    });
  }

  const response = await fetch(url.toString(), {
    headers: {
      Accept: "application/json",
    },
  });

  const text = await response.text();
  const body = text.length > 0 ? JSON.parse(text) : null;
  return { status: response.status, body };
}

function buildRewardsApiError(status: number, body: unknown): Error {
  const payload = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const message =
    typeof payload?.error === "string"
      ? payload.error
      : typeof payload?.message === "string"
        ? payload.message
        : typeof payload?.reason === "string"
          ? payload.reason
          : `Rewards API request failed with status ${status}`;

  return new Error(message);
}

export function normalizeFlashnetRewardsResponse(
  payload: unknown,
  pubkey: string,
): FlashnetRewardsWire {
  const data = asRecord(payload);
  const volume = asRecord(data.volumeUtcToday);
  const usdbBalance = asRecord(data.usdbBalance);

  return {
    pubkey: typeof data.pubkey === "string" ? data.pubkey : pubkey,
    usdbBalanceRaw: normalizeBigIntString(usdbBalance.raw),
    usdbBalanceDisplay:
      typeof usdbBalance.display === "string"
        ? usdbBalance.display
        : normalizeBigIntString(usdbBalance.display),
    volumeUtcTodaySwapSats: normalizeBigIntString(volume.swapSats),
    volumeUtcTodaySwapCount: normalizeNumber(volume.swapCount) ?? 0,
    rewardsBracket: normalizeNumber(data.rewardsBracket),
    rewardsPercent: normalizeNumber(data.rewardsPercent),
    estimatedSatsToday: normalizeBigIntString(data.estimatedSatsToday),
  };
}

export function normalizeFlashnetRewardsPayoutsResponse(
  payload: unknown,
  pubkey: string,
): FlashnetRewardsPayoutsWire {
  const data = asRecord(payload);
  const pagination = asRecord(data.pagination);
  const payouts = Array.isArray(data.payouts) ? data.payouts : [];

  return {
    pubkey: typeof data.pubkey === "string" ? data.pubkey : pubkey,
    payouts: payouts.map((entry) => {
      const payout = asRecord(entry);
      const usdbBalance = asRecord(payout.usdbBalance);
      const volume = asRecord(payout.volume);

      return {
        day: typeof payout.day === "string" ? payout.day : "",
        usdbBalanceRaw: normalizeBigIntString(usdbBalance.raw),
        usdbBalanceDisplay:
          typeof usdbBalance.display === "string"
            ? usdbBalance.display
            : normalizeBigIntString(usdbBalance.display),
        volumeSwapSats: normalizeBigIntString(volume.swapSats),
        rewardsBracket: normalizeNumber(payout.rewardsBracket),
        annualRewardsBps: normalizeNumber(payout.annualRewardsBps),
        rewardsPayoutSats: normalizeBigIntString(payout.rewardsPayoutSats),
        endorsementsPayoutSats: normalizeBigIntString(payout.endorsementsPayoutSats),
        payoutSats: normalizeBigIntString(payout.payoutSats),
        status: typeof payout.status === "string" ? payout.status : "",
        txId: typeof payout.txId === "string" ? payout.txId : "",
        createdAt: typeof payout.createdAt === "string" ? payout.createdAt : "",
        paidAt: typeof payout.paidAt === "string" ? payout.paidAt : "",
      };
    }),
    pagination: {
      total: normalizeNumber(pagination.total) ?? 0,
      limit: normalizeNumber(pagination.limit) ?? payouts.length,
      offset: normalizeNumber(pagination.offset) ?? 0,
    },
  };
}

/** Flashnet's network for the connected Spark wallet (USDB address, rewards). */
export function getActiveFlashnetNetwork(): FlashnetNetwork {
  const sparkNetwork = getFlashnetNetworkForSpark(sparkClientManager.getConfig()?.network);
  if (!sparkNetwork) {
    throw new Error("Flashnet is only available when Spark is on mainnet or regtest.");
  }
  return sparkNetwork;
}

/** Spark BTC and USDB balances, read from the Spark wallet itself. */
export async function getFlashnetBalanceWire(): Promise<FlashnetBalanceWire> {
  const result = await sparkClientManager.getWallet().getBalance();
  const usdbAddress = getFlashnetUsdbTokenAddress(getActiveFlashnetNetwork()).toLowerCase();
  let usdbBalance = 0n;
  for (const [key, tokenBalance] of result.tokenBalances ?? []) {
    if (key.toLowerCase() === usdbAddress) {
      usdbBalance = BigInt((tokenBalance as { balance?: bigint | number }).balance ?? 0n);
    }
  }
  return {
    balance: String(BigInt(result.balance ?? 0)),
    usdbBalance: String(usdbBalance),
  };
}

export async function getFlashnetRewardsWire(): Promise<FlashnetRewardsWire> {
  const network = getActiveFlashnetNetwork();
  const pubkey = await getSparkIdentityPubkey();

  if (network !== "mainnet") {
    return {
      pubkey,
      usdbBalanceRaw: "0",
      usdbBalanceDisplay: "0",
      volumeUtcTodaySwapSats: "0",
      volumeUtcTodaySwapCount: 0,
      rewardsBracket: null,
      rewardsPercent: null,
      estimatedSatsToday: "0",
      unavailableReason: "Rewards API is only available on Flashnet mainnet.",
    };
  }

  const { status, body } = await fetchRewardsEndpoint(`/v1/rewards/${pubkey}`);

  if (
    status === 400 &&
    body &&
    typeof body === "object" &&
    typeof (body as Record<string, unknown>).reason === "string"
  ) {
    return {
      pubkey,
      usdbBalanceRaw: "0",
      usdbBalanceDisplay: "0",
      volumeUtcTodaySwapSats: "0",
      volumeUtcTodaySwapCount: 0,
      rewardsBracket: null,
      rewardsPercent: null,
      estimatedSatsToday: "0",
      excludedReason: String((body as Record<string, unknown>).reason),
    };
  }

  if (status < 200 || status >= 300) {
    throw buildRewardsApiError(status, body);
  }

  return normalizeFlashnetRewardsResponse(body, pubkey);
}

export async function getFlashnetRewardsPayoutsWire(params?: {
  limit?: number;
  offset?: number;
}): Promise<FlashnetRewardsPayoutsWire> {
  const network = getActiveFlashnetNetwork();
  const pubkey = await getSparkIdentityPubkey();
  const limit = Math.max(1, Math.min(20, Number(params?.limit ?? 5)));
  const offset = Math.max(0, Number(params?.offset ?? 0));

  if (network !== "mainnet") {
    return {
      pubkey,
      payouts: [],
      pagination: { total: 0, limit, offset },
      unavailableReason: "Rewards API is only available on Flashnet mainnet.",
    };
  }

  const { status, body } = await fetchRewardsEndpoint(`/v1/rewards/${pubkey}/payouts`, {
    limit: String(limit),
    offset: String(offset),
  });

  if (
    status === 400 &&
    body &&
    typeof body === "object" &&
    typeof (body as Record<string, unknown>).reason === "string"
  ) {
    return {
      pubkey,
      payouts: [],
      pagination: { total: 0, limit, offset },
      excludedReason: String((body as Record<string, unknown>).reason),
    };
  }

  if (status < 200 || status >= 300) {
    throw buildRewardsApiError(status, body);
  }

  return normalizeFlashnetRewardsPayoutsResponse(body, pubkey);
}
