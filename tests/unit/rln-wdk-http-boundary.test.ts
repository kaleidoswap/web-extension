import type { RlnAdapterConfig } from "@kaleidoswap/wallet-engine/adapters/wdk";
import { RlnWdkAdapter } from "@kaleidoswap/wallet-engine/adapters/wdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mapRlnSwapActivityItem } from "@/components/activity/use-activity-data";

const connect = (adapter: RlnWdkAdapter, config: RlnAdapterConfig) => adapter.connect(config);

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const SHARED_NODE_URL = "https://shared-rln.invalid";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 200 ? "OK" : "Unauthorized",
    headers: { "Content-Type": "application/json" },
  });
}

describe("RLN WDK HTTP boundary", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps same-URL tenant profiles distinct by authenticating every node request", async () => {
    const profiles = new Map([
      [
        "Bearer profile-a-auth",
        "02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ],
      [
        "Bearer profile-b-auth",
        "03bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      ],
    ]);
    const requests: Request[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        requests.push(request);
        const pubkey = profiles.get(request.headers.get("Authorization") ?? "");
        return pubkey
          ? jsonResponse({ pubkey, network: "regtest" })
          : jsonResponse({ detail: "Unauthorized" }, 401);
      }),
    );

    const primary = new RlnWdkAdapter();
    const counterparty = new RlnWdkAdapter();
    await Promise.all([
      connect(primary, {
        protocol: "RGB_LN",
        mnemonic: MNEMONIC,
        nodeUrl: SHARED_NODE_URL,
        jwt: "profile-a-auth",
      } satisfies RlnAdapterConfig),
      connect(counterparty, {
        protocol: "RGB_LN",
        mnemonic: MNEMONIC,
        nodeUrl: SHARED_NODE_URL,
        apiKey: "profile-b-auth",
      } satisfies RlnAdapterConfig),
    ]);

    const [primaryInfo, counterpartyInfo] = await Promise.all([
      primary.getConnectionInfo(),
      counterparty.getConnectionInfo(),
    ]);

    expect(primaryInfo.nodeId).toBe(profiles.get("Bearer profile-a-auth"));
    expect(counterpartyInfo.nodeId).toBe(profiles.get("Bearer profile-b-auth"));
    expect(primaryInfo.nodeId).not.toBe(counterpartyInfo.nodeId);
    expect(requests.map((request) => new URL(request.url).origin)).toEqual([
      SHARED_NODE_URL,
      SHARED_NODE_URL,
    ]);
    expect(requests.map((request) => request.headers.get("Authorization"))).toEqual([
      "Bearer profile-a-auth",
      "Bearer profile-b-auth",
    ]);
  });

  it("preserves a non-representable listSwaps wire quantity before Activity formatting", async () => {
    const wireBody =
      '{"maker":[],"taker":[{"qty_from":9007199254740993,"qty_to":2500000,' +
      '"from_asset":"rgb:precise-asset","to_asset":null,' +
      '"payment_hash":"wire-quantity-payment","status":"Succeeded",' +
      '"requested_at":1700000000,"expires_at":1700000300}]}';
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        expect(request.headers.get("Authorization")).toBe("Bearer wire-profile-auth");
        return new Response(wireBody, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const adapter = new RlnWdkAdapter();
    await connect(adapter, {
      protocol: "RGB_LN",
      mnemonic: MNEMONIC,
      nodeUrl: SHARED_NODE_URL,
      jwt: "wire-profile-auth",
    } satisfies RlnAdapterConfig);

    const response = (await adapter.executeProtocolOperation("listSwaps", undefined)) as {
      maker: [];
      taker: Array<{
        qty_from: string;
        qty_to: string;
        from_asset: string;
        to_asset: null;
        payment_hash: string;
        status: string;
        requested_at: number;
        expires_at: number;
      }>;
    };
    expect(response.taker[0]?.qty_from).toBe("9007199254740993");

    const item = mapRlnSwapActivityItem(response.taker[0]!, "taker", {
      "rgb:precise-asset": {
        ticker: "PRECISE",
        precision: 18,
        name: "Precise token",
      },
    });
    expect(item.amount).toBe("0.009007199254740993");
    expect(item.amount).not.toBe("0.009007199254740992");
  });
});
