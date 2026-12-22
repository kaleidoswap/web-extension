import { describe, expect, it } from "vitest";
import {
  hasSchema,
  MessageSchemas,
  validateBackgroundPayload,
  validatePayload,
} from "@/protocols/types/messages-schema";
import { isBackgroundAction } from "@/protocols/types/messages";
import { requiresExtensionInternalSender } from "@/background/sender-guards";

describe("messages-schema", () => {
  it("registers strict internal-only Lightning NWC actions", () => {
    const connectAction = "LIGHTNING_NWC_CONNECT";
    const disconnectAction = "LIGHTNING_NWC_DISCONNECT";
    const statusAction = "LIGHTNING_NWC_STATUS";
    const selectAction = "LIGHTNING_NWC_SELECT_NODE";
    const lndConnectAction = "LIGHTNING_LND_CONNECT";
    const lndDisconnectAction = "LIGHTNING_LND_DISCONNECT";

    expect(isBackgroundAction(connectAction)).toBe(true);
    expect(isBackgroundAction(disconnectAction)).toBe(true);
    expect(isBackgroundAction(statusAction)).toBe(true);
    expect(isBackgroundAction(selectAction)).toBe(true);
    expect(isBackgroundAction(lndConnectAction)).toBe(true);
    expect(isBackgroundAction(lndDisconnectAction)).toBe(true);
    expect(requiresExtensionInternalSender(connectAction)).toBe(true);
    expect(requiresExtensionInternalSender(lndConnectAction)).toBe(true);

    expect(
      validateBackgroundPayload(connectAction as never, {
        connectionUri: "nostr+walletconnect://credential",
        leakIntoHandler: "must be stripped",
      }),
    ).toEqual({ connectionUri: "nostr+walletconnect://credential" });
    expect(validateBackgroundPayload(disconnectAction as never, { extra: true })).toEqual({});
    expect(validateBackgroundPayload(statusAction as never, { extra: true })).toEqual({});
    expect(
      validateBackgroundPayload(lndConnectAction as never, {
        baseUrl: "https://lnd.example:8080",
        macaroon: "aa".repeat(32),
        extra: true,
      }),
    ).toEqual({
      baseUrl: "https://lnd.example:8080",
      macaroon: "aa".repeat(32),
    });
    expect(validateBackgroundPayload(lndDisconnectAction as never, { extra: true })).toEqual({});
    expect(validateBackgroundPayload(selectAction as never, { node: "lnd", extra: true })).toEqual({
      node: "lnd",
    });
    expect(() => validateBackgroundPayload(selectAction as never, { node: "both" })).toThrow(
      /node/,
    );
    expect(() => validateBackgroundPayload(connectAction as never, {})).toThrow(/connectionUri/);
    expect(() => validateBackgroundPayload(lndConnectAction as never, {})).toThrow(/baseUrl/);
  });

  it("validates exact Lightning operation envelopes and safe amount boundaries", () => {
    const actions = [
      "LIGHTNING_NWC_GET_BALANCE",
      "LIGHTNING_NWC_CREATE_INVOICE",
      "LIGHTNING_NWC_PAY_INVOICE",
      "LIGHTNING_NWC_LOOKUP_INVOICE",
      "LIGHTNING_NWC_LOOKUP_PAYMENT",
      "LIGHTNING_NWC_LIST_HISTORY",
    ] as const;
    for (const action of actions) {
      expect(isBackgroundAction(action)).toBe(true);
      expect(requiresExtensionInternalSender(action)).toBe(true);
    }

    expect(
      validateBackgroundPayload("LIGHTNING_NWC_GET_BALANCE" as never, {
        ignored: "strip",
      }),
    ).toEqual({});
    expect(
      validateBackgroundPayload("LIGHTNING_NWC_CREATE_INVOICE" as never, {
        amountSats: 21,
        description: "deposit",
        expirySeconds: 600,
        requestId: "invoice-1",
        ignored: "strip",
      }),
    ).toEqual({
      amountSats: 21,
      description: "deposit",
      expirySeconds: 600,
      requestId: "invoice-1",
    });
    expect(
      validateBackgroundPayload("LIGHTNING_NWC_PAY_INVOICE" as never, {
        bolt11: "lnbcrt1fixture",
        amountSats: 21,
        requestId: "payment-1",
        ignored: "strip",
      }),
    ).toEqual({ bolt11: "lnbcrt1fixture", amountSats: 21, requestId: "payment-1" });

    const maxSafeSats = Math.floor(Number.MAX_SAFE_INTEGER / 1000);
    for (const amountSats of [0, -1, 1.5, maxSafeSats + 1]) {
      expect(() =>
        validateBackgroundPayload("LIGHTNING_NWC_CREATE_INVOICE" as never, {
          amountSats,
          requestId: "invoice-bad",
        }),
      ).toThrow(/amountSats/);
      expect(() =>
        validateBackgroundPayload("LIGHTNING_NWC_PAY_INVOICE" as never, {
          bolt11: "lnbcrt1fixture",
          amountSats,
          requestId: "payment-bad",
        }),
      ).toThrow(/amountSats/);
    }

    const paymentHash = "ab".repeat(32);
    expect(
      validateBackgroundPayload("LIGHTNING_NWC_LOOKUP_INVOICE" as never, {
        paymentHash: paymentHash.toUpperCase(),
        ignored: true,
      }),
    ).toEqual({ paymentHash: paymentHash.toUpperCase() });
    expect(
      validateBackgroundPayload("LIGHTNING_NWC_LOOKUP_PAYMENT" as never, {
        paymentHash,
      }),
    ).toEqual({ paymentHash });
    expect(() =>
      validateBackgroundPayload("LIGHTNING_NWC_LOOKUP_PAYMENT" as never, {
        paymentHash: "not-a-hash",
      }),
    ).toThrow(/paymentHash/);

    expect(
      validateBackgroundPayload("LIGHTNING_NWC_LIST_HISTORY" as never, {
        limit: 50,
        offset: 0,
        ignored: true,
      }),
    ).toEqual({ limit: 50, offset: 0 });
    for (const limit of [0, 51, 1.5]) {
      expect(() =>
        validateBackgroundPayload("LIGHTNING_NWC_LIST_HISTORY" as never, { limit }),
      ).toThrow(/limit/);
    }
  });

  describe("hasSchema", () => {
    it("returns true for actions registered in MessageSchemas", () => {
      expect(hasSchema("WALLET_UNLOCK")).toBe(true);
      expect(hasSchema("CONNECT_PROTOCOL")).toBe(true);
      expect(hasSchema("BACKUP_RGB_NODE_FILE")).toBe(true);
    });

    it("returns false for unknown actions and ambient Object properties", () => {
      expect(hasSchema("KEEP_ALIVE")).toBe(false);
      expect(hasSchema("PING")).toBe(false);
      // Guard against prototype pollution lookups — Object.prototype has
      // `toString` etc. which would otherwise hit the `in` operator.
      expect(hasSchema("toString")).toBe(false);
      expect(hasSchema("__proto__")).toBe(false);
    });
  });

  describe("validatePayload", () => {
    it("accepts every payout account a USDT-RGB submarine can name", () => {
      for (const destinationAccount of ["ARKADE", "RGB_L1", "RGB_LN", "SPARK", "EXTERNAL_LN"]) {
        expect(() =>
          validatePayload(
            "MAKER_V2_QUOTE_SUBMARINE" as never,
            {
              from: "USDT-RGB",
              to: "BTC",
              invoice: "lntbs1",
              destinationAccount,
            } as never,
          ),
        ).not.toThrow();
      }
      expect(() =>
        validatePayload(
          "MAKER_V2_QUOTE_SUBMARINE" as never,
          {
            from: "USDT-RGB",
            to: "BTC",
            invoice: "lntbs1",
            destinationAccount: "LIQUID",
          } as never,
        ),
      ).toThrow(/destinationAccount/);
    });

    it("returns the parsed payload on success", () => {
      const out = validatePayload("WALLET_UNLOCK", { password: "hunter2" });
      expect(out).toEqual({ password: "hunter2" });
    });

    it("strips unknown fields on strict schemas", () => {
      const out = validatePayload("DISCONNECT_PROTOCOL", {
        protocol: "SPARK",
        // attacker-controlled extra field — must not be forwarded
        adminOverride: true,
      } as unknown);
      expect(out).toEqual({ protocol: "SPARK" });
      expect((out as Record<string, unknown>).adminOverride).toBeUndefined();
    });

    it("keeps protocol-specific extras on CONNECT_PROTOCOL via passthrough", () => {
      // The CONNECT_PROTOCOL config is intentionally permissive so adapter-
      // specific fields (nodeUrl, jwt, arkServerUrl, mnemonic, …) survive.
      const out = validatePayload("CONNECT_PROTOCOL", {
        protocol: "RGB",
        config: {
          protocol: "RGB",
          network: "regtest",
          nodeUrl: "http://localhost:3001",
          makerUrl: "http://localhost:8080",
        },
      });
      expect(out.config).toMatchObject({
        protocol: "RGB",
        network: "regtest",
        nodeUrl: "http://localhost:3001",
        makerUrl: "http://localhost:8080",
      });

      expect(
        validatePayload("CONNECT_PROTOCOL", {
          protocol: "RGB_LN",
          config: { protocol: "RGB_LN", switchExternalNode: true },
        }).config,
      ).toMatchObject({ switchExternalNode: true });
      expect(() =>
        validatePayload("CONNECT_PROTOCOL", {
          protocol: "RGB_LN",
          config: { protocol: "RGB_LN", switchExternalNode: "yes" },
        }),
      ).toThrow(/switchExternalNode/);
    });

    it("rejects missing required fields with a field-path message", () => {
      expect(() => validatePayload("WALLET_UNLOCK", {})).toThrow(
        /Invalid payload for WALLET_UNLOCK: password:/,
      );
    });

    it("rejects empty strings where min(1) is required", () => {
      expect(() => validatePayload("WALLET_UNLOCK", { password: "" })).toThrow(/password/);
      expect(() => validatePayload("INVOICE_STATUS", { invoice: "" })).toThrow(/invoice/);
    });

    it("rejects wrong types", () => {
      expect(() => validatePayload("WALLET_UNLOCK", { password: 12345 } as unknown)).toThrow(
        /password/,
      );
      expect(() =>
        validatePayload("DISCONNECT_PROTOCOL", { protocol: "ETHEREUM" } as unknown),
      ).toThrow(/protocol/);
    });

    it("rejects nullish or non-object payloads", () => {
      expect(() => validatePayload("WALLET_UNLOCK", null)).toThrow();
      expect(() => validatePayload("WALLET_UNLOCK", undefined)).toThrow();
      expect(() => validatePayload("WALLET_UNLOCK", "password")).toThrow();
    });

    it("accepts the distinct RGB-L1 Mutinynet network for connect, never for an in-place update", () => {
      for (const network of ["mutinynet", "signet"]) {
        expect(
          validatePayload("CONNECT_PROTOCOL", {
            protocol: "RGB_L1",
            config: { protocol: "RGB_L1", network },
          }).config,
        ).toMatchObject({ network });
        // RGB-L1 reconnects with a full config from its own settings; the
        // in-place update has no branch for it.
        expect(() =>
          validatePayload("UPDATE_PROTOCOL_NETWORK", { protocol: "RGB_L1", network }),
        ).toThrow(/protocol/);
      }
      expect(() =>
        validatePayload("CONNECT_PROTOCOL", {
          protocol: "SPARK",
          config: { protocol: "SPARK", network: "mutinynet" },
        }),
      ).toThrow(/network/);
      expect(() =>
        validatePayload("UPDATE_PROTOCOL_NETWORK", {
          protocol: "SPARK",
          network: "mutinynet",
        }),
      ).toThrow(/network/);
    });

    it("requires the quoted invoice's payment hash to fund a maker-v2 swap", () => {
      expect(
        validatePayload("MAKER_V2_FUND_SUBMARINE", { id: "swap-1", paymentHash: "ab".repeat(32) }),
      ).toEqual({ id: "swap-1", paymentHash: "ab".repeat(32) });
      expect(() => validatePayload("MAKER_V2_FUND_SUBMARINE", { id: "swap-1" })).toThrow(
        /paymentHash/,
      );
      expect(() =>
        validatePayload("MAKER_V2_FUND_SUBMARINE", { id: "swap-1", paymentHash: "nope" }),
      ).toThrow(/paymentHash/);
    });

    it("validates UPDATE_PROTOCOL_NETWORK enum surfaces", () => {
      expect(
        validatePayload("UPDATE_PROTOCOL_NETWORK", {
          protocol: "SPARK",
          network: "regtest",
        }),
      ).toEqual({ protocol: "SPARK", network: "regtest" });
      for (const protocol of ["RGB", "RGB_LN", "ARKADE"]) {
        expect(validatePayload("UPDATE_PROTOCOL_NETWORK", { protocol, network: "signet" })).toEqual(
          { protocol, network: "signet" },
        );
      }
      // Accounts that reconnect with a full config from their own settings.
      for (const protocol of ["LIQUID", "BARK", "RGB_L1"]) {
        expect(() =>
          validatePayload("UPDATE_PROTOCOL_NETWORK", { protocol, network: "testnet" }),
        ).toThrow(/protocol/);
      }

      expect(() =>
        validatePayload("UPDATE_PROTOCOL_NETWORK", {
          protocol: "BTC",
          network: "regtest",
        } as unknown),
      ).toThrow(/protocol/);

      expect(() =>
        validatePayload("UPDATE_PROTOCOL_NETWORK", {
          protocol: "SPARK",
          network: "liquid",
        } as unknown),
      ).toThrow(/network/);
    });

    it("validates UPDATE_ARKADE_LIFECYCLE_SETTINGS numeric bounds", () => {
      expect(() =>
        validatePayload("UPDATE_ARKADE_LIFECYCLE_SETTINGS", {
          delegationEnabled: true,
          delegatorUrl: "https://delegator.example",
          vtxoThresholdSeconds: -1,
        }),
      ).toThrow(/vtxoThresholdSeconds/);

      expect(() =>
        validatePayload("UPDATE_ARKADE_LIFECYCLE_SETTINGS", {
          delegationEnabled: "yes",
          delegatorUrl: "https://delegator.example",
          vtxoThresholdSeconds: 60,
        } as unknown),
      ).toThrow(/delegationEnabled/);
    });

    describe("funds-moving sends", () => {
      it("SEND_BTC requires address and a positive amountSat", () => {
        expect(
          validatePayload("SEND_BTC", {
            address: "bc1qexample",
            amountSat: 50_000,
          }),
        ).toMatchObject({ address: "bc1qexample", amountSat: 50_000 });

        expect(() => validatePayload("SEND_BTC", { address: "", amountSat: 50_000 })).toThrow(
          /address/,
        );

        expect(() => validatePayload("SEND_BTC", { address: "bc1qexample", amountSat: 0 })).toThrow(
          /amountSat/,
        );

        expect(() =>
          validatePayload("SEND_BTC", {
            address: "bc1qexample",
            amountSat: -1,
          }),
        ).toThrow(/amountSat/);
      });

      it("SEND_BTC passes optional feeRate and protocol through", () => {
        const out = validatePayload("SEND_BTC", {
          address: "bc1qexample",
          amountSat: 1000,
          feeRate: 12,
          protocol: "SPARK",
        });
        expect(out).toMatchObject({ feeRate: 12, protocol: "SPARK" });
      });

      it("SEND_BTC rejects an unknown protocol", () => {
        expect(() =>
          validatePayload("SEND_BTC", {
            address: "bc1qexample",
            amountSat: 1000,
            protocol: "ETHEREUM",
          } as unknown),
        ).toThrow(/protocol/);
      });

      it("SEND_BTC preserves adapter-specific fields via looseObject", () => {
        // The handler reads { address, amountSat, feeRate, protocol } directly;
        // extra fields are forwarded but not stripped. Lock in the passthrough.
        const out = validatePayload("SEND_BTC", {
          address: "bc1qexample",
          amountSat: 1000,
          replaceableByFee: true,
        } as unknown);
        expect((out as Record<string, unknown>).replaceableByFee).toBe(true);
      });

      it("SEND_ASSET requires assetId, recipientId, and an amount source", () => {
        expect(
          validatePayload("SEND_ASSET", {
            assetId: "rgb:asset-1",
            amount: 100,
            recipientId: "rgb:utxob:abc/RGB20",
          }),
        ).toMatchObject({
          assetId: "rgb:asset-1",
          amount: 100,
          recipientId: "rgb:utxob:abc/RGB20",
        });

        expect(() =>
          validatePayload("SEND_ASSET", {
            assetId: "",
            amount: 1,
            recipientId: "x",
          }),
        ).toThrow(/assetId/);
        expect(() =>
          validatePayload("SEND_ASSET", {
            assetId: "a",
            amount: 0,
            recipientId: "x",
          }),
        ).toThrow(/amount/);
        expect(() =>
          validatePayload("SEND_ASSET", {
            assetId: "a",
            amount: 1,
            recipientId: "",
          }),
        ).toThrow(/recipientId/);

        expect(
          validatePayload("SEND_ASSET", {
            assetId: "rgb:asset-1",
            recipientId: "rgb:utxob:abc/RGB20",
            assignment: { type: "Fungible", value: 100 },
          }),
        ).toMatchObject({ assignment: { value: 100 } });

        expect(() =>
          validatePayload("SEND_ASSET", {
            assetId: "rgb:asset-1",
            recipientId: "rgb:utxob:abc/RGB20",
          }),
        ).toThrow(/amount/);

        expect(() =>
          validatePayload("SEND_ASSET", {
            assetId: "rgb:asset-1",
            amount: 100,
            recipientId: "rgb:utxob:abc/RGB20",
            assignment: { value: 200 },
          }),
        ).toThrow(/match/);
      });

      it("SEND_ASSET keeps optional fields optional and passes them through", () => {
        const out = validatePayload("SEND_ASSET", {
          assetId: "rgb:asset-1",
          amount: 100,
          recipientId: "rgb:utxob:abc/RGB20",
          transportEndpoints: ["https://endpoint.example"],
          feeRate: 5,
          donation: false,
          assignment: { kind: "fungible" },
          witnessData: { foo: "bar" },
        });
        expect(out.transportEndpoints).toEqual(["https://endpoint.example"]);
        expect(out.feeRate).toBe(5);
        expect(out.donation).toBe(false);
        expect(out.assignment).toEqual({ kind: "fungible" });
        expect(out.witnessData).toEqual({ foo: "bar" });
      });

      it("SEND_PAYMENT requires non-empty invoice; amount + protocol optional", () => {
        expect(validatePayload("SEND_PAYMENT", { invoice: "lnbc1...example" })).toMatchObject({
          invoice: "lnbc1...example",
        });

        expect(() => validatePayload("SEND_PAYMENT", { invoice: "" })).toThrow(/invoice/);

        expect(
          validatePayload("SEND_PAYMENT", {
            invoice: "lnbc1...example",
            amount: 1000,
            protocol: "RGB",
          }),
        ).toMatchObject({ amount: 1000, protocol: "RGB" });
      });

      it("GET_PAYMENT_STATUS requires non-empty paymentHash", () => {
        expect(validatePayload("GET_PAYMENT_STATUS", { paymentHash: "abc123" })).toMatchObject({
          paymentHash: "abc123",
        });
        expect(() => validatePayload("GET_PAYMENT_STATUS", { paymentHash: "" })).toThrow(
          /paymentHash/,
        );
      });
    });

    describe("invoice creation", () => {
      it("CREATE_INVOICE allows a completely empty payload (BTC zero-amount)", () => {
        expect(validatePayload("CREATE_INVOICE", {})).toEqual({});
      });

      it("CREATE_INVOICE preserves all documented optional fields", () => {
        const payload = {
          amount: 1000,
          asset: "btc",
          assetAmount: 1000,
          description: "coffee",
          expirySeconds: 3600,
          protocol: "RGB" as const,
        };
        expect(validatePayload("CREATE_INVOICE", payload)).toEqual(payload);
      });

      it("CREATE_INVOICE passes adapter-specific fields through (looseObject)", () => {
        const out = validatePayload("CREATE_INVOICE", {
          amount: 100,
          customSparkField: "preserved",
        } as unknown);
        expect((out as Record<string, unknown>).customSparkField).toBe("preserved");
      });

      it("CREATE_SPARK_INVOICE / CREATE_RGB_INVOICE_INTERNAL pass through", () => {
        // Protocol-specific shapes — the schema is intentionally just a
        // permissive object so adapters retain full control.
        for (const action of ["CREATE_SPARK_INVOICE", "CREATE_RGB_INVOICE_INTERNAL"] as const) {
          const out = validatePayload(action, {
            arbitrary: true,
            nested: { value: 1 },
          } as unknown);
          expect(out).toEqual({ arbitrary: true, nested: { value: 1 } });
        }
      });

      it("the CREATE_* schemas reject non-object payloads", () => {
        expect(() =>
          validatePayload("CREATE_SPARK_INVOICE", "string-payload" as unknown),
        ).toThrow();
        expect(() => validatePayload("CREATE_RGB_INVOICE_INTERNAL", null)).toThrow();
      });
    });

    describe("listing operations", () => {
      it("LIST_TRANSACTIONS accepts empty payload and full filter", () => {
        expect(validatePayload("LIST_TRANSACTIONS", {})).toEqual({});
        expect(
          validatePayload("LIST_TRANSACTIONS", {
            filter: {
              asset: "btc",
              fromTimestamp: 1_700_000_000_000,
              limit: 50,
              offset: 0,
            },
            protocol: "SPARK",
          }),
        ).toMatchObject({
          filter: { asset: "btc", limit: 50, offset: 0 },
          protocol: "SPARK",
        });
      });

      it("LIST_TRANSACTIONS rejects negative limit / non-integer offset", () => {
        expect(() => validatePayload("LIST_TRANSACTIONS", { filter: { limit: -1 } })).toThrow(
          /limit/,
        );
        expect(() => validatePayload("LIST_TRANSACTIONS", { filter: { offset: 1.5 } })).toThrow(
          /offset/,
        );
      });

      it("LIST_ALL_TRANSACTIONS allows omitted filter and ignores its shape", () => {
        expect(validatePayload("LIST_ALL_TRANSACTIONS", {})).toEqual({});
        expect(
          validatePayload("LIST_ALL_TRANSACTIONS", {
            filter: { anything: true },
          }),
        ).toMatchObject({ filter: { anything: true } });
      });

      it("LIST_TRANSFERS treats assetId as optional", () => {
        expect(validatePayload("LIST_TRANSFERS", {})).toEqual({});
        expect(validatePayload("LIST_TRANSFERS", { assetId: "btc" })).toEqual({ assetId: "btc" });
      });
    });

    describe("receive address lookup", () => {
      it("GET_RECEIVE_ADDRESS accepts empty / asset-scoped / protocol-scoped", () => {
        expect(validatePayload("GET_RECEIVE_ADDRESS", {})).toEqual({});
        expect(validatePayload("GET_RECEIVE_ADDRESS", { assetId: "btc" })).toEqual({
          assetId: "btc",
        });
        expect(
          validatePayload("GET_RECEIVE_ADDRESS", {
            assetId: "rgb:foo",
            protocol: "RGB",
          }),
        ).toEqual({ assetId: "rgb:foo", protocol: "RGB" });
      });

      it("GET_RECEIVE_ADDRESS rejects an unknown protocol", () => {
        expect(() =>
          validatePayload("GET_RECEIVE_ADDRESS", {
            protocol: "BSV",
          } as unknown),
        ).toThrow(/protocol/);
      });
    });

    describe("swaps", () => {
      it("GET_SWAP_QUOTE requires fromAsset and toAsset", () => {
        expect(
          validatePayload("GET_SWAP_QUOTE", { fromAsset: "btc", toAsset: "rgb:foo" }),
        ).toMatchObject({ fromAsset: "btc", toAsset: "rgb:foo" });
        expect(() => validatePayload("GET_SWAP_QUOTE", { toAsset: "rgb:foo" } as unknown)).toThrow(
          /fromAsset/,
        );
        expect(() => validatePayload("GET_SWAP_QUOTE", { fromAsset: "" } as unknown)).toThrow(
          /fromAsset/,
        );
      });

      it("GET_SWAP_QUOTE accepts either fromAmount or toAmount", () => {
        expect(
          validatePayload("GET_SWAP_QUOTE", {
            fromAsset: "btc",
            toAsset: "rgb:foo",
            fromAmount: 1000,
          }),
        ).toMatchObject({ fromAmount: 1000 });
        expect(
          validatePayload("GET_SWAP_QUOTE", {
            fromAsset: "btc",
            toAsset: "rgb:foo",
            toAmount: 500,
          }),
        ).toMatchObject({ toAmount: 500 });
      });

      it("EXECUTE_SWAP requires a quote object", () => {
        expect(validatePayload("EXECUTE_SWAP", { quote: { id: "swap-1" } })).toMatchObject({
          quote: { id: "swap-1" },
        });
        expect(() => validatePayload("EXECUTE_SWAP", {})).toThrow(/quote/);
      });

      it("GET_SWAP_STATUS requires non-empty swapId", () => {
        expect(validatePayload("GET_SWAP_STATUS", { swapId: "swap-1" })).toMatchObject({
          swapId: "swap-1",
        });
        expect(() => validatePayload("GET_SWAP_STATUS", { swapId: "" })).toThrow(/swapId/);
      });
    });

    describe("node info / balance / channel queries", () => {
      it("GET_NODE_INFO is empty-payload friendly", () => {
        expect(validatePayload("GET_NODE_INFO", {})).toEqual({});
        expect(validatePayload("GET_NODE_INFO", { protocol: "RGB" })).toEqual({ protocol: "RGB" });
      });

      it("GET_NODE_INFO strips unknown fields (strict schema)", () => {
        const out = validatePayload("GET_NODE_INFO", {
          protocol: "SPARK",
          unknownField: "should be dropped",
        } as unknown);
        expect(out).toEqual({ protocol: "SPARK" });
      });

      it("GET_ASSET_BALANCE requires assetId, protocol optional", () => {
        expect(validatePayload("GET_ASSET_BALANCE", { assetId: "btc" })).toEqual({
          assetId: "btc",
        });
        expect(
          validatePayload("GET_ASSET_BALANCE", {
            assetId: "rgb:foo",
            protocol: "RGB",
          }),
        ).toEqual({ assetId: "rgb:foo", protocol: "RGB" });
        expect(() => validatePayload("GET_ASSET_BALANCE", { assetId: "" })).toThrow(/assetId/);
        expect(() => validatePayload("GET_ASSET_BALANCE", {})).toThrow(/assetId/);
      });

      it("GET_ONCHAIN_BALANCE / LIST_CHANNELS / LIST_NODE_ASSETS / LIST_NODE_PAYMENTS / LIST_NODE_SWAPS accept empty / protocol-scoped, reject unknown protocol", () => {
        for (const action of [
          "GET_ONCHAIN_BALANCE",
          "LIST_CHANNELS",
          "LIST_NODE_ASSETS",
          "LIST_NODE_PAYMENTS",
          "LIST_NODE_SWAPS",
        ] as const) {
          expect(validatePayload(action, {})).toEqual({});
          expect(validatePayload(action, { protocol: "SPARK" })).toEqual({
            protocol: "SPARK",
          });
          expect(() => validatePayload(action, { protocol: "XRP" } as unknown)).toThrow(/protocol/);
        }
      });

      it("LIST_NODE_TRANSACTIONS passes protocol-specific filter knobs through (looseObject)", () => {
        const out = validatePayload("LIST_NODE_TRANSACTIONS", {
          protocol: "RGB",
          limit: 50,
          page: 2,
          customField: "preserved",
        } as unknown);
        expect((out as Record<string, unknown>).protocol).toBe("RGB");
        expect((out as Record<string, unknown>).limit).toBe(50);
        expect((out as Record<string, unknown>).customField).toBe("preserved");
      });

      it("LIST_NODE_TRANSFERS is a pure passthrough", () => {
        const out = validatePayload("LIST_NODE_TRANSFERS", {
          anything: true,
          nested: { goes: "through" },
        } as unknown);
        expect(out).toEqual({ anything: true, nested: { goes: "through" } });
      });
    });

    describe("fiat prices", () => {
      it("GET_BTC_PRICE accepts empty / currency override", () => {
        expect(validatePayload("GET_BTC_PRICE", {})).toEqual({});
        expect(validatePayload("GET_BTC_PRICE", { currency: "EUR" })).toEqual({
          currency: "EUR",
        });
      });

      it("GET_BTC_PRICE rejects empty/one-char currency strings", () => {
        // Empty string is the classic frontend bug — uninitialized state
        // serialized as "". Anchor on min(2) so it surfaces as a validation
        // error instead of cascading into the price service.
        expect(() => validatePayload("GET_BTC_PRICE", { currency: "" })).toThrow(/currency/);
        expect(() => validatePayload("GET_BTC_PRICE", { currency: "X" })).toThrow(/currency/);
      });

      it("GET_BTC_PRICE_MULTI accepts empty / array of currencies", () => {
        expect(validatePayload("GET_BTC_PRICE_MULTI", {})).toEqual({});
        expect(
          validatePayload("GET_BTC_PRICE_MULTI", {
            currencies: ["EUR", "GBP", "JPY"],
          }),
        ).toEqual({ currencies: ["EUR", "GBP", "JPY"] });
      });

      it("GET_BTC_PRICE_MULTI rejects an array containing an empty / one-char string", () => {
        expect(() => validatePayload("GET_BTC_PRICE_MULTI", { currencies: ["USD", ""] })).toThrow(
          /currencies/,
        );
        expect(() => validatePayload("GET_BTC_PRICE_MULTI", { currencies: ["X"] })).toThrow(
          /currencies/,
        );
      });

      it("GET_BTC_PRICE_MULTI rejects non-array currencies field", () => {
        expect(() =>
          validatePayload("GET_BTC_PRICE_MULTI", {
            currencies: "USD",
          } as unknown),
        ).toThrow(/currencies/);
      });
    });

    describe("Orchestra cross-chain swaps", () => {
      const baseQuote = {
        sourceChain: "ethereum",
        sourceAsset: "USDT",
        destinationChain: "spark",
        destinationAsset: "USDB",
        amount: "1000",
      };

      it("ORCHESTRA_GET_ESTIMATE requires all five identifier fields", () => {
        expect(validatePayload("ORCHESTRA_GET_ESTIMATE", baseQuote)).toMatchObject(baseQuote);

        for (const missing of [
          "sourceChain",
          "sourceAsset",
          "destinationChain",
          "destinationAsset",
          "amount",
        ] as const) {
          const partial: Record<string, string> = { ...baseQuote };
          delete partial[missing];
          expect(() => validatePayload("ORCHESTRA_GET_ESTIMATE", partial)).toThrow(
            new RegExp(missing),
          );
        }
      });

      it("ORCHESTRA_GET_ESTIMATE rejects empty string identifiers", () => {
        expect(() =>
          validatePayload("ORCHESTRA_GET_ESTIMATE", {
            ...baseQuote,
            amount: "",
          }),
        ).toThrow(/amount/);
      });

      it("ORCHESTRA_GET_ESTIMATE passes unknown extras through (looseObject)", () => {
        const out = validatePayload("ORCHESTRA_GET_ESTIMATE", {
          ...baseQuote,
          venueHint: "flashnet",
        } as unknown);
        expect((out as Record<string, unknown>).venueHint).toBe("flashnet");
      });

      it("ORCHESTRA_CREATE_QUOTE requires recipientAddress on top of GET_ESTIMATE fields", () => {
        expect(
          validatePayload("ORCHESTRA_CREATE_QUOTE", {
            ...baseQuote,
            recipientAddress: "sp1qexample",
          }),
        ).toMatchObject({ recipientAddress: "sp1qexample" });

        expect(() => validatePayload("ORCHESTRA_CREATE_QUOTE", baseQuote as unknown)).toThrow(
          /recipientAddress/,
        );

        expect(() =>
          validatePayload("ORCHESTRA_CREATE_QUOTE", {
            ...baseQuote,
            recipientAddress: "",
          }),
        ).toThrow(/recipientAddress/);
      });

      it("ORCHESTRA_CREATE_QUOTE accepts non-negative slippageBps", () => {
        expect(
          validatePayload("ORCHESTRA_CREATE_QUOTE", {
            ...baseQuote,
            recipientAddress: "sp1qexample",
            slippageBps: 50,
          }),
        ).toMatchObject({ slippageBps: 50 });

        expect(
          validatePayload("ORCHESTRA_CREATE_QUOTE", {
            ...baseQuote,
            recipientAddress: "sp1qexample",
            slippageBps: 0,
          }),
        ).toMatchObject({ slippageBps: 0 });

        expect(() =>
          validatePayload("ORCHESTRA_CREATE_QUOTE", {
            ...baseQuote,
            recipientAddress: "sp1qexample",
            slippageBps: -10,
          }),
        ).toThrow(/slippageBps/);
      });

      it("ORCHESTRA_GET_ORDER requires non-empty quoteId", () => {
        expect(validatePayload("ORCHESTRA_GET_ORDER", { quoteId: "q-1" })).toEqual({
          quoteId: "q-1",
        });
        expect(() => validatePayload("ORCHESTRA_GET_ORDER", { quoteId: "" })).toThrow(/quoteId/);
        expect(() => validatePayload("ORCHESTRA_GET_ORDER", {} as unknown)).toThrow(/quoteId/);
      });

      it("ORCHESTRA_SUBMIT_ORDER requires quoteId; tx-evidence fields are optional", () => {
        expect(validatePayload("ORCHESTRA_SUBMIT_ORDER", { quoteId: "q-1" })).toMatchObject({
          quoteId: "q-1",
        });

        expect(
          validatePayload("ORCHESTRA_SUBMIT_ORDER", {
            quoteId: "q-1",
            txHash: "0xabc",
            sourceAddress: "0xfeed",
            sparkTxHash: "spark-tx",
            sourceSparkAddress: "sp1qexample",
            bitcoinTxid: "txid-1",
            bitcoinVout: 0,
          }),
        ).toMatchObject({
          quoteId: "q-1",
          txHash: "0xabc",
          bitcoinVout: 0,
        });

        expect(() =>
          validatePayload("ORCHESTRA_SUBMIT_ORDER", {
            quoteId: "q-1",
            bitcoinVout: -1,
          }),
        ).toThrow(/bitcoinVout/);
      });

      it("ORCHESTRA_GET_STATUS keeps all three handles optional (caller picks one)", () => {
        // The handler enforces "exactly one" — the schema only locks shape.
        expect(validatePayload("ORCHESTRA_GET_STATUS", {})).toEqual({});
        expect(validatePayload("ORCHESTRA_GET_STATUS", { id: "order-1" })).toMatchObject({
          id: "order-1",
        });
        expect(validatePayload("ORCHESTRA_GET_STATUS", { quoteId: "q-1" })).toMatchObject({
          quoteId: "q-1",
        });
        expect(validatePayload("ORCHESTRA_GET_STATUS", { txHash: "0xabc" })).toMatchObject({
          txHash: "0xabc",
        });
      });
    });

    describe("kaleidoswap.me handles", () => {
      it("KALEIDOSWAP_ME_CHECK requires non-empty name", () => {
        expect(validatePayload("KALEIDOSWAP_ME_CHECK", { name: "alice" })).toEqual({
          name: "alice",
        });
        expect(() => validatePayload("KALEIDOSWAP_ME_CHECK", { name: "" })).toThrow(/name/);
        expect(() => validatePayload("KALEIDOSWAP_ME_CHECK", {} as unknown)).toThrow(/name/);
      });

      it("KALEIDOSWAP_ME_CLAIM requires name; nostrPubkey is optional", () => {
        expect(validatePayload("KALEIDOSWAP_ME_CLAIM", { name: "alice" })).toEqual({
          name: "alice",
        });
        expect(
          validatePayload("KALEIDOSWAP_ME_CLAIM", {
            name: "alice",
            nostrPubkey: "npub1example",
          }),
        ).toEqual({ name: "alice", nostrPubkey: "npub1example" });
        expect(() => validatePayload("KALEIDOSWAP_ME_CLAIM", { name: "" })).toThrow(/name/);
      });
    });

    describe("webapp permission management", () => {
      it("REVOKE / BLOCK / UNBLOCK_WEBAPP_ORIGIN and CLEAR_CONNECT_BACKOFF require non-empty origin", () => {
        for (const action of [
          "REVOKE_WEBAPP_ORIGIN",
          "BLOCK_WEBAPP_ORIGIN",
          "UNBLOCK_WEBAPP_ORIGIN",
          "CLEAR_CONNECT_BACKOFF",
        ] as const) {
          expect(validatePayload(action, { origin: "https://example.com" })).toEqual({
            origin: "https://example.com",
          });
          expect(() => validatePayload(action, { origin: "" })).toThrow(/origin/);
          expect(() => validatePayload(action, {} as unknown)).toThrow(/origin/);
        }
      });

      it("BLOCK_WEBAPP_ORIGIN strips unknown fields (strict)", () => {
        const out = validatePayload("BLOCK_WEBAPP_ORIGIN", {
          origin: "https://example.com",
          escalateToAdmin: true,
        } as unknown);
        expect(out).toEqual({ origin: "https://example.com" });
      });

      it("SET_SPENDING_ALLOWANCE requires origin + assetId + non-negative limit", () => {
        expect(
          validatePayload("SET_SPENDING_ALLOWANCE", {
            origin: "https://example.com",
            assetId: "btc",
            limit: 1000,
          }),
        ).toEqual({
          origin: "https://example.com",
          assetId: "btc",
          limit: 1000,
        });

        expect(() =>
          validatePayload("SET_SPENDING_ALLOWANCE", {
            origin: "",
            assetId: "btc",
            limit: 1000,
          }),
        ).toThrow(/origin/);
        expect(() =>
          validatePayload("SET_SPENDING_ALLOWANCE", {
            origin: "https://example.com",
            assetId: "",
            limit: 1000,
          }),
        ).toThrow(/assetId/);
        expect(() =>
          validatePayload("SET_SPENDING_ALLOWANCE", {
            origin: "https://example.com",
            assetId: "btc",
            limit: -1,
          }),
        ).toThrow(/limit/);
      });

      it("SET_SPENDING_ALLOWANCE accepts limit=0 (revoke-via-zero pattern)", () => {
        // Setting the allowance to 0 is the documented way to instantly
        // pause spending for an origin without removing it from the list.
        expect(
          validatePayload("SET_SPENDING_ALLOWANCE", {
            origin: "https://example.com",
            assetId: "btc",
            limit: 0,
          }),
        ).toMatchObject({ limit: 0 });
      });

      it("SET_SPENDING_ALLOWANCE rejects non-positive windowMs", () => {
        expect(() =>
          validatePayload("SET_SPENDING_ALLOWANCE", {
            origin: "https://example.com",
            assetId: "btc",
            limit: 100,
            windowMs: 0,
          }),
        ).toThrow(/windowMs/);
        expect(() =>
          validatePayload("SET_SPENDING_ALLOWANCE", {
            origin: "https://example.com",
            assetId: "btc",
            limit: 100,
            windowMs: -1000,
          }),
        ).toThrow(/windowMs/);
      });
    });

    describe("Flashnet rewards", () => {
      it("FLASHNET_GET_REWARDS_PAYOUTS accepts empty / limit / offset", () => {
        expect(validatePayload("FLASHNET_GET_REWARDS_PAYOUTS", {})).toEqual({});
        expect(
          validatePayload("FLASHNET_GET_REWARDS_PAYOUTS", {
            limit: 50,
            offset: 100,
          }),
        ).toEqual({ limit: 50, offset: 100 });
        expect(() => validatePayload("FLASHNET_GET_REWARDS_PAYOUTS", { limit: -1 })).toThrow(
          /limit/,
        );
        expect(() => validatePayload("FLASHNET_GET_REWARDS_PAYOUTS", { offset: 1.5 })).toThrow(
          /offset/,
        );
      });
    });

    describe("RGB UTXO management", () => {
      it("CREATE_RGB_UTXOS is a pure passthrough (adapter validates)", () => {
        expect(
          validatePayload("CREATE_RGB_UTXOS", {
            num: 5,
            size: 32000,
            feeRate: 6,
          }),
        ).toEqual({ num: 5, size: 32000, feeRate: 6 });
      });

      it("RGB_ISSUE_ASSET_INTERNAL validates the issuance shape", () => {
        expect(
          validatePayload("RGB_ISSUE_ASSET_INTERNAL", {
            ticker: "GAME1",
            name: "Game Collectible",
            precision: 0,
            amounts: [1],
          }),
        ).toEqual({ ticker: "GAME1", name: "Game Collectible", precision: 0, amounts: [1] });
        expect(() =>
          validatePayload("RGB_ISSUE_ASSET_INTERNAL", {
            ticker: "",
            name: "X",
            precision: 0,
            amounts: [1],
          }),
        ).toThrow(/ticker/);
        expect(() =>
          validatePayload("RGB_ISSUE_ASSET_INTERNAL", {
            ticker: "GAME1",
            name: "X",
            precision: 0,
            amounts: [],
          }),
        ).toThrow(/amounts/);
        expect(() =>
          validatePayload("RGB_ISSUE_ASSET_INTERNAL", {
            ticker: "GAME1",
            name: "X",
            precision: -1,
            amounts: [1],
          }),
        ).toThrow(/precision/);
      });

      it("ESTIMATE_RGB_FEE accepts omitted blocks (default 6 applied downstream)", () => {
        expect(validatePayload("ESTIMATE_RGB_FEE", {})).toEqual({});
        expect(validatePayload("ESTIMATE_RGB_FEE", { blocks: 3 })).toEqual({
          blocks: 3,
        });
      });

      it("RGB_PREVIEW takes a known kind and its params", () => {
        expect(
          validatePayload("RGB_PREVIEW", { kind: "create_utxos", params: { num: 3, size: 3000 } }),
        ).toEqual({ kind: "create_utxos", params: { num: 3, size: 3000 } });
        expect(() => validatePayload("RGB_PREVIEW", { kind: "burn", params: {} })).toThrow(/kind/);
        expect(() => validatePayload("RGB_PREVIEW", { kind: "send_btc" })).toThrow(/params/);
      });

      it("ESTIMATE_RGB_FEE rejects zero / negative blocks (typo trap)", () => {
        // A typed-as-number 0 would silently fall back to 6 in the handler.
        // Surfacing it at the boundary makes the typo visible.
        expect(() => validatePayload("ESTIMATE_RGB_FEE", { blocks: 0 })).toThrow(/blocks/);
        expect(() => validatePayload("ESTIMATE_RGB_FEE", { blocks: -1 })).toThrow(/blocks/);
      });
    });

    describe("Spark L1 on-chain deposits", () => {
      it("SPARK_AUTO_CLAIM_L1_DEPOSIT requires non-empty address", () => {
        expect(
          validatePayload("SPARK_AUTO_CLAIM_L1_DEPOSIT", {
            address: "bc1qexample",
          }),
        ).toEqual({ address: "bc1qexample" });
        expect(() => validatePayload("SPARK_AUTO_CLAIM_L1_DEPOSIT", { address: "" })).toThrow(
          /address/,
        );
      });
    });

    describe("decode invoice", () => {
      it("DECODE_INVOICE requires invoice; protocol optional", () => {
        expect(validatePayload("DECODE_INVOICE", { invoice: "lnbc1...example" })).toEqual({
          invoice: "lnbc1...example",
        });
        expect(
          validatePayload("DECODE_INVOICE", {
            invoice: "lnbc1...example",
            protocol: "RGB",
          }),
        ).toEqual({ invoice: "lnbc1...example", protocol: "RGB" });
        expect(() => validatePayload("DECODE_INVOICE", { invoice: "" })).toThrow(/invoice/);
      });

      it("DECODE_RGB_INVOICE_INTERNAL requires invoice only", () => {
        expect(
          validatePayload("DECODE_RGB_INVOICE_INTERNAL", {
            invoice: "rgb:utxob:foo",
          }),
        ).toEqual({ invoice: "rgb:utxob:foo" });
        expect(() => validatePayload("DECODE_RGB_INVOICE_INTERNAL", { invoice: "" })).toThrow(
          /invoice/,
        );
      });
    });

    describe("CONNECT_MAKER (legacy RGB connect)", () => {
      it("requires nodeUrl; jwt optional; passes adapter extras through", () => {
        expect(
          validatePayload("CONNECT_MAKER", {
            nodeUrl: "https://node.example",
          }),
        ).toMatchObject({ nodeUrl: "https://node.example" });

        expect(
          validatePayload("CONNECT_MAKER", {
            nodeUrl: "https://node.example",
            jwt: "tok-1",
          }),
        ).toMatchObject({ jwt: "tok-1" });

        expect(() => validatePayload("CONNECT_MAKER", { nodeUrl: "" })).toThrow(/nodeUrl/);

        // Pass extras through (looseObject) — historically the popup has
        // sent additional config fields that we want to keep working.
        const out = validatePayload("CONNECT_MAKER", {
          nodeUrl: "https://node.example",
          makerUrl: "https://maker.example",
        } as unknown);
        expect((out as Record<string, unknown>).makerUrl).toBe("https://maker.example");
      });
    });

    describe("dApp ↔ wallet handshake", () => {
      it("WEBAPP_REQUEST requires non-empty `type`; everything else is optional", () => {
        // Minimum viable webapp request — just a routing tag.
        expect(validatePayload("WEBAPP_REQUEST", { type: "webln.enable" })).toMatchObject({
          type: "webln.enable",
        });

        expect(() => validatePayload("WEBAPP_REQUEST", { type: "" })).toThrow(/type/);

        expect(() => validatePayload("WEBAPP_REQUEST", {} as unknown)).toThrow(/type/);
      });

      it("WEBAPP_REQUEST passes through `params` (dApp payload is type-specific)", () => {
        // `params` is the dApp-supplied payload; its shape varies by `type`
        // and the inner handler validates it. Schema just confirms it's an
        // object so a plain string can't sneak through.
        const out = validatePayload("WEBAPP_REQUEST", {
          type: "signMessage",
          params: { message: "hello", domain: "example.com" },
        });
        expect((out as Record<string, unknown>).params).toEqual({
          message: "hello",
          domain: "example.com",
        });
      });

      it("WEBAPP_REQUEST passes through dispatcher-injected sender fields", () => {
        const out = validatePayload("WEBAPP_REQUEST", {
          type: "getInfo",
          params: {},
          domain: "example.com",
          origin: "https://example.com",
          requestedOrigin: "https://example.com",
        });
        expect(out).toMatchObject({
          domain: "example.com",
          origin: "https://example.com",
          requestedOrigin: "https://example.com",
        });
      });

      it("WEBAPP_REQUEST forward-compatibility: unknown action types pass shape validation", () => {
        // The schema can't enumerate every dApp action — looseObject lets
        // future types ride through without a schema-file update.
        const out = validatePayload("WEBAPP_REQUEST", {
          type: "some.future.action",
          params: { whatever: true },
        });
        expect((out as Record<string, unknown>).type).toBe("some.future.action");
      });

      it("CONFIRMATION_RESPONSE requires { approved: boolean, requestId: non-empty }", () => {
        expect(
          validatePayload("CONFIRMATION_RESPONSE", {
            approved: true,
            requestId: "uuid-1",
          }),
        ).toEqual({ approved: true, requestId: "uuid-1" });
        expect(
          validatePayload("CONFIRMATION_RESPONSE", {
            approved: false,
            requestId: "uuid-2",
          }),
        ).toEqual({ approved: false, requestId: "uuid-2" });
      });

      it("forwards confirmation outcomes and consent choices to the background dispatcher", () => {
        expect(
          validateBackgroundPayload("CONFIRMATION_RESPONSE", {
            approved: false,
            requestId: "uuid-1",
            responseData: { timedOut: true },
          }),
        ).toEqual({
          approved: false,
          requestId: "uuid-1",
          responseData: { timedOut: true },
        });
        expect(
          validateBackgroundPayload("CONFIRMATION_RESPONSE", {
            approved: false,
            requestId: "uuid-2",
            responseData: { closed: true },
          }),
        ).toEqual({
          approved: false,
          requestId: "uuid-2",
          responseData: { closed: true },
        });
        expect(
          validateBackgroundPayload("CONFIRMATION_RESPONSE", {
            approved: true,
            requestId: "uuid-3",
            responseData: { methods: [], nostrPreset: "paranoid", ignored: true },
          }),
        ).toEqual({
          approved: true,
          requestId: "uuid-3",
          responseData: { methods: [], nostrPreset: "paranoid" },
        });
        expect(() =>
          validateBackgroundPayload("CONFIRMATION_RESPONSE", {
            approved: true,
            requestId: "uuid-4",
            responseData: { methods: "sendPayment" },
          }),
        ).toThrow(/methods/);
      });

      it("CONFIRMATION_RESPONSE rejects non-boolean approved (locks the contract)", () => {
        // A truthy string slipping through would be miscounted as approve.
        expect(() =>
          validatePayload("CONFIRMATION_RESPONSE", {
            approved: "yes",
            requestId: "uuid-1",
          } as unknown),
        ).toThrow(/approved/);
        expect(() =>
          validatePayload("CONFIRMATION_RESPONSE", {
            approved: 1,
            requestId: "uuid-1",
          } as unknown),
        ).toThrow(/approved/);
      });

      it("CONFIRMATION_RESPONSE rejects empty / missing requestId (can't route a no-id response)", () => {
        expect(() =>
          validatePayload("CONFIRMATION_RESPONSE", {
            approved: true,
            requestId: "",
          }),
        ).toThrow(/requestId/);
        expect(() =>
          validatePayload("CONFIRMATION_RESPONSE", {
            approved: true,
          } as unknown),
        ).toThrow(/requestId/);
      });

      it("CONFIRMATION_RESPONSE strips unknown fields (strict object)", () => {
        const out = validatePayload("CONFIRMATION_RESPONSE", {
          approved: true,
          requestId: "uuid-1",
          // An attacker-controlled payload couldn't smuggle extra signal
          // by riding an extra field through to the handler.
          adminOverride: true,
        } as unknown);
        expect(out).toEqual({ approved: true, requestId: "uuid-1" });
      });
    });
  });

  describe("MessageSchemas registry", () => {
    it("applies an object fallback to actions without a dedicated schema", () => {
      expect(validateBackgroundPayload("GET_SUPPORTED_PROTOCOLS", undefined)).toEqual({});
      expect(validateBackgroundPayload("GET_SUPPORTED_PROTOCOLS", { ignored: true })).toEqual({
        ignored: true,
      });
      expect(() => validateBackgroundPayload("GET_SUPPORTED_PROTOCOLS", "bad payload")).toThrow(
        /Invalid payload/,
      );
    });

    it("exposes the documented set of validated actions", () => {
      // Snapshot the canonical list so an accidental rename or removal
      // surfaces in code review rather than silently dropping a schema.
      expect(Object.keys(MessageSchemas).sort()).toEqual(
        [
          "ARK_INTENTS_CLAIM_RECEIVE",
          "ARK_ISSUE_ASSET",
          "LIQUID_ISSUE_ASSET",
          "ARK_INTENTS_FUND_SEND",
          "ARK_INTENTS_QUOTE_RECEIVE",
          "ARK_INTENTS_QUOTE_SEND",
          "ARK_INTENTS_SET_CONFIG",
          "BACKUP_RGB_NODE_FILE",
          "BARK_BOARD_ALL",
          "BLOCK_WEBAPP_ORIGIN",
          "CLEAR_CONNECT_BACKOFF",
          "CONFIGURE_VSS_BACKUP",
          "CONFIRMATION_RESPONSE",
          "CONNECT_MAKER",
          "CONNECT_PROTOCOL",
          "CREATE_INVOICE",
          "CREATE_RGB_INVOICE_INTERNAL",
          "CREATE_RGB_UTXOS",
          "CREATE_SPARK_INVOICE",
          "DECODE_INVOICE",
          "DECODE_RGB_INVOICE",
          "DECODE_RGB_INVOICE_INTERNAL",
          "DISCONNECT_PROTOCOL",
          "ENABLE_ACCOUNT",
          "ESTIMATE_RGB_FEE",
          "EXECUTE_SWAP",
          "FLASHNET_GET_REWARDS_PAYOUTS",
          "GET_ASSET",
          "GET_ASSET_BALANCE",
          "GET_BARK_BOARDING",
          "GET_BTC_PRICE",
          "GET_BTC_PRICE_MULTI",
          "GET_CONNECTED_RGB_NODE_INFO",
          "GET_NODE_INFO",
          "GET_ONCHAIN_BALANCE",
          "GET_PAYMENT_STATUS",
          "GET_RECEIVE_ADDRESS",
          "GET_RGB_CONTRACT_METADATA",
          "GET_SWAP_QUOTE",
          "GET_SWAP_STATUS",
          "GET_TRANSACTION",
          "INVOICE_STATUS",
          "KALEIDOSWAP_ME_CHECK",
          "KALEIDOSWAP_ME_CLAIM",
          "LIST_ALL_TRANSACTIONS",
          "LIST_CHANNELS",
          "LIST_NODE_ASSETS",
          "LIST_NODE_PAYMENTS",
          "LIST_NODE_SWAPS",
          "LIST_NODE_TRANSACTIONS",
          "LIST_NODE_TRANSFERS",
          "LIST_RGB_WALLET_ASSETS",
          "LIST_TRANSACTIONS",
          "LIST_TRANSFERS",
          "MAKER_V2_CREATE_CHAIN",
          "MAKER_V2_CREATE_REVERSE",
          "MAKER_V2_FUND_SUBMARINE",
          "MAKER_V2_GET_STATE",
          "MAKER_V2_LIST_PAIRS",
          "MAKER_V2_LIST_SWAPS",
          "MAKER_V2_PAY_REVERSE",
          "MAKER_V2_QUOTE_SUBMARINE",
          "MAKER_V2_RECOVER_SWAPS",
          "MAKER_V2_REFRESH_STATUSES",
          "MAKER_V2_REFUND_PREVIEW",
          "MAKER_V2_REFUND_SUBMARINE",
          "MAKER_V2_SET_CONFIG",
          "MAKER_V2_SWAP_STATUS",
          "MAKER_V2_SETTLE_NOW",
          "NWC_UPDATE_CONNECTION",
          "ORCHESTRA_CREATE_QUOTE",
          "ORCHESTRA_GET_ESTIMATE",
          "ORCHESTRA_GET_ORDER",
          "ORCHESTRA_GET_STATUS",
          "ORCHESTRA_SPARK_FUND",
          "ORCHESTRA_SPARK_QUOTE",
          "ORCHESTRA_SUBMIT_ORDER",
          "REVOKE_WEBAPP_ORIGIN",
          "RGB_BACKUP",
          "RGB_GET_ASSET_MEDIA",
          "RGB_ISSUE_ASSET_INTERNAL",
          "RGB_L1_REPAIR_STORE",
          "RGB_L1_REPLACE_CLOUD_BACKUP",
          "RGB_L1_RESTORE_COPY",
          "RGB_LIST_RECEIVE_REQUESTS",
          "RGB_TX_CONFIRMATIONS",
          "RGB_CANCEL_PREVIEW",
          "RGB_CANCEL_SEND",
          "RGB_PREVIEW",
          "RGB_UPDATE_RECEIVE_REQUEST",
          "RGB_RESTORE_BACKUP",
          "SEND_ASSET",
          "SEND_BTC",
          "SEND_PAYMENT",
          "SET_ACTIVE_PROTOCOL",
          "SET_SPENDING_ALLOWANCE",
          "SPARK_AUTO_CLAIM_L1_DEPOSIT",
          "SPARK_ESTIMATE_LIGHTNING_FEE",
          "UNBLOCK_WEBAPP_ORIGIN",
          "UPDATE_ARKADE_LIFECYCLE_SETTINGS",
          "UPDATE_ARKADE_WALLET_MODE",
          "UPDATE_PROTOCOL_NETWORK",
          "LIGHTNING_NWC_CONNECT",
          "LIGHTNING_NWC_CREATE_INVOICE",
          "LIGHTNING_NWC_DISCONNECT",
          "LIGHTNING_NWC_GET_BALANCE",
          "LIGHTNING_LND_CONNECT",
          "LIGHTNING_LND_DISCONNECT",
          "LIGHTNING_NWC_LIST_HISTORY",
          "LIGHTNING_NWC_LOOKUP_INVOICE",
          "LIGHTNING_NWC_LOOKUP_PAYMENT",
          "LIGHTNING_NWC_PAY_INVOICE",
          "LIGHTNING_NWC_SELECT_NODE",
          "LIGHTNING_NWC_STATUS",
          "WALLET_UNLOCK",
          "WALLET_UNLOCK_SESSION",
          "WEBAPP_REQUEST",
        ].sort(),
      );
    });
  });
});

describe("INVOICE_STATUS", () => {
  it("keeps the account the invoice belongs to", () => {
    const payload = { invoice: "lnbc1", protocol: "RGB_LN" };
    expect(validatePayload("INVOICE_STATUS", payload)).toEqual(payload);
    expect(() => validatePayload("INVOICE_STATUS", { ...payload, protocol: "NOPE" })).toThrow();
  });
});
