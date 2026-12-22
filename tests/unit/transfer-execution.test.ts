import { describe, expect, it, vi } from "vitest";

import {
  buildDepositGenerationPlan,
  buildBtcReceiveGenerationPlan,
  buildWithdrawExecutionPlan,
  classifyWithdrawDestination,
  executeAccountReceive,
  executeDepositGenerationPlan,
  regenerateAccountLightning,
  getWithdrawNetworkLabel,
  isExecutableWithdrawAddressType,
  normalizeWithdrawDecodedLnInvoice,
  normalizeWithdrawDecodedRgbInvoice,
  resolveWithdrawLightningInvoiceState,
  resolveWithdrawRgbInvoiceState,
  validateDepositGeneration,
  validateWithdrawReview,
} from "@/lib/transfers/execution";
import { routeAccounts } from "../helpers/route-accounts";
import { sparkAddress } from "../helpers/spark-address";

/** Minimal `t()` stub: interpolates the same English templates as en.ts's `errors` namespace. */
const ERROR_TEMPLATES: Record<string, string> = {
  "errors.insufficientBalanceOf": "Amount exceeds available balance of {{balance}}",
  "errors.invoiceExceedsCapacity":
    "Invoice requests {{amount}} of asset {{assetId}}... but your max channel capacity is only {{max}}.",
  "errors.noLightningChannelsFor":
    "No Lightning channels found for {{ticker}}. Deposit on-chain or open a channel first.",
};
function testT(key: string, options?: Record<string, unknown>): string {
  let text = ERROR_TEMPLATES[key] ?? key;
  for (const [name, value] of Object.entries(options ?? {})) {
    text = text.replaceAll(`{{${name}}}`, String(value));
  }
  return text;
}

describe("transfer-execution", () => {
  it("builds Spark lightning BTC receive plans from account state", () => {
    const plan = buildBtcReceiveGenerationPlan({
      network: "lightning",
      walletChoice: "SPARK",
      arkSubMode: "ark",
      amountSats: 25_000,
      accounts: routeAccounts({
        RGB: true,
        SPARK: true,
        ARKADE: false,
      }),
    });

    expect(plan.kind).toBe("invoice");
    expect(plan.protocol).toBe("SPARK");
    expect(plan.invoiceRequest?.amount).toBe(25_000);
  });

  it("builds Spark and Arkade BTC address plans for direct deposits", () => {
    const sparkPlan = buildBtcReceiveGenerationPlan({
      network: "spark",
      walletChoice: "SPARK",
      arkSubMode: "ark",
      amountSats: 0,
      accounts: routeAccounts({
        RGB: true,
        SPARK: true,
        ARKADE: true,
      }),
    });

    const arkadePlan = buildBtcReceiveGenerationPlan({
      network: "arkade",
      walletChoice: "RGB",
      arkSubMode: "boarding",
      amountSats: 0,
      accounts: routeAccounts({
        RGB: true,
        SPARK: false,
        ARKADE: true,
      }),
    });

    expect(sparkPlan).toEqual({
      kind: "address",
      protocol: "SPARK",
      assetId: "SPARK",
      successDescription: "Spark address ready",
    });

    expect(arkadePlan).toEqual({
      kind: "address",
      protocol: "ARKADE",
      assetId: "boarding",
      successDescription: "Arkade address ready",
    });
  });

  it("builds Spark invoices for direct deposits when an amount is set", () => {
    const plan = buildBtcReceiveGenerationPlan({
      network: "spark",
      walletChoice: "SPARK",
      arkSubMode: "ark",
      amountSats: 25_000,
      accounts: routeAccounts({
        RGB: false,
        SPARK: true,
        ARKADE: false,
      }),
    });

    expect(plan).toEqual({
      kind: "invoice",
      protocol: "SPARK",
      invoiceRequest: { amount: 25_000, expirySeconds: 3600 },
      successDescription: "Spark invoice ready",
    });
  });

  it("classifies withdraw destinations and exposes executable types", () => {
    expect(classifyWithdrawDestination("lnbc1example")).toBe("lightning");
    expect(classifyWithdrawDestination("rgb:invoice")).toBe("rgb");
    expect(classifyWithdrawDestination("tb1qexample")).toBe("bitcoin");
    expect(classifyWithdrawDestination("name@example.com")).toBe("lightning-address");
    expect(isExecutableWithdrawAddressType("lightning")).toBe(true);
    expect(isExecutableWithdrawAddressType("unknown")).toBe(false);
  });

  it("classifies LNURL bech32 strings as lnurl-pay", () => {
    expect(
      classifyWithdrawDestination(
        "lnurl1dp68gurn8ghj7mrww4exctt5dahkccn00qhxget8wfjk2um0veax2un09e3k7mf0w5lhz0t9xcekzv34xsunwd3cxgcnvdpcx56rgep58qmnjepkxa3nxwtf",
      ),
    ).toBe("lnurl-pay");
    expect(classifyWithdrawDestination("LNURL1DP68GURN8GHJ7MRW")).toBe("lnurl-pay");
    expect(classifyWithdrawDestination("lightning:lnurl1dp68gurn8ghj7mrww4exctt")).toBe(
      "lnurl-pay",
    );
    expect(isExecutableWithdrawAddressType("lnurl-pay")).toBe(true);
  });

  it("distinguishes lnurl from lightning invoices (both start with ln)", () => {
    // lnurl1 should be lnurl-pay, not lightning
    expect(classifyWithdrawDestination("lnurl1dp68gurn")).toBe("lnurl-pay");
    // lnbc1 should be lightning, not lnurl-pay
    expect(classifyWithdrawDestination("lnbc1pvjluez")).toBe("lightning");
    // lntb1 should be lightning
    expect(classifyWithdrawDestination("lntb1pvjluez")).toBe("lightning");
    // signet/test-chain prefixes and web+lightning: should be lightning too
    expect(classifyWithdrawDestination("lnsb1pvjluez")).toBe("lightning");
    expect(classifyWithdrawDestination("web+lightning:lntb1pvjluez")).toBe("lightning");
  });

  it("fails closed on arbitrary ln-prefixed text (regression: loose startsWith)", () => {
    // The old classifier returned "lightning" for ANY string starting with
    // "ln". The engine-backed classifier requires a real bolt11/lnurl prefix.
    expect(classifyWithdrawDestination("lnsomethingrandom")).toBe("invalid");
    expect(classifyWithdrawDestination("length")).toBe("invalid");
  });

  it("recognizes legacy base58 BTC addresses (regression: previously invalid)", () => {
    // P2PKH and P2SH addresses were never matched by the old bech32-only check.
    expect(classifyWithdrawDestination("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2")).toBe("bitcoin");
    expect(classifyWithdrawDestination("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy")).toBe("bitcoin");
  });

  it("recognizes all Spark HRPs incl. testnet/signet/local", () => {
    for (const hrp of ["spark", "sparkt", "sparkl", "sparkrt", "sparks"]) {
      expect(classifyWithdrawDestination(sparkAddress(hrp))).toBe("spark");
    }
  });

  it("formats withdraw network labels from route context", () => {
    expect(getWithdrawNetworkLabel({ addressType: "bitcoin", selectedAssetId: "BTC" })).toBe(
      "On-chain",
    );
    expect(getWithdrawNetworkLabel({ addressType: "lightning", selectedAssetId: "BTC" })).toBe(
      "Lightning",
    );
    expect(
      getWithdrawNetworkLabel({ addressType: "lightning", selectedAssetId: "rgb-asset-id" }),
    ).toBe("RGB Lightning");
    expect(getWithdrawNetworkLabel({ addressType: "lnurl-pay", selectedAssetId: "BTC" })).toBe(
      "Lightning",
    );
    expect(
      getWithdrawNetworkLabel({ addressType: "lightning-address", selectedAssetId: "BTC" }),
    ).toBe("Lightning");
  });

  it("normalizes and resolves lightning invoice state into form state", () => {
    const invoice = normalizeWithdrawDecodedLnInvoice({
      payment_hash: "hash",
      amount_msat: 21000,
      destination: "dest",
      asset_id: "rgb-asset-id",
      asset_amount: 12345,
    });

    const state = resolveWithdrawLightningInvoiceState({
      invoice,
      assets: [
        { asset_id: "BTC", ticker: "BTC", precision: 0 },
        { asset_id: "rgb-asset-id", ticker: "USDT", precision: 2 },
      ],
    });

    expect(state).toEqual({
      selectedAssetId: "rgb-asset-id",
      amount: "123.45",
      balanceRequest: {
        assetId: "rgb-asset-id",
        mode: "offchain_outbound",
      },
    });
  });

  it("normalizes and resolves RGB invoice state with fallback asset selection", () => {
    const invoice = normalizeWithdrawDecodedRgbInvoice({
      recipient_id: "recipient",
      recipient_type: "Witness",
    });

    const state = resolveWithdrawRgbInvoiceState({
      invoice,
      assets: [
        { asset_id: "BTC", ticker: "BTC", precision: 0 },
        {
          asset_id: "rgb-asset-id",
          ticker: "USDT",
          precision: 2,
          accountId: "RGB",
        },
      ],
      witnessAmountSat: 100,
    });

    expect(state).toEqual({
      selectedAssetId: "rgb-asset-id",
      amount: "",
      balanceRequest: {
        assetId: "rgb-asset-id",
        mode: "spendable",
      },
      nextWitnessAmountSat: 1200,
    });
  });

  it("prefers funded RGB assets for generic RGB invoices and ignores non-RGB tokens", () => {
    const invoice = normalizeWithdrawDecodedRgbInvoice({
      recipient_id: "recipient",
      recipient_type: "Witness",
    });

    const state = resolveWithdrawRgbInvoiceState({
      invoice,
      assets: [
        { asset_id: "BTC", ticker: "BTC", precision: 0 },
        {
          asset_id: "spark-usdb",
          ticker: "USDB",
          precision: 2,
          accountId: "SPARK",
          protocol: "SPARK",
          balance: { spendable: 1_000 },
        },
        {
          asset_id: "rgb-usdt",
          ticker: "USDT",
          precision: 2,
          accountId: "RGB",
          protocol: "RGB_LN",
          balance: { spendable: 0 },
        },
        {
          asset_id: "rgb-xaut",
          ticker: "XAUT",
          precision: 8,
          accountId: "RGB",
          protocol: "RGB_LN",
          balance: { spendable: 42 },
        },
      ],
      witnessAmountSat: 1200,
    });

    expect(state).toEqual({
      selectedAssetId: "rgb-xaut",
      amount: "",
      balanceRequest: {
        assetId: "rgb-xaut",
        mode: "spendable",
      },
    });
  });

  it("builds Arkade offboard execution plans for Bitcoin address sends", () => {
    const plan = buildWithdrawExecutionPlan({
      addressType: "bitcoin",
      destination: "tb1qexampledestination",
      selectedAssetId: "BTC",
      enteredBtcAmountSats: 12_345,
      enteredAssetAmountRaw: 0,
      feeRate: 3,
      route: {
        account: "ARKADE",
        protocol: "ARKADE",
        method: "boarding",
        summary: "Offboards from Arkade to a Bitcoin address.",
        recommended: true,
      },
      decodedLnInvoice: null,
      decodedRgbInvoice: null,
      witnessAmountSat: 1200,
      donation: false,
    });

    expect(plan.kind).toBe("arkade-offboard");
    if (plan.kind === "arkade-offboard") {
      expect(plan.amountSats).toBe(12_345);
    }
  });

  it("builds Intents corridor plans for Arkade Lightning sends", () => {
    const quote = {
      rfqId: "rfq-send-1",
      fundAmountSats: 126,
      invoiceAmountSats: 125,
      feeSats: 1,
      validUntil: 9_999_999_999,
      solverPubkey: "ab".repeat(32),
    };
    const plan = buildWithdrawExecutionPlan({
      arkadeIntentsQuote: quote,
      addressType: "lightning",
      destination: "lnbc1exampleinvoice",
      selectedAssetId: "BTC",
      enteredBtcAmountSats: 0,
      enteredAssetAmountRaw: 0,
      feeRate: 3,
      route: {
        account: "ARKADE",
        protocol: "ARKADE",
        method: "submarine_swap",
        summary: "Uses Arkade and completes the payment over Lightning via swap.",
        recommended: false,
      },
      decodedLnInvoice: {
        paymentHash: "hash",
        amountMsat: 125_000,
        expiresAt: 0,
        destination: "dest",
      },
      decodedRgbInvoice: null,
      witnessAmountSat: 1200,
      donation: false,
    });

    // An Arkade Lightning send is the corridor, and the plan
    // carries only the quote id the review showed.
    expect(plan).toEqual({
      kind: "arkade-intents-lightning",
      rfqId: "rfq-send-1",
      fundAmountSats: 126,
      invoiceAmountSats: 125,
      feeSats: 1,
    });
  });

  it("builds RGB-L1 asset send plans from RGB invoices when the selected route is RGB-L1", () => {
    const plan = buildWithdrawExecutionPlan({
      addressType: "rgb",
      destination: "rgb:invoice",
      selectedAssetId: "rgb-asset-id",
      enteredBtcAmountSats: 0,
      enteredAssetAmountRaw: 42,
      feeRate: 3,
      route: {
        account: "RGB_L1",
        protocol: "RGB_L1",
        method: "bitcoin_l1",
        summary: "Sends the asset on-chain.",
        recommended: true,
      },
      decodedLnInvoice: null,
      decodedRgbInvoice: {
        recipient_id: "utxob:recipient",
        asset_id: "rgb-asset-id",
        assignment: { type: "Fungible", value: 42 },
        transport_endpoints: ["rpc://recipient.proxy"],
      },
      witnessAmountSat: 1200,
      donation: false,
    });

    expect(plan.kind).toBe("rgb");
    if (plan.kind === "rgb") {
      expect(plan.request).toMatchObject({
        assetId: "rgb-asset-id",
        amount: 42,
        recipientId: "utxob:recipient",
        assignment: { type: "Fungible", value: 42 },
        transportEndpoints: ["rpc://recipient.proxy"],
        protocol: "RGB_L1",
        // RGB-L1 must spend 0-conf colored UTXOs (e.g. own change/witness from a
        // prior op) that the spendable balance already counts — otherwise the
        // send fails "Insufficient total assignments" despite a visible balance.
        minConfirmations: 0,
      });
    }
  });

  it("leaves minConfirmations unset for RGB_LN sends (engine keeps its default)", () => {
    const plan = buildWithdrawExecutionPlan({
      addressType: "rgb",
      destination: "rgb:invoice",
      selectedAssetId: "rgb-asset-id",
      enteredBtcAmountSats: 0,
      enteredAssetAmountRaw: 42,
      feeRate: 3,
      route: {
        account: "RGB",
        protocol: "RGB",
        method: "rgb_l1",
        summary: "Sends the asset over RGB Lightning.",
        recommended: true,
      },
      decodedLnInvoice: null,
      decodedRgbInvoice: {
        recipient_id: "utxob:recipient",
        asset_id: "rgb-asset-id",
        assignment: { type: "Fungible", value: 42 },
        transport_endpoints: ["rpc://recipient.proxy"],
      },
      witnessAmountSat: 1200,
      donation: false,
    });

    expect(plan.kind).toBe("rgb");
    if (plan.kind === "rgb") {
      expect(plan.request.protocol).toBe("RGB_LN");
      expect(plan.request.minConfirmations).toBeUndefined();
    }
  });

  it("requires a route for BTC lightning payments", () => {
    expect(() =>
      buildWithdrawExecutionPlan({
        addressType: "lightning",
        destination: "lnbc1exampleinvoice",
        selectedAssetId: "BTC",
        enteredBtcAmountSats: 1_000,
        enteredAssetAmountRaw: 0,
        feeRate: 3,
        route: null,
        decodedLnInvoice: {
          paymentHash: "hash",
          amountMsat: 1000,
          expiresAt: 0,
          destination: "dest",
        },
        decodedRgbInvoice: null,
        witnessAmountSat: 1200,
        donation: false,
      }),
    ).toThrow("No compatible account is available for this Lightning payment");
  });

  it("reports insufficient withdraw balance through the shared review validator", () => {
    const issue = validateWithdrawReview({
      validationError: null,
      addressType: "bitcoin",
      enteredAssetAmountRaw: 5_000,
      assetBalance: 3_000,
      route: {
        account: "RGB",
      },
      decodedLnInvoice: null,
      maxRgbLightningCapacityMsat: 0,
      formatAvailableBalance: (rawAmount) => `${rawAmount} sats`,
      t: testT,
    });

    expect(issue).toEqual({
      title: "Insufficient funds",
      description: "Amount exceeds available balance of 3000 sats",
    });
  });

  it("requires a Liquid L-BTC send to cover amount plus the network fee", () => {
    const base = {
      validationError: null,
      addressType: "liquid" as const,
      selectedAssetId: "BTC",
      enteredAssetAmountRaw: 9_950,
      assetBalance: 10_000,
      route: { account: "LIQUID" as const },
      decodedLnInvoice: null,
      maxRgbLightningCapacityMsat: 0,
      formatAvailableBalance: (rawAmount: number) => `${rawAmount} sats`,
      t: testT,
    };
    // Within the balance but not within balance minus fee: refused, with the fee named.
    expect(
      validateWithdrawReview({ ...base, liquidFee: { spendableLbtcSat: 10_000, feeSat: 100 } }),
    ).toMatchObject({ title: "Insufficient funds", description: expect.stringMatching(/fee/) });
    expect(
      validateWithdrawReview({ ...base, liquidFee: { spendableLbtcSat: 10_050, feeSat: 100 } }),
    ).toBeNull();
    // Before the L-BTC balance has loaded, the selected asset's balance IS the
    // L-BTC balance, so the fee check still runs against it.
    expect(
      validateWithdrawReview({ ...base, liquidFee: { spendableLbtcSat: undefined, feeSat: 100 } }),
    ).toMatchObject({ title: "Insufficient funds" });
  });

  it("requires L-BTC for the fee of a Liquid asset send", () => {
    const base = {
      validationError: null,
      addressType: "liquid" as const,
      selectedAssetId: "ce09".padEnd(64, "0"),
      enteredAssetAmountRaw: 250,
      assetBalance: 1_000,
      route: { account: "LIQUID" as const },
      decodedLnInvoice: null,
      maxRgbLightningCapacityMsat: 0,
      formatAvailableBalance: (rawAmount: number) => `${rawAmount}`,
      t: testT,
    };
    expect(
      validateWithdrawReview({ ...base, liquidFee: { spendableLbtcSat: 0, feeSat: 150 } }),
    ).toMatchObject({ title: "Insufficient funds", description: expect.stringMatching(/L-BTC/) });
    expect(
      validateWithdrawReview({ ...base, liquidFee: { spendableLbtcSat: 150, feeSat: 150 } }),
    ).toBeNull();
    // An unknown L-BTC balance is not a free pass: the send waits for it.
    expect(
      validateWithdrawReview({ ...base, liquidFee: { spendableLbtcSat: undefined, feeSat: 150 } }),
    ).toMatchObject({ title: "L-BTC balance not loaded" });
  });

  it("reports RGB lightning asset capacity through the shared review validator", () => {
    const issue = validateWithdrawReview({
      validationError: null,
      addressType: "lightning",
      enteredAssetAmountRaw: 0,
      assetBalance: 10_000,
      route: {
        account: "RGB",
      },
      decodedLnInvoice: {
        asset_id: "rgb-asset-id",
        asset_amount: 600,
      },
      maxRgbLightningCapacityMsat: 0,
      maxAssetCapacities: {
        "rgb-asset-id": 500,
      },
      formatAvailableBalance: (rawAmount) => `${rawAmount}`,
      t: testT,
    });

    expect(issue).toEqual({
      title: "Insufficient capacity",
      description:
        "Invoice requests 600 of asset rgb-asse... but your max channel capacity is only 500.",
    });
  });

  it("reports missing RGB lightning capacity through the shared deposit validator", () => {
    const issue = validateDepositGeneration({
      network: "lightning",
      selectedAssetId: "rgb-asset-id",
      hasBtcReceiveAccount: true,
      enteredAmountRaw: 10,
      maxDepositAmount: 0,
      selectedAssetTicker: "USDT",
      formatMaxAmount: (rawAmount) => String(rawAmount),
      t: testT,
    });

    expect(issue).toEqual({
      title: "No channels available",
      description:
        "No Lightning channels found for USDT. Deposit on-chain or open a channel first.",
    });
  });

  it("builds RGB on-chain deposit generation plans with assignment and privacy state", () => {
    const plan = buildDepositGenerationPlan({
      network: "onchain",
      assetId: "rgb-asset-id",
      walletChoice: "RGB",
      arkSubMode: "ark",
      amountRaw: 42,
      usePrivacy: true,
      accounts: routeAccounts({
        RGB: true,
        SPARK: false,
        ARKADE: false,
      }),
    });

    expect(plan).toEqual({
      kind: "rgb-onchain",
      request: {
        assetId: "rgb-asset-id",
        witness: false,
        assignment: { type: "Fungible", value: 42 },
        durationSeconds: 86_400,
        minConfirmations: 3,
      },
      successDescription: "RGB address generated",
    });
  });

  it("carries the user's RGB invoice expiry into the plan and floors confirmations", () => {
    const plan = buildDepositGenerationPlan({
      network: "onchain",
      assetId: "rgb-asset-id",
      walletChoice: "RGB",
      arkSubMode: "ark",
      amountRaw: 0,
      usePrivacy: false,
      accounts: routeAccounts({
        RGB: true,
        SPARK: false,
        ARKADE: false,
      }),
      // A caller asking for fewer confirmations than the floor is clamped up.
      rgbOptions: { durationSeconds: 600, minConfirmations: 0 },
    });

    expect(plan).toEqual({
      kind: "rgb-onchain",
      request: {
        assetId: "rgb-asset-id",
        witness: true,
        assignment: undefined,
        durationSeconds: 600,
        minConfirmations: 1,
      },
      successDescription: "RGB address generated",
    });
  });

  it.each([
    [undefined, 3],
    [1, 1],
    [2, 2],
    [6, 6],
    [0, 1],
    [-1, 1],
    [NaN, 3],
    [Infinity, 3],
    [1.5, 3],
  ])("uses the requested confirmation count %s safely as %s", (requested, expected) => {
    const plan = buildDepositGenerationPlan({
      network: "onchain",
      assetId: "rgb-asset-id",
      walletChoice: "RGB",
      arkSubMode: "ark",
      amountRaw: 42,
      usePrivacy: true,
      accounts: routeAccounts({ RGB: true }),
      rgbOptions: { minConfirmations: requested },
    });
    expect(plan).toMatchObject({ kind: "rgb-onchain", request: { minConfirmations: expected } });
  });

  it("applies the chosen expiry to an RGB-over-Lightning receive", () => {
    const plan = buildDepositGenerationPlan({
      network: "lightning",
      assetId: "rgb-asset-id",
      walletChoice: "RGB",
      arkSubMode: "ark",
      amountRaw: 5,
      usePrivacy: false,
      accounts: routeAccounts({
        RGB: true,
        SPARK: false,
        ARKADE: false,
      }),
      rgbOptions: { durationSeconds: 600 },
    });

    expect(plan).toMatchObject({
      kind: "rgb-lightning",
      request: { expirySeconds: 600 },
    });
  });

  it("reports the RGB invoice expiry stamped by the backend", async () => {
    const bgApi = await import("@/lib/runtime/background-api-protocol");
    vi.spyOn(bgApi, "createRgbInvoice").mockResolvedValue({
      invoice: "rgb:invoice",
      recipient_id: "recipient-1",
      expiration_timestamp: 1_800_000_000,
    });

    const result = await executeDepositGenerationPlan({
      kind: "rgb-onchain",
      request: {
        assetId: "rgb-asset-id",
        witness: true,
        durationSeconds: 86_400,
        minConfirmations: 3,
      },
      successDescription: "RGB address generated",
    });

    expect(result).toMatchObject({
      value: "rgb:invoice",
      recipientId: "recipient-1",
      expiresAt: 1_800_000_000,
    });
  });

  // ── Per-account unified BTC receive ──

  it("executeAccountReceive generates BIP21 URI with on-chain + lightning for RGB", async () => {
    const bgApi = await import("@/lib/runtime/background-api-protocol");
    vi.spyOn(bgApi, "getReceiveAddress").mockResolvedValue({
      address: "bc1qtest123",
      format: "BTC_ADDRESS",
    });
    vi.spyOn(bgApi, "createInvoice").mockResolvedValue({
      invoice: "lnbc1testinvoice",
      paymentHash: "test-hash",
      expiresAt: 2_000_000_000,
    });
    vi.spyOn(bgApi, "lightningNwcGetStatus").mockResolvedValue({
      configured: true,
      connected: true,
      selectedConnected: true,
      selectedNode: "rln",
      selectionIssue: null,
      rlnConfigured: true,
      nwcConfigured: false,
      lndConfigured: false,
    });

    const result = await executeAccountReceive(
      "RGB",
      { RGB: true, SPARK: false, ARKADE: false, RGB_L1: false, BARK: false, LIQUID: false },
      1000,
    );

    expect(result.qrLabel).toBe("Bitcoin URI");
    expect(result.qrValue).toContain("bitcoin:bc1qtest123");
    expect(result.qrValue).toContain("lightning=lnbc1testinvoice");
    expect(result.addresses).toHaveLength(2);
    expect(result.addresses[0]).toEqual({
      label: "Bitcoin Address",
      value: "bc1qtest123",
      network: "onchain",
    });
    expect(result.addresses[1]).toEqual({
      label: "Lightning Invoice",
      value: "lnbc1testinvoice",
      network: "lightning",
      amountSats: 1000,
    });
    expect(result.lightningProtocol).toBe("RGB");

    vi.restoreAllMocks();
  });

  it("executeAccountReceive returns a Spark BIP21 URI while keeping the reusable Spark address visible", async () => {
    const bgApi = await import("@/lib/runtime/background-api-protocol");
    const createSparkInvoice = vi.spyOn(bgApi, "createSparkInvoice").mockResolvedValue({
      invoice: "spark1testinvoice",
      paymentHash: "test-hash",
      expiresAt: 2_000_000_000,
    });
    vi.spyOn(bgApi, "createInvoice").mockResolvedValue({
      invoice: "lnbc1sparkinvoice",
      paymentHash: "test-hash",
      expiresAt: 2_000_000_000,
    });
    vi.spyOn(bgApi, "getReceiveAddress").mockImplementation(async (assetId) => {
      if (assetId === "SPARK") {
        return { address: "spark1staticaddress", format: "SPARK_ADDRESS", asset: "BTC" } as any;
      }
      return { address: "bc1psparkbtc", format: "BTC_ADDRESS", asset: "BTC" } as any;
    });

    const result = await executeAccountReceive("SPARK", {
      RGB: false,
      SPARK: true,
      ARKADE: false,
      RGB_L1: false,
      BARK: false,
      LIQUID: false,
    });

    expect(createSparkInvoice).not.toHaveBeenCalled();
    expect(result.qrLabel).toBe("Bitcoin URI");
    expect(result.qrValue).toContain("bitcoin:bc1psparkbtc");
    expect(result.qrValue).toContain("lightning=lnbc1sparkinvoice");
    expect(result.qrValue).toContain("spark=spark1staticaddress");
    expect(result.addresses).toHaveLength(3);
    expect(result.addresses.map((a) => a.network)).toEqual(["spark", "lightning", "onchain"]);
    expect(result.addresses[0]).toEqual({
      label: "Spark Address",
      value: "spark1staticaddress",
      network: "spark",
    });
    expect(result.lightningProtocol).toBe("SPARK");

    vi.restoreAllMocks();
  });

  it("executeAccountReceive promotes Spark invoice for amount-bound SPARK receives", async () => {
    const bgApi = await import("@/lib/runtime/background-api-protocol");
    vi.spyOn(bgApi, "createSparkInvoice").mockResolvedValue({
      invoice: "spark1testinvoice",
      paymentHash: "test-hash",
      expiresAt: 2_000_000_000,
    });
    vi.spyOn(bgApi, "createInvoice").mockResolvedValue({
      invoice: "lnbc1sparkinvoice",
      paymentHash: "test-hash",
      expiresAt: 2_000_000_000,
    });
    vi.spyOn(bgApi, "getReceiveAddress").mockImplementation(async (assetId) => {
      if (assetId === "SPARK") {
        return { address: "spark1staticaddress", format: "SPARK_ADDRESS", asset: "BTC" } as any;
      }
      return { address: "bc1psparkbtc", format: "BTC_ADDRESS", asset: "BTC" } as any;
    });

    const result = await executeAccountReceive(
      "SPARK",
      { RGB: false, SPARK: true, ARKADE: false, RGB_L1: false, BARK: false, LIQUID: false },
      10_000,
    );

    expect(result.qrLabel).toBe("Bitcoin URI");
    expect(result.qrValue).toContain("bitcoin:bc1psparkbtc");
    expect(result.qrValue).toContain("lightning=lnbc1sparkinvoice");
    expect(result.qrValue).toContain("spark=spark1testinvoice");
    expect(result.qrValue).toContain("amount=0.0001");
    expect(result.addresses).toHaveLength(4);
    expect(result.addresses.map((a) => a.label)).toEqual([
      "Spark Address",
      "Spark Invoice",
      "Lightning Invoice → Spark",
      "Bitcoin Address",
    ]);

    vi.restoreAllMocks();
  });

  it("executeAccountReceive returns unified BIP21 URI for ARKADE with ark + boarding + corridor LN", async () => {
    const bgApi = await import("@/lib/runtime/background-api-protocol");
    vi.spyOn(bgApi, "getReceiveAddress").mockImplementation(async (assetId) => {
      if (assetId === "boarding") return { address: "bc1qboarding", format: "BTC_ADDRESS" };
      return { address: "ark1testaddr", format: "ARKADE_ADDRESS" };
    });
    vi.spyOn(bgApi, "quoteArkadeIntentsReceive").mockResolvedValue({
      rfqId: "rfq-receive-1",
      invoice: "lnbc1arkinvoice",
      payAmountSats: 25_000,
      expectedAmountSats: 24_750,
      invoiceExpiresAt: 9_999_999_999,
      paymentHash: "hash",
      amount: 25000,
      expiresAt: Date.now() + 3_600_000,
      description: "Intents swap into Arkade",
    } as any);

    // Amount > 0: the corridor cannot quote an
    // amountless invoice.
    const result = await executeAccountReceive(
      "ARKADE",
      { RGB: true, SPARK: false, ARKADE: true, RGB_L1: false, BARK: false, LIQUID: false },
      25000,
    );

    expect(result.qrLabel).toBe("Bitcoin URI");
    expect(result.qrValue).toContain("bitcoin:bc1qboarding");
    expect(result.qrValue).toContain("ark=ark1testaddr");
    expect(result.qrValue).toContain("lightning=lnbc1arkinvoice");
    expect(result.addresses).toHaveLength(3);
    expect(result.addresses.map((a) => a.network)).toEqual(["arkade", "onchain", "lightning"]);
    expect(result.addresses.find((a) => a.network === "lightning")?.label).toBe(
      "Lightning Invoice → Arkade",
    );
    // Corridor swaps don't expose a status-poll endpoint.
    expect(result.lightningProtocol).toBeUndefined();
    expect(result.lightningInvoice).toBeUndefined();

    vi.restoreAllMocks();
  });

  it("executeAccountReceive omits the Lightning leg for ARKADE when amount is 0", async () => {
    const bgApi = await import("@/lib/runtime/background-api-protocol");
    vi.spyOn(bgApi, "getReceiveAddress").mockImplementation(async (assetId) => {
      if (assetId === "boarding") return { address: "bc1qboarding", format: "BTC_ADDRESS" };
      return { address: "ark1testaddr", format: "ARKADE_ADDRESS" };
    });
    const arkadeLnSpy = vi.spyOn(bgApi, "quoteArkadeIntentsReceive");

    const result = await executeAccountReceive("ARKADE", {
      RGB: true,
      SPARK: false,
      ARKADE: true,
      RGB_L1: false,
      BARK: false,
      LIQUID: false,
    });

    expect(arkadeLnSpy).not.toHaveBeenCalled();
    expect(result.addresses.map((a) => a.network)).toEqual(["arkade", "onchain"]);

    vi.restoreAllMocks();
  });

  it("regenerateAccountLightning only updates lightning invoice and rebuilds QR", async () => {
    const bgApi = await import("@/lib/runtime/background-api-protocol");
    vi.spyOn(bgApi, "createInvoice").mockResolvedValue({
      invoice: "lnbc1newinvoice",
      paymentHash: "test-hash",
      expiresAt: 2_000_000_000,
    });

    const current = {
      qrValue: "bitcoin:bc1qtest?lightning=lnbc1old",
      qrLabel: "Bitcoin URI" as const,
      addresses: [
        { label: "Bitcoin Address", value: "bc1qtest", network: "onchain" as const },
        { label: "Lightning Invoice", value: "lnbc1old", network: "lightning" as const },
      ],
      lightningProtocol: "RGB" as const,
      lightningInvoice: "lnbc1old",
    };

    const updated = await regenerateAccountLightning(
      current,
      "RGB",
      { RGB: true, SPARK: false, ARKADE: false, RGB_L1: false, BARK: false, LIQUID: false },
      5000,
    );

    expect(updated.qrValue).toContain("lightning=lnbc1newinvoice");
    expect(updated.qrValue).toContain("bitcoin:bc1qtest");
    expect(updated.addresses.find((a) => a.network === "lightning")?.value).toBe("lnbc1newinvoice");
    expect(updated.addresses.find((a) => a.network === "onchain")?.value).toBe("bc1qtest");

    vi.restoreAllMocks();
  });

  it("routes new Spark and Arkade asset deposits through their BTC receive plans", () => {
    const sparkPlan = buildDepositGenerationPlan({
      network: "spark",
      assetId: "new:SPARK",
      walletChoice: "SPARK",
      arkSubMode: "ark",
      amountRaw: 0,
      usePrivacy: false,
      accounts: routeAccounts({
        RGB: true,
        SPARK: true,
        ARKADE: false,
      }),
    });

    const arkadePlan = buildDepositGenerationPlan({
      network: "arkade",
      assetId: "new:ARKADE",
      walletChoice: "RGB",
      arkSubMode: "boarding",
      amountRaw: 0,
      usePrivacy: false,
      accounts: routeAccounts({
        RGB: true,
        SPARK: false,
        ARKADE: true,
      }),
    });

    expect(sparkPlan).toEqual({
      kind: "btc",
      request: {
        kind: "address",
        protocol: "SPARK",
        assetId: "SPARK",
        successDescription: "Spark address ready",
      },
    });

    expect(arkadePlan).toEqual({
      kind: "btc",
      request: {
        kind: "address",
        protocol: "ARKADE",
        assetId: undefined,
        bip21LightningProtocol: "RGB",
        successDescription: "Arkade address ready",
      },
    });
  });

  it("uses a plain Spark address for token deposits even when an amount is entered", () => {
    const plan = buildDepositGenerationPlan({
      network: "spark",
      assetId: "btkn1testusdb",
      walletChoice: "SPARK",
      arkSubMode: "ark",
      amountRaw: 5_000_000,
      usePrivacy: false,
      accounts: routeAccounts({
        RGB: false,
        SPARK: true,
        ARKADE: false,
      }),
    });

    expect(plan).toEqual({
      kind: "btc",
      request: {
        kind: "address",
        protocol: "SPARK",
        assetId: "SPARK",
        successDescription: "Spark address ready",
      },
    });
  });
});
