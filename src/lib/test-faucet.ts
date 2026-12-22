import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { finalizeEvent } from "nostr-tools/pure";

/** The KaleidoSwap test faucet: Mutinynet RGB + BTC, and L-BTC through the Liquid testnet faucet. */
export const TEST_FAUCET_URL = (
  process.env.VITE_TEST_FAUCET_URL || "https://faucet.mutinynet.kaleidoswap.com"
).replace(/\/+$/, "");

export const TEST_FAUCET_DRIP_PATH = "/api/drip";

export interface TestFaucetAsset {
  asset_id: string;
  ticker: string;
  rail: "onchain" | "lightning";
}

export interface TestFaucetInfo {
  assets: TestFaucetAsset[];
  onchain_online?: boolean;
  drip?: { btc_sat: number; liquid: boolean } | null;
}

export interface TestFaucetDripRequest {
  rgb: { invoice: string; asset_id: string }[];
  btc_address?: string;
  liquid_address?: string;
}

type DripPart = { error?: string; txid?: string | null };

export interface TestFaucetDripResult {
  rgb: (DripPart & { ticker?: string; amount?: number; precision?: number })[];
  btc: (DripPart & { sat?: number }) | null;
  liquid: (DripPart & { message?: string }) | null;
}

/** The faucet funds a wallet once a day, so the dashboard card stays hidden that long after. */
export const TEST_FUNDS_HIDE_MS = 24 * 60 * 60 * 1000;

/** True when the faucet sent at least one of the parts. */
export function testFaucetDripSent(r: TestFaucetDripResult): boolean {
  return [...r.rgb, r.btc, r.liquid].some((p) => p != null && !p.error);
}

/** True while a drip at `lastDripMs` still holds the wallet's daily funding. */
export function testFundsRecentlyDripped(lastDripMs: unknown, nowMs = Date.now()): boolean {
  return (
    typeof lastDripMs === "number" &&
    Number.isFinite(lastDripMs) &&
    lastDripMs <= nowMs &&
    nowMs - lastDripMs < TEST_FUNDS_HIDE_MS
  );
}

/** Which test networks the wallet can be funded on, from its account networks. */
export function testFundsTargets(args: {
  rgbL1Network?: string;
  rgbL1Connected: boolean;
  liquidNetwork?: string;
  liquidConnected: boolean;
}): { rgb: boolean; liquid: boolean } {
  return {
    rgb: args.rgbL1Connected && args.rgbL1Network === "mutinynet",
    liquid: args.liquidConnected && args.liquidNetwork === "testnet",
  };
}

/** NIP-98 `Authorization` header value for a POST of `body` to `url`. */
export function nip98Authorization(
  secretKeyHex: string,
  url: string,
  body: string,
  createdAt = Math.floor(Date.now() / 1000),
): string {
  const payload = bytesToHex(sha256(new TextEncoder().encode(body)));
  const event = finalizeEvent(
    {
      kind: 27235,
      created_at: createdAt,
      content: "",
      tags: [
        ["u", url],
        ["method", "POST"],
        ["payload", payload],
      ],
    },
    hexToBytes(secretKeyHex),
  );
  return `Nostr ${btoa(JSON.stringify(event))}`;
}

function errorOf(body: unknown, status: number): string {
  const msg = (body as { error?: unknown } | null)?.error;
  return typeof msg === "string" && msg ? msg : `Faucet error (HTTP ${status})`;
}

export async function fetchTestFaucetInfo(
  fetchImpl: typeof fetch = fetch,
): Promise<TestFaucetInfo> {
  const res = await fetchImpl(`${TEST_FAUCET_URL}/api/info`);
  const body = (await res.json().catch(() => null)) as TestFaucetInfo | null;
  if (!res.ok || !body) throw new Error(errorOf(body, res.status));
  return body;
}

export async function postTestFaucetDrip(
  request: TestFaucetDripRequest,
  secretKeyHex: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TestFaucetDripResult> {
  const url = `${TEST_FAUCET_URL}${TEST_FAUCET_DRIP_PATH}`;
  const body = JSON.stringify(request);
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: nip98Authorization(secretKeyHex, url, body),
    },
    body,
  });
  const json = (await res.json().catch(() => null)) as TestFaucetDripResult | null;
  if (!res.ok || !json) throw new Error(errorOf(json, res.status));
  return json;
}
