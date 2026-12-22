import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/lib/runtime/background-api-protocol";
import {
  prepareArkadeMakerSwap,
  validateArkadeMakerQuote,
  executeArkadeMakerQuote,
} from "@/components/swap/arkade-maker-swap";
import {
  buildMakerRoutes,
  estimateMakerRoute,
  readMakerTerms,
  type MakerRoute,
} from "@/components/swap/maker-routes";
vi.mock("@/lib/runtime/background-api-protocol", () => ({
  getMakerV2State: vi.fn(),
  quoteArkadeIntentsSend: vi.fn(),
  quoteArkadeIntentsReceive: vi.fn(),
  listMakerV2Pairs: vi.fn(),
  getArkadeIntentsCard: vi.fn(),
  fundArkadeIntentsSend: vi.fn(),
  lightningNwcPayInvoice: vi.fn(),
  sendPayment: vi.fn(),
}));
vi.mock("@/hooks/use-maker-swap", () => ({
  issueInvoice: vi.fn().mockResolvedValue("ln-test-invoice"),
}));
const pair = {
  limits: { minimal: 10000, maximal: 1000000 },
  fees: { percentage: 1, minerFees: 0 },
};
const pairs = { submarine: { ARKD: { BTC: pair } }, reverse: { BTC: { ARKD: pair } }, chain: {} };
const route: MakerRoute = {
  kind: "intents",
  from: { account: "ARKADE", ticker: "BTC" },
  to: { account: "RGB_LN", ticker: "BTC" },
};
const estimate = estimateMakerRoute(route, readMakerTerms(pairs, route), 20200)!;
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getMakerV2State).mockResolvedValue({
    configured: true,
    makerUrl: "https://maker.signet.kaleidoswap.com/v2",
    attributed: false,
    apiKeyId: null,
    apiKeyEnvironment: null,
    swapEnvironments: { RGB: "mutinynet", ARKADE: "mutinynet" },
  });
  vi.mocked(api.quoteArkadeIntentsSend).mockResolvedValue({
    rfqId: "q1",
    fundAmountSats: 20210,
    invoiceAmountSats: 20000,
    feeSats: 210,
    validUntil: Math.floor(Date.now() / 1000) + 60,
    solverPubkey: "key",
    solverName: "Solver A",
    solverThirdParty: true,
  });
  vi.mocked(api.listMakerV2Pairs).mockResolvedValue(pairs);
  vi.mocked(api.getArkadeIntentsCard).mockResolvedValue({
    status: "live",
    solverUrl: "https://solver.test",
    feeBps: 100,
    send: { minSats: 10000, maxSats: 1000000 },
    receive: { minSats: 10000, maxSats: 1000000 },
  });
});
describe("Arkade account swaps", () => {
  it("offers both directions without an on-chain account, only with live Intents capabilities", () => {
    const accounts = {
      bitcoin: false,
      spark: false,
      arkade: true,
      lightningNode: true,
      externalPay: false,
      externalInvoice: false,
    };
    expect(buildMakerRoutes(pairs, accounts)).toEqual([]);
    expect(
      buildMakerRoutes(pairs, { ...accounts, intentsSend: true, intentsReceive: true }),
    ).toHaveLength(2);
    expect(
      buildMakerRoutes(
        { ...pairs, reverse: {} },
        { ...accounts, intentsSend: true, intentsReceive: true },
      ),
    ).toHaveLength(1);
  });
  it("uses actual quoted amounts and provider without moving funds", async () => {
    const quote = await prepareArkadeMakerSwap(route, estimate);
    expect(quote.estimate).toMatchObject({ debitSat: 20210, receive: 20000, feeSat: 210 });
    expect(quote.provider).toBe("Solver A");
    expect(api.fundArkadeIntentsSend).not.toHaveBeenCalled();
    await validateArkadeMakerQuote(quote);
    await executeArkadeMakerQuote(quote);
    expect(api.fundArkadeIntentsSend).toHaveBeenCalledWith("q1", {
      environment: "mutinynet",
      account: "RGB_LN",
    });
  });
  it("rejects expired, paused and unpublished quotes before funding", async () => {
    const quote = await prepareArkadeMakerSwap(route, estimate);
    await expect(validateArkadeMakerQuote({ ...quote, expiresAt: 1 })).rejects.toThrow("expired");
    vi.mocked(api.getArkadeIntentsCard).mockResolvedValue({
      status: "paused",
      solverUrl: "https://solver.test",
    });
    await expect(validateArkadeMakerQuote(quote)).rejects.toThrow("unavailable");
    expect(api.fundArkadeIntentsSend).not.toHaveBeenCalled();
  });
  it("blocks an external Lightning wallet without verified network identity", async () => {
    const incoming: MakerRoute = {
      kind: "intents",
      from: { account: "EXTERNAL_LN", ticker: "BTC" },
      to: route.from,
    };
    vi.mocked(api.quoteArkadeIntentsReceive).mockResolvedValue({
      rfqId: "recv",
      invoice: "ln-hold",
      payAmountSats: 20200,
      expectedAmountSats: 20000,
      invoiceExpiresAt: Date.now() / 1000 + 60,
    });
    vi.mocked(api.lightningNwcPayInvoice).mockResolvedValue({ status: "pending" } as Awaited<
      ReturnType<typeof api.lightningNwcPayInvoice>
    >);
    await expect(prepareArkadeMakerSwap(incoming, estimate)).rejects.toThrow(
      "could not be verified",
    );
    expect(api.lightningNwcPayInvoice).not.toHaveBeenCalled();
    expect(api.fundArkadeIntentsSend).not.toHaveBeenCalled();
  });
});
