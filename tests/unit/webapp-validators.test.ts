import { describe, it, expect } from "vitest";
import { bech32 } from "@scure/base";
import { validateWebappRequestParams, ValidationError } from "@/background/webapp-validators";

describe("validateWebappRequestParams — no-arg requests", () => {
  for (const type of [
    "ENABLE",
    "GET_NODE_INFO",
    "GET_INFO",
    "GET_ADDRESS",
    "GET_SUPPORTED_PROTOCOLS",
    "GET_ACTIVE_PROTOCOL",
    "GET_WALLET_STATE",
    "LIST_ASSETS",
    "LIST_CHANNELS",
    "LIST_PAYMENTS",
  ]) {
    it(`accepts ${type} with no params`, () => {
      expect(() => validateWebappRequestParams(type, {})).not.toThrow();
      expect(() => validateWebappRequestParams(type, undefined)).not.toThrow();
    });
  }
});

describe("validateWebappRequestParams — REQUEST_PAYMENT", () => {
  it("requires invoice as a string", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_PAYMENT", { invoice: "lnbc..." }),
    ).not.toThrow();
    expect(() => validateWebappRequestParams("REQUEST_PAYMENT", {})).toThrow(ValidationError);
    expect(() => validateWebappRequestParams("REQUEST_PAYMENT", { invoice: 123 })).toThrow(
      ValidationError,
    );
    expect(() => validateWebappRequestParams("REQUEST_PAYMENT", { invoice: null })).toThrow(
      ValidationError,
    );
  });

  it("rejects invoices with control characters", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_PAYMENT", { invoice: "lnbc\x00malicious" }),
    ).toThrow(/control character/);
  });

  it("rejects invoices over 32 KiB", () => {
    const huge = "x".repeat(32 * 1024 + 1);
    expect(() => validateWebappRequestParams("REQUEST_PAYMENT", { invoice: huge })).toThrow(
      /exceeds/,
    );
  });
});

describe("validateWebappRequestParams — REQUEST_INVOICE", () => {
  it("accepts a minimal valid request", () => {
    expect(() => validateWebappRequestParams("REQUEST_INVOICE", {})).not.toThrow();
  });

  it("accepts a fully populated request", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_INVOICE", {
        amtMsat: 100_000,
        assetId: "rgb:abc",
        description: "test",
        expirySec: 3600,
        assetAmount: 42,
      }),
    ).not.toThrow();
  });

  it("rejects negative amtMsat", () => {
    expect(() => validateWebappRequestParams("REQUEST_INVOICE", { amtMsat: -1 })).toThrow(
      /non-negative/,
    );
  });

  it("rejects non-integer amtMsat", () => {
    expect(() => validateWebappRequestParams("REQUEST_INVOICE", { amtMsat: 1.5 })).toThrow(
      /integer/,
    );
  });

  it("rejects expirySec > 30 days", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_INVOICE", { expirySec: 60 * 60 * 24 * 31 }),
    ).toThrow(/exceeds maximum/);
  });

  it("rejects descriptions over 1 KiB", () => {
    const huge = "x".repeat(1025);
    expect(() => validateWebappRequestParams("REQUEST_INVOICE", { description: huge })).toThrow(
      /exceeds/,
    );
  });
});

describe("validateWebappRequestParams — REQUEST_ASSET_SEND", () => {
  it("requires assetId, recipientId, and an amount path", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_ASSET_SEND", {
        assetId: "rgb:abc",
        recipientId: "rcv:xyz",
        amount: 100,
      }),
    ).not.toThrow();
  });

  it("accepts assignment.value as the amount source", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_ASSET_SEND", {
        assetId: "rgb:abc",
        recipientId: "rcv:xyz",
        assignment: { type: "Fungible", value: 100 },
      }),
    ).not.toThrow();
  });

  it("accepts snake_case aliases (asset_id / recipient_id / fee_rate)", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_ASSET_SEND", {
        asset_id: "rgb:abc",
        recipient_id: "rcv:xyz",
        amount: 1,
        fee_rate: 5,
      }),
    ).not.toThrow();
  });

  it.each(["transportEndpoints", "transport_endpoints"])(
    "rejects independently supplied relay authority through %s",
    (field) => {
      expect(() =>
        validateWebappRequestParams("REQUEST_ASSET_SEND", {
          assetId: "rgb:abc",
          recipientId: "rcv:xyz",
          amount: 1,
          [field]: ["rpcs://proxy.example/json-rpc"],
        }),
      ).toThrow(/must come from the RGB invoice/);
    },
  );

  it("rejects when neither amount nor assignment.value is provided", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_ASSET_SEND", {
        assetId: "rgb:abc",
        recipientId: "rcv:xyz",
      }),
    ).toThrow(/amount.*required/);
  });

  it("rejects negative amount", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_ASSET_SEND", {
        assetId: "rgb:abc",
        recipientId: "rcv:xyz",
        amount: -1,
      }),
    ).toThrow(/non-negative/);
  });

  it("rejects fee rate above 1000 sats/vB", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_ASSET_SEND", {
        assetId: "rgb:abc",
        recipientId: "rcv:xyz",
        amount: 1,
        feeRate: 1_001,
      }),
    ).toThrow(/exceeds maximum/);
    expect(() =>
      validateWebappRequestParams("PAY_RGB_INVOICE", { invoice: "rgb:x", feeRate: 1_001 }),
    ).toThrow(/exceeds maximum/);
  });

  it("bounds the witness output a dApp can ask for", () => {
    const base = { assetId: "rgb:abc", recipientId: "rcv:xyz", amount: 1 };
    expect(() =>
      validateWebappRequestParams("SEND_ASSET", { ...base, witness_data: { amount_sat: 1200 } }),
    ).not.toThrow();
    expect(() =>
      validateWebappRequestParams("SEND_ASSET", { ...base, witness_data: { amount_sat: 100_001 } }),
    ).toThrow(/exceeds maximum/);
    expect(() =>
      validateWebappRequestParams("SEND_ASSET", { ...base, witness_data: { amount_sat: 0 } }),
    ).toThrow(/positive/);
    expect(() =>
      validateWebappRequestParams("SEND_ASSET", { ...base, witness_data: {} }),
    ).toThrow();
    expect(() =>
      validateWebappRequestParams("SEND_ASSET", { ...base, witness_data: "1200" }),
    ).toThrow(/must be an object/);
  });

  it("accepts matching amount and assignment.value when both are provided", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_ASSET_SEND", {
        assetId: "rgb:abc",
        recipientId: "rcv:xyz",
        amount: 500,
        assignment: { type: "Fungible", value: 500 },
      }),
    ).not.toThrow();
  });

  it("rejects mismatched amount vs assignment.value (allowance-bypass attack)", () => {
    expect(() =>
      validateWebappRequestParams("REQUEST_ASSET_SEND", {
        assetId: "rgb:abc",
        recipientId: "rcv:xyz",
        amount: 1,
        assignment: { type: "Fungible", value: 1_000_000 },
      }),
    ).toThrow(/amount and assignment.value must be equal/);
  });
});

describe("validateWebappRequestParams — DECODE_INVOICE / GET_ASSET_BALANCE / LIST_TRANSFERS", () => {
  it("DECODE_INVOICE requires invoice", () => {
    expect(() => validateWebappRequestParams("DECODE_INVOICE", {})).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("DECODE_INVOICE", { invoice: "lnbc..." }),
    ).not.toThrow();
  });

  it("GET_ASSET_BALANCE requires assetId", () => {
    expect(() => validateWebappRequestParams("GET_ASSET_BALANCE", {})).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("GET_ASSET_BALANCE", { assetId: "rgb:abc" }),
    ).not.toThrow();
  });

  it("LIST_TRANSFERS accepts no params or an optional assetId", () => {
    expect(() => validateWebappRequestParams("LIST_TRANSFERS", {})).not.toThrow();
    expect(() =>
      validateWebappRequestParams("LIST_TRANSFERS", { assetId: "rgb:abc" }),
    ).not.toThrow();
    expect(() => validateWebappRequestParams("LIST_TRANSFERS", { assetId: 123 })).toThrow(
      ValidationError,
    );
  });
});

describe("validateWebappRequestParams — WEBLN_KEYSEND", () => {
  it("accepts a destination and sat amount", () => {
    expect(() =>
      validateWebappRequestParams("WEBLN_KEYSEND", {
        destination: `02${"a".repeat(64)}`,
        amount: 21,
      }),
    ).not.toThrow();
  });

  it("rejects malformed keysend params", () => {
    expect(() => validateWebappRequestParams("WEBLN_KEYSEND", { amount: 21 })).toThrow(
      ValidationError,
    );
    expect(() =>
      validateWebappRequestParams("WEBLN_KEYSEND", {
        destination: `02${"a".repeat(64)}`,
        amount: -1,
      }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("WEBLN_KEYSEND", {
        destination: `02${"a".repeat(64)}`,
        amount: 0,
      }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("WEBLN_KEYSEND", {
        destination: "not-a-pubkey",
        amount: 21,
      }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("WEBLN_KEYSEND", {
        destination: `02${"a".repeat(64)}`,
        amount: 21,
        customRecords: [],
      }),
    ).toThrow(ValidationError);
  });
});

describe("validateWebappRequestParams — WEBBTC", () => {
  it("accepts WebBTC payment and PSBT signing params", () => {
    expect(() =>
      validateWebappRequestParams("WEBBTC_SEND_PAYMENT", {
        paymentRequest: "bitcoin:tb1qdestination?amount=0.00001234",
      }),
    ).not.toThrow();
    expect(() =>
      validateWebappRequestParams("WEBBTC_SIGN_PSBT", {
        psbt: "70736274ff",
      }),
    ).not.toThrow();
  });

  it("rejects malformed WebBTC payment and PSBT signing params", () => {
    expect(() => validateWebappRequestParams("WEBBTC_SEND_PAYMENT", {})).toThrow(ValidationError);
    expect(() => validateWebappRequestParams("WEBBTC_SEND_PAYMENT", { paymentRequest: 1 })).toThrow(
      ValidationError,
    );
    expect(() => validateWebappRequestParams("WEBBTC_SIGN_PSBT", {})).toThrow(ValidationError);
    expect(() => validateWebappRequestParams("WEBBTC_SIGN_PSBT", { psbt: 1 })).toThrow(
      ValidationError,
    );
  });
});

describe("ValidationError", () => {
  it("is a TypeError subclass for instanceof / catch ergonomics", () => {
    try {
      validateWebappRequestParams("REQUEST_PAYMENT", {});
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      expect(err).toBeInstanceOf(TypeError);
      expect((err as ValidationError).field).toBe("invoice");
    }
  });
});

function toLnurl(url: string): string {
  return bech32.encode("lnurl", bech32.toWords(new TextEncoder().encode(url)), 2048);
}

describe("validateWebappRequestParams — LNURL", () => {
  const LNURL_BECH32 =
    "lnurl1dp68gurn8ghj7etcv9khqmr99e3k7mf0d3h82unv8a6xzeead3hkw6twye4nz0tyv4skgcn9v4nq3z3s5j";
  const LNURL_TYPES = ["WEBLN_LNURL", "LNURL_PAY", "LNURL_AUTH", "LNURL_WITHDRAW", "LNURL_CHANNEL"];

  for (const type of LNURL_TYPES) {
    it(`${type} accepts the shapes the dispatcher can route`, () => {
      for (const lnurl of [
        LNURL_BECH32,
        `lightning:${LNURL_BECH32}`,
        "alice@example.com",
        "https://example.com/.well-known/lnurlp/alice",
        "example.com/.well-known/lnurlp/alice",
        "lnurlw:https://example.com/withdraw",
      ]) {
        expect(() => validateWebappRequestParams(type, { lnurl }), lnurl).not.toThrow();
      }
    });

    // Without this the dispatcher only rejects garbage *after* the unlock gate,
    // so a page could raise a wallet-unlock prompt with any junk string.
    it(`${type} rejects a non-LNURL before any prompt`, () => {
      for (const lnurl of ["not-a-lnurl", "", "   ", "ftp://example.com", "lnbc100n1ptest"]) {
        expect(() => validateWebappRequestParams(type, { lnurl }), lnurl).toThrow(ValidationError);
      }
    });

    it(`${type} rejects an LNURL aimed at a local or private host`, () => {
      for (const lnurl of [
        toLnurl("http://localhost:3000/lnurlp"),
        toLnurl("http://127.0.0.1:8080/withdraw"),
        toLnurl("https://192.168.1.1/admin"),
        toLnurl("https://169.254.169.254/latest/meta-data/"),
        toLnurl("https://[fd00::1]/x"),
        "https://10.0.0.5/.well-known/lnurlp/alice",
        "alice@wallet.local",
      ]) {
        expect(() => validateWebappRequestParams(type, { lnurl }), lnurl).toThrow(
          /local or private network host/,
        );
      }
    });

    it(`${type} still requires lnurl to be a string`, () => {
      expect(() => validateWebappRequestParams(type, {})).toThrow(ValidationError);
      expect(() => validateWebappRequestParams(type, { lnurl: 123 })).toThrow(ValidationError);
    });
  }

  it("names the offending field so the dApp error is actionable", () => {
    try {
      validateWebappRequestParams("WEBLN_LNURL", { lnurl: "not-a-lnurl" });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).field).toBe("lnurl");
    }
  });
});

describe("validateWebappRequestParams — window.rgb surface", () => {
  for (const type of [
    "RGB_GET_INFO",
    "RGB_GET_ADDRESS",
    "RGB_SUBSCRIBE_EVENTS",
    "RGB_UNSUBSCRIBE_EVENTS",
  ]) {
    it(`accepts ${type} with no params`, () => {
      expect(() => validateWebappRequestParams(type, {})).not.toThrow();
      expect(() => validateWebappRequestParams(type, undefined)).not.toThrow();
    });
  }

  it("CREATE_RGB_INVOICE takes an optional RGB assetId and bounds the optionals", () => {
    expect(() =>
      validateWebappRequestParams("CREATE_RGB_INVOICE", { assetId: "rgb:abc" }),
    ).not.toThrow();
    // No asset id: an invoice that accepts any asset.
    expect(() => validateWebappRequestParams("CREATE_RGB_INVOICE", {})).not.toThrow();
    expect(() => validateWebappRequestParams("CREATE_RGB_INVOICE", { amount: 5 })).not.toThrow();
    expect(() =>
      validateWebappRequestParams("CREATE_RGB_INVOICE", { assetId: "not-an-rgb-id" }),
    ).toThrow(ValidationError);
    expect(() => validateWebappRequestParams("CREATE_RGB_INVOICE", { assetId: 42 })).toThrow(
      ValidationError,
    );
    expect(() =>
      validateWebappRequestParams("CREATE_RGB_INVOICE", {
        assetId: "rgb:abc",
        amount: 100,
        durationSeconds: 3600,
        minConfirmations: 1,
      }),
    ).not.toThrow();
    expect(() =>
      validateWebappRequestParams("CREATE_RGB_INVOICE", { assetId: "rgb:abc", amount: -1 }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("CREATE_RGB_INVOICE", { assetId: "rgb:abc", amount: 1.5 }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("CREATE_RGB_INVOICE", {
        assetId: "rgb:abc",
        durationSeconds: 60 * 60 * 24 * 31, // > 30 d
      }),
    ).toThrow(ValidationError);
  });

  it("RGB_LN_MAKE_INVOICE requires assetId and bounds the optionals", () => {
    expect(() =>
      validateWebappRequestParams("RGB_LN_MAKE_INVOICE", { assetId: "rgb:abc" }),
    ).not.toThrow();
    expect(() =>
      validateWebappRequestParams("RGB_LN_MAKE_INVOICE", {
        assetId: "rgb:abc",
        assetAmount: 5,
        amountSats: 3000,
        description: "tickets",
        expirySeconds: 600,
      }),
    ).not.toThrow();
    expect(() => validateWebappRequestParams("RGB_LN_MAKE_INVOICE", {})).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("RGB_LN_MAKE_INVOICE", { assetId: "rgb:abc", assetAmount: -1 }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("RGB_LN_MAKE_INVOICE", { assetId: "rgb:abc", amountSats: 1.5 }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("RGB_LN_MAKE_INVOICE", {
        assetId: "rgb:abc",
        expirySeconds: 60 * 60 * 24 * 31,
      }),
    ).toThrow(ValidationError);
  });

  it("RGB_LN_PAY_INVOICE requires an invoice string", () => {
    expect(() =>
      validateWebappRequestParams("RGB_LN_PAY_INVOICE", { invoice: "lnbc1..." }),
    ).not.toThrow();
    expect(() => validateWebappRequestParams("RGB_LN_PAY_INVOICE", {})).toThrow(ValidationError);
    expect(() => validateWebappRequestParams("RGB_LN_PAY_INVOICE", { invoice: 5 })).toThrow(
      ValidationError,
    );
  });

  it("PAY_RGB_INVOICE requires an invoice string", () => {
    expect(() =>
      validateWebappRequestParams("PAY_RGB_INVOICE", { invoice: "rgb:invoice..." }),
    ).not.toThrow();
    expect(() => validateWebappRequestParams("PAY_RGB_INVOICE", {})).toThrow(ValidationError);
    expect(() => validateWebappRequestParams("PAY_RGB_INVOICE", { invoice: 5 })).toThrow(
      ValidationError,
    );
  });

  it("RGB_ISSUE_ASSET accepts a valid NIA issuance", () => {
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", {
        schema: "nia",
        ticker: "GAME1",
        name: "Game Collectible",
        precision: 0,
        amounts: [1],
      }),
    ).not.toThrow();
    // uda/cfa pass validation (shape is fine) — the router reports support.
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", {
        schema: "uda",
        ticker: "UNIQ",
        name: "One of one",
        precision: 0,
        amounts: [1],
      }),
    ).not.toThrow();
  });

  it("RGB_ISSUE_ASSET rejects bad schemas, tickers, names and amounts", () => {
    const valid = {
      schema: "nia",
      ticker: "GAME",
      name: "Game Asset",
      precision: 0,
      amounts: [1000],
    };
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", { ...valid, schema: "ifa" }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", { ...valid, ticker: "lower" }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", { ...valid, ticker: "TOOLONGTICK" }),
    ).toThrow(ValidationError);
    expect(() => validateWebappRequestParams("RGB_ISSUE_ASSET", { ...valid, name: "" })).toThrow(
      ValidationError,
    );
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", { ...valid, precision: 19 }),
    ).toThrow(ValidationError);
    expect(() => validateWebappRequestParams("RGB_ISSUE_ASSET", { ...valid, amounts: [] })).toThrow(
      ValidationError,
    );
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", { ...valid, amounts: [0] }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", { ...valid, amounts: [-5] }),
    ).toThrow(ValidationError);
    expect(() =>
      validateWebappRequestParams("RGB_ISSUE_ASSET", {
        ...valid,
        amounts: Array.from({ length: 17 }, () => 1),
      }),
    ).toThrow(ValidationError);
  });

  it("RGB_GET_TRANSFER_STATUS requires a transferId string", () => {
    expect(() =>
      validateWebappRequestParams("RGB_GET_TRANSFER_STATUS", { transferId: "12" }),
    ).not.toThrow();
    expect(() =>
      validateWebappRequestParams("RGB_GET_TRANSFER_STATUS", {
        transferId: "utxob:...",
        assetId: "rgb:abc",
      }),
    ).not.toThrow();
    expect(() => validateWebappRequestParams("RGB_GET_TRANSFER_STATUS", {})).toThrow(
      ValidationError,
    );
    expect(() =>
      validateWebappRequestParams("RGB_GET_TRANSFER_STATUS", { transferId: 12 }),
    ).toThrow(ValidationError);
  });
});

describe("Nostr event fields", () => {
  it.each([null, "p", [], ["p", 123], ["e", {}], ["x".repeat(16385)]])(
    "requires bounded tag strings (%#)",
    (value) => {
      const event = { kind: 1, content: "note", created_at: 1, tags: [["p", "a"], value] };
      expect(() => validateWebappRequestParams("NOSTR_SIGN_EVENT", { event })).toThrow(
        ValidationError,
      );
    },
  );
  it("bounds the aggregate size of the tags", () => {
    const event = {
      kind: 1,
      content: "",
      created_at: 1,
      tags: Array(1024).fill(["p", "a".repeat(180)]),
    };
    expect(() => validateWebappRequestParams("NOSTR_SIGN_EVENT", { event })).toThrow(
      ValidationError,
    );
  });
});
