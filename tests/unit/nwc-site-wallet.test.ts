import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage, seedStorage } from "./setup";
import { dispatchRequest, nwcPermissionScope } from "@/protocols/nostr/nwc";
import { approveWebAppOrigin, setSpendingAllowance } from "@/background/permission-store";
import {
  connectedSiteWalletAdapter,
  resetSiteWalletRestoreForTests,
  resolveSiteWallet,
  trackSiteWalletRestore,
} from "@/background/site-wallet-restore";
import { setWalletMnemonic } from "@/background/session";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { makeBolt11 } from "../helpers/bolt11-fixture";

const CLIENT_PUBKEY = "03".repeat(32);
const NWC_SCOPE = nwcPermissionScope(CLIENT_PUBKEY);
const MAINNET_INVOICE = makeBolt11({ amount: "210n", preimage: "aa".repeat(32) });

interface Account {
  connected: boolean;
  network: string;
}

/**
 * A wallet with several accounts, as after an unlock: `active` is the account
 * the engine pays from, which may not yet be the one saved for sites.
 */
function wallet(accounts: Record<string, Account>, active: string) {
  const state = { active };
  const adapters = new Map<string, Record<string, unknown>>();
  const adapterFor = (protocol: string) => {
    let adapter = adapters.get(protocol);
    if (!adapter) {
      adapter = {
        protocolName: protocol,
        isConnected: () => accounts[protocol]?.connected ?? false,
        getConnectionInfo: async () => ({ network: accounts[protocol]?.network }),
      };
      adapters.set(protocol, adapter);
    }
    return adapter;
  };
  const sendPayment = vi.fn().mockResolvedValue({
    preimage: "aa".repeat(32),
    paymentHash: "ph",
    fee: 0,
    amount: 21,
    status: "confirmed",
    timestamp: 0,
  });
  const payKeysend = vi.fn();
  const setActiveProtocol = vi.fn(async (protocol: string) => {
    state.active = protocol;
  });
  const manager = {
    getActiveProtocol: () => state.active,
    getActiveAdapter: () => adapterFor(state.active),
    getAdapter: (protocol: string) => {
      if (!(protocol in accounts)) throw new Error(`${protocol} not registered`);
      return adapterFor(protocol);
    },
    setActiveProtocol,
    decodeInvoice: vi.fn().mockResolvedValue({ paymentHash: "", amount: 21, expiresAt: 0 }),
    sendPayment,
    payKeysend,
  } as unknown as ProtocolManager;
  return { manager, state, sendPayment, payKeysend, setActiveProtocol };
}

const SPARK_MAINNET = { connected: true, network: "mainnet" };
const SPARK_OFFLINE = { connected: false, network: "mainnet" };
const RGB_L1_SIGNET = { connected: true, network: "mutinynet" };
const RGB_LN_MAINNET = { connected: true, network: "mainnet" };

beforeEach(async () => {
  clearStorage();
  resetSiteWalletRestoreForTests();
  setWalletMnemonic(
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
  );
  await approveWebAppOrigin(NWC_SCOPE, ["readWallet", "sendPayment", "makeInvoice"]);
});

afterEach(() => resetSiteWalletRestoreForTests());

function pay(manager: ProtocolManager, confirm = vi.fn().mockResolvedValue({ approved: true })) {
  return dispatchRequest({
    method: "pay_invoice",
    params: { invoice: MAINNET_INVOICE },
    clientPubkey: CLIENT_PUBKEY,
    protocolManager: manager,
    showUserConfirmation: confirm,
  });
}

describe("resolveSiteWallet", () => {
  it("makes the saved site wallet active again once it is connected", async () => {
    seedStorage({ activeProtocol: "SPARK" });
    const { manager, state } = wallet({ SPARK: SPARK_MAINNET, RGB_L1: RGB_L1_SIGNET }, "RGB_L1");
    const resolved = await resolveSiteWallet(manager);
    expect(resolved.protocol).toBe("SPARK");
    expect(resolved.adapter?.protocolName).toBe("SPARK");
    expect(state.active).toBe("SPARK");
  });

  it("never stands in another connected account for an offline site wallet", async () => {
    seedStorage({ activeProtocol: "SPARK" });
    const { manager, setActiveProtocol } = wallet(
      { SPARK: SPARK_OFFLINE, RGB_L1: RGB_L1_SIGNET },
      "RGB_L1",
    );
    await expect(resolveSiteWallet(manager)).resolves.toMatchObject({
      protocol: "SPARK",
      adapter: undefined,
    });
    expect(setActiveProtocol).not.toHaveBeenCalled();
    await expect(
      connectedSiteWalletAdapter(manager, vi.fn().mockResolvedValue(undefined)),
    ).rejects.toMatchObject({
      code: "CONNECTION_CLOSED",
      message: expect.stringMatching(/wallet used by sites \(Spark\) is not connected/),
    });
  });

  it("tries to connect the saved site wallet before failing", async () => {
    seedStorage({ activeProtocol: "SPARK" });
    const accounts = { SPARK: { ...SPARK_OFFLINE }, RGB_L1: RGB_L1_SIGNET };
    const { manager } = wallet(accounts, "RGB_L1");
    const ensure = vi.fn(async () => {
      accounts.SPARK.connected = true;
    });
    const adapter = await connectedSiteWalletAdapter(manager, ensure);
    expect(ensure).toHaveBeenCalledWith("SPARK");
    expect(adapter.protocolName).toBe("SPARK");
  });

  it("uses the active account when no choice is saved", async () => {
    const { manager } = wallet({ SPARK: SPARK_MAINNET }, "SPARK");
    await expect(resolveSiteWallet(manager)).resolves.toMatchObject({ protocol: "SPARK" });
  });
});

describe("NWC and the wallet used by sites", () => {
  it("waits for an unlock to restore the site wallet before paying", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1_100);
    seedStorage({ activeProtocol: "SPARK" });
    const accounts = { SPARK: { ...SPARK_OFFLINE }, RGB_LN: RGB_LN_MAINNET };
    const { manager, state, sendPayment } = wallet(accounts, "RGB_LN");
    let finish!: () => void;
    trackSiteWalletRestore(
      new Promise<void>((resolve) => {
        finish = () => {
          accounts.SPARK.connected = true;
          resolve();
        };
      }),
    );
    const payment = pay(manager);
    finish();
    await expect(payment).resolves.toMatchObject({ preimage: "aa".repeat(32) });
    expect(state.active).toBe("SPARK");
    expect(sendPayment).toHaveBeenCalledOnce();
  });

  it("refuses to pay while the site wallet is offline, even with another account connected", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1_100);
    seedStorage({ activeProtocol: "SPARK" });
    const { manager, sendPayment } = wallet(
      { SPARK: SPARK_OFFLINE, RGB_LN: RGB_LN_MAINNET },
      "RGB_LN",
    );
    const confirm = vi.fn();
    await expect(pay(manager, confirm)).rejects.toMatchObject({
      message: expect.stringMatching(/\(Spark\) is not connected/),
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("reports no balance from another account while the site wallet is offline", async () => {
    seedStorage({ activeProtocol: "SPARK" });
    const { manager } = wallet({ SPARK: SPARK_OFFLINE, RGB_LN: RGB_LN_MAINNET }, "RGB_LN");
    await expect(
      dispatchRequest({
        method: "get_balance",
        params: {},
        clientPubkey: CLIENT_PUBKEY,
        protocolManager: manager,
        showUserConfirmation: vi.fn(),
      }),
    ).rejects.toMatchObject({ message: expect.stringMatching(/\(Spark\) is not connected/) });
  });

  it("refuses an invoice for another network than the site wallet", async () => {
    await setSpendingAllowance(NWC_SCOPE, "BTC", 1_100);
    const { manager, sendPayment } = wallet(
      { SPARK: { connected: true, network: "regtest" } },
      "SPARK",
    );
    await expect(pay(manager)).rejects.toMatchObject({
      code: "OTHER",
      message: expect.stringMatching(/invoice is for mainnet.*\(Spark\) is on regtest/),
    });
    expect(sendPayment).not.toHaveBeenCalled();
  });

  it("refuses Lightning invoices from a site wallet without Lightning", async () => {
    const { manager, sendPayment } = wallet({ RGB_L1: RGB_L1_SIGNET }, "RGB_L1");
    await expect(pay(manager)).rejects.toMatchObject({
      message: expect.stringMatching(/cannot pay Lightning invoices/),
    });
    expect(sendPayment).not.toHaveBeenCalled();
  });
});
