/**
 * The refund review's destination when the RGB-L1 account is not online.
 *
 * A BTC refund must remain available when RGB-L1 cannot connect. Derive
 * the first unused address with the wallet's BTC descriptor and check it
 * against the indexer. See rgb-l1-btc-address.test.ts.
 */

import i18next from "i18next";
import { beforeEach, describe, expect, it as test, vi } from "vitest";

vi.mock("kaleidoswap", () => {
  class SwapClient {
    constructor(public url: string) {}
    async swap() {
      return { status: "transaction.refunded.confirmed" };
    }
    free() {}
  }
  return { init: vi.fn(async () => undefined), SwapClient };
});

import {
  bitcoinAccountIssue,
  makerV2SettleDeps,
  previewMakerV2Refund,
  REFUND_VBYTES_COOPERATIVE,
} from "@/background/maker-v2-settle";
import { ensureAdapterConnected, trackConnectInFlight } from "@/background/accounts";
import { getMakerV2SwapRecord, type MakerV2SwapRecord } from "@/background/maker-v2";
import type { MiddlewareDeps } from "@/background/middleware";
import { refundDestinationNote } from "@/components/swap/maker-refund-model";
import { it as itLocale } from "@/i18n/locales/it";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { deriveRgbL1VanillaAddresses } from "@/lib/wallet/rgb-l1-btc-address";

import { useSnapshotStorage } from "./helpers/snapshot-storage";
import { clearStorage } from "./setup";

useSnapshotStorage();
(chrome.runtime as unknown as { getURL: (p: string) => string }).getURL = (p) => p;

/** BIP86's public test mnemonic: holds nothing. */
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const OWN = deriveRgbL1VanillaAddresses(MNEMONIC, "mutinynet", [0, 1, 2, 3, 4]);

const ID = "01AAAAAAAAAAAAAAAAAAAAAAAA";
const BTC_LOCK = "tb1pchainlockupaddress";
const FUND_TXID = "2b".repeat(32);
const LOCK_SAT = 50_000;

/** Addresses of the wallet the indexer has seen used. */
let usedAddresses = new Set<string>();
let indexerDown = false;
const addressLookups: string[] = [];

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string) => {
    const path = /\/api(\/.*)$/.exec(url)?.[1] ?? url.replace(/^https?:\/\/[^/]+/, "");
    if (path === "/blocks/tip/height") return new Response("1500");
    if (path === "/fee-estimates") return Response.json({ "2": 2 });
    if (path === `/tx/${FUND_TXID}`) {
      return Response.json({
        status: { confirmed: true },
        vout: [
          { scriptpubkey_address: "tb1qchange", value: 1 },
          { scriptpubkey_address: BTC_LOCK, value: LOCK_SAT },
        ],
      });
    }
    if (path === `/tx/${FUND_TXID}/outspend/1`) return Response.json({ spent: false });
    const address = /^\/address\/([a-z0-9]+)$/.exec(path)?.[1];
    if (address) {
      addressLookups.push(address);
      if (indexerDown) return new Response("down", { status: 503 });
      const used = usedAddresses.has(address) ? 1 : 0;
      return Response.json({ chain_stats: { tx_count: used }, mempool_stats: { tx_count: 0 } });
    }
    return new Response("not found", { status: 404 });
  }),
);

function record(): MakerV2SwapRecord {
  return {
    id: ID,
    kind: "chain",
    pairId: "BTC/L-USDT",
    address: BTC_LOCK,
    expectedAmount: LOCK_SAT,
    swapAuth: "auth",
    refundKeyIndex: 4,
    claimKeyIndex: 5,
    network: "signet",
    invoice: "",
    invoiceAmount: LOCK_SAT,
    createdAt: 1,
    createResponse: {
      id: ID,
      lockupDetails: { lockupAddress: BTC_LOCK, timeoutBlockHeight: 2_000, amount: LOCK_SAT },
    },
    fundedTxid: FUND_TXID,
    status: "transaction.refunded.confirmed",
  } as MakerV2SwapRecord;
}

async function seed(rgbL1: Record<string, unknown>, rgbMode?: string) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.MAKER_V2_URL]: "https://maker.signet.kaleidoswap.com/v2",
    [STORAGE_KEYS.PROTOCOLS]: { liquid: { network: "testnet" }, rgbL1 },
    [STORAGE_KEYS.MAKER_V2_SWAPS]: { [ID]: record() },
    ...(rgbMode ? { [STORAGE_KEYS.RGB_MODE]: rgbMode } : {}),
  });
}

/** Settle deps on a protocol manager whose RGB-L1 adapter is (not) connected. */
function managerDeps(rgbL1: {
  connected: () => boolean;
  address?: string;
  mnemonic?: string | null;
}) {
  const getReceiveAddress = vi.fn(async () => ({
    address: rgbL1.address ?? "tb1qfromrgblib",
    format: "BTC_ADDRESS",
  }));
  const adapter = { protocolName: "RGB_L1", isConnected: rgbL1.connected, getReceiveAddress };
  const middleware = {
    protocolManager: { getAdapter: () => adapter },
    ensureAdapterConnected: (protocol: string) =>
      ensureAdapterConnected({
        protocolManager: middleware.protocolManager as never,
        protocol: protocol as never,
        walletMnemonic: null,
        getSessionMnemonic: async () => null,
      }),
  } as unknown as MiddlewareDeps;
  const mnemonic = rgbL1.mnemonic === undefined ? MNEMONIC : rgbL1.mnemonic;
  return { deps: makerV2SettleDeps(middleware, async () => mnemonic), getReceiveAddress };
}

beforeEach(() => {
  clearStorage();
  usedAddresses = new Set();
  indexerDown = false;
  addressLookups.length = 0;
});

describe("the refund's Bitcoin address without rgb-lib online", () => {
  test("is derived from the seed: the first of the wallet's addresses with no history", async () => {
    await seed({ network: "mutinynet", connected: true });
    usedAddresses = new Set(OWN.slice(0, 3));
    const { deps, getReceiveAddress } = managerDeps({ connected: () => false });
    expect(await deps.getRefundBitcoinAddress!("signet")).toBe(OWN[3]);
    expect(getReceiveAddress).not.toHaveBeenCalled();
  });

  test("comes from the RGB-L1 wallet itself when it is online on that chain", async () => {
    await seed({ network: "mutinynet", connected: true });
    const { deps } = managerDeps({ connected: () => true, address: "tb1pfromwallet" });
    expect(await deps.getRefundBitcoinAddress!("signet")).toBe("tb1pfromwallet");
    expect(addressLookups).toEqual([]);
  });

  test("is still the swap chain's address when the RGB account sits on mainnet", async () => {
    await seed({ network: "mainnet", connected: true });
    const { deps, getReceiveAddress } = managerDeps({ connected: () => true });
    expect(await deps.getRefundBitcoinAddress!("signet")).toBe(OWN[0]);
    expect(getReceiveAddress).not.toHaveBeenCalled();
  });

  test("claims still ask the connected account, as before", async () => {
    await seed({ network: "mutinynet", connected: true });
    let connected = false;
    const { deps } = managerDeps({ connected: () => connected });
    trackConnectInFlight(
      "RGB_L1",
      new Promise<void>((resolve) =>
        setTimeout(() => {
          connected = true;
          resolve();
        }, 20),
      ),
    );
    expect(await deps.getBitcoinAddress()).toBe("tb1qfromrgblib");
  });
});

describe("the refund review with the RGB account offline", () => {
  test("shows the values and this wallet's own address, and fixes it on the swap", async () => {
    await seed({ network: "mutinynet", connected: true });
    usedAddresses = new Set(OWN.slice(0, 2));
    const { deps } = managerDeps({ connected: () => false });
    const preview = await previewMakerV2Refund(ID, deps);
    expect(preview).toMatchObject({
      state: "ready",
      path: "cooperative",
      destination: OWN[2],
      destinationAccount: {
        chain: "mutinynet",
        state: "not-connected",
        accountNetwork: "mutinynet",
      },
      lockupTxid: FUND_TXID,
      lockupVout: 1,
      lockupSat: LOCK_SAT,
      estimatedFeeSat: REFUND_VBYTES_COOPERATIVE * 2,
    });
    expect(preview).not.toHaveProperty("destinationError");
    expect((await getMakerV2SwapRecord(ID))?.refundAddress).toBe(OWN[2]);

    // Fixed: a later review (or the refund) pays the address this one showed.
    usedAddresses = new Set(OWN);
    expect(await previewMakerV2Refund(ID, deps)).toMatchObject({ destination: OWN[2] });
  });

  test("names the account as online when it is", async () => {
    await seed({ network: "mutinynet", connected: true });
    const { deps } = managerDeps({ connected: () => true, address: "tb1pfromwallet" });
    expect(await previewMakerV2Refund(ID, deps)).toMatchObject({
      destination: "tb1pfromwallet",
      destinationAccount: { chain: "mutinynet", state: "online" },
    });
  });

  test("a locked wallet or a down indexer leaves no address, and nothing fixed", async () => {
    await seed({ network: "mutinynet", connected: false });
    indexerDown = true;
    const down = await previewMakerV2Refund(ID, managerDeps({ connected: () => false }).deps);
    expect(down).toMatchObject({
      destination: null,
      destinationAccount: { chain: "mutinynet", state: "off" },
      lockupSat: LOCK_SAT,
    });
    expect((down as { destinationError?: string }).destinationError).toContain("503");
    indexerDown = false;
    const locked = await previewMakerV2Refund(
      ID,
      managerDeps({ connected: () => false, mnemonic: null }).deps,
    );
    expect(locked).toMatchObject({ destination: null });
    expect((await getMakerV2SwapRecord(ID))?.refundAddress).toBeUndefined();
  });

  test("bitcoinAccountIssue still tells the account's states apart", async () => {
    await seed({ network: "mutinynet", connected: false });
    expect(await bitcoinAccountIssue("signet")).toEqual({ code: "off" });
    await seed({ network: "mutinynet", connected: true }, "rln");
    expect(await bitcoinAccountIssue("signet")).toEqual({ code: "rln" });
    clearStorage();
    await seed({ network: "mainnet", connected: true });
    expect(await bitcoinAccountIssue("signet")).toEqual({
      code: "network",
      accountNetwork: "mainnet",
    });
  });

  test("tells the user in Italian where the funds land and how to see them", async () => {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: "it", resources: { it: { translation: itLocale } } });
    const t = i18n.t.bind(i18n) as never;
    expect(
      refundDestinationNote(
        { chain: "mutinynet", state: "not-connected", accountNetwork: "mutinynet" },
        t,
      ),
    ).toBe(
      "Il tuo account RGB su Mutinynet è offline. Il rimborso va comunque a questo indirizzo, che è suo: vedrai i fondi quando l'account torna online.",
    );
    expect(refundDestinationNote({ chain: "mutinynet", state: "off" }, t)).toContain(
      "Impostazioni → RGB su Mutinynet",
    );
    expect(
      refundDestinationNote({ chain: "mutinynet", state: "network", accountNetwork: "mainnet" }, t),
    ).toContain("impostato su Mainnet");
    expect(refundDestinationNote({ chain: "mutinynet", state: "online" }, t)).toBeNull();
    for (const state of ["off", "rln", "network", "not-connected"] as const) {
      expect(
        refundDestinationNote({ chain: "mutinynet", state, accountNetwork: "mainnet" }, t),
      ).not.toMatch(/Not connected|makerSwap\./);
    }
  });
});
