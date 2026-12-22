import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  fetch: vi.fn(),
  save: vi.fn(),
  load: vi.fn(),
  clear: vi.fn(),
  nowUnixSeconds: vi.fn(() => 1_700_000_000),
  hasOriginPermission: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/wallet/credential-store", () => ({
  saveEncryptedLightningLndCredentials: harness.save,
  loadDecryptedLightningLndCredentials: harness.load,
  clearEncryptedLightningLndCredentials: harness.clear,
}));

vi.mock("@/lib/runtime/host-permissions", () => ({
  hasOriginPermission: harness.hasOriginPermission,
}));

import {
  LightningLndService,
  validateLightningLndConnectionInput,
} from "@/background/lightning-lnd";
import {
  LIGHTNING_TEST_PAYMENT_HASH,
  LIGHTNING_TEST_PREIMAGE,
  lightningBolt11Fixture,
} from "./fixtures/lightning-bolt11";

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const MACAROON =
  "0201036c6e6402f801030a10e5ddfbf1a8fa0e7d0102030405060708120d6f6666636861696e3a726561641a0d6f6666636861696e3a7772697465220b696e666f3a726561642a0d696e766f696365733a72656164320e696e766f696365733a7772697465";
const BASE_URL = "https://lnd.kaleidoswap.test:8080/";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function ndjsonResponse(...chunks: string[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    {
      status: 200,
      headers: { "content-type": "application/json" },
    },
  );
}

function regtestGetInfoResponse(network = "regtest") {
  return {
    alias: "regtest-lnd",
    identity_pubkey: "02".repeat(33),
    chains: [{ chain: "bitcoin", network }],
  };
}

describe("validateLightningLndConnectionInput", () => {
  it("normalizes an HTTPS origin and trims the macaroon", () => {
    expect(
      validateLightningLndConnectionInput({
        baseUrl: `  ${BASE_URL}  `,
        macaroon: `  ${MACAROON.toUpperCase()}  `,
      }),
    ).toEqual({
      baseUrl: "https://lnd.kaleidoswap.test:8080",
      macaroon: MACAROON.toLowerCase(),
    });
  });

  it("rejects non-HTTPS URLs and non-hex macaroons without echoing secrets", () => {
    expect(() =>
      validateLightningLndConnectionInput({
        baseUrl: "https://user:pass@lnd.example/path?token=secret",
        macaroon: "opaque-provider-secret",
      }),
    ).toThrowError("Invalid LND connection details");

    try {
      validateLightningLndConnectionInput({
        baseUrl: "https://user:pass@lnd.example/path?token=secret",
        macaroon: MACAROON,
      });
    } catch (error) {
      const text = JSON.stringify({
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      expect(text).not.toContain("user:pass");
      expect(text).not.toContain("token=secret");
      expect(text).not.toContain("opaque-provider-secret");
    }
  });
});

describe("LightningLndService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.load.mockResolvedValue(null);
    harness.save.mockResolvedValue(undefined);
    harness.clear.mockResolvedValue(undefined);
    harness.hasOriginPermission.mockResolvedValue(true);
  });

  it("connects via getinfo, persists only the encrypted bundle, and exposes sanitized status", async () => {
    harness.fetch.mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()));
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });

    const status = await service.connect({
      baseUrl: BASE_URL,
      macaroon: MACAROON,
      mnemonic: MNEMONIC,
    });

    expect(harness.fetch).toHaveBeenCalledWith(
      "https://lnd.kaleidoswap.test:8080/v1/getinfo",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Accept: "application/json",
          "Grpc-Metadata-macaroon": MACAROON,
        }),
      }),
    );
    expect(harness.save).toHaveBeenCalledWith(
      {
        baseUrl: "https://lnd.kaleidoswap.test:8080",
        macaroon: MACAROON,
      },
      MNEMONIC,
    );
    expect(status).toEqual({
      configured: true,
      connected: true,
      alias: "regtest-lnd",
      publicKey: "02".repeat(33),
      network: "regtest",
    });
    const loggable = JSON.stringify(status);
    expect(loggable).not.toContain(MACAROON);
    expect(loggable).not.toContain("BEGIN CERTIFICATE");
  });

  it("fails closed for mainnet and does not persist a broken selection", async () => {
    harness.fetch.mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse("mainnet")));
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });

    await expect(
      service.connect({
        baseUrl: BASE_URL,
        macaroon: MACAROON,
        mnemonic: MNEMONIC,
      }),
    ).rejects.toMatchObject({
      name: "LightningLndError",
      code: "MAINNET_DISABLED",
      message: "Direct LND mainnet connections are disabled",
    });
    expect(harness.save).not.toHaveBeenCalled();
    expect(service.getStatus()).toEqual({
      configured: false,
      connected: false,
      errorCode: "MAINNET_DISABLED",
    });
  });

  it("requires an exact host permission before connecting or restoring direct LND", async () => {
    harness.hasOriginPermission.mockResolvedValue(false);
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });

    await expect(
      service.connect({
        baseUrl: BASE_URL,
        macaroon: MACAROON,
        mnemonic: MNEMONIC,
      }),
    ).rejects.toMatchObject({
      name: "LightningLndError",
      code: "INVALID_REQUEST",
      message: "Missing host permission for https://lnd.kaleidoswap.test:8080",
    });
    expect(harness.fetch).not.toHaveBeenCalled();
    expect(harness.save).not.toHaveBeenCalled();

    harness.load.mockResolvedValueOnce({
      baseUrl: "https://lnd.kaleidoswap.test:8080",
      macaroon: MACAROON,
    });

    await expect(service.restore(MNEMONIC)).rejects.toMatchObject({
      name: "LightningLndError",
      code: "INVALID_REQUEST",
      message: "Missing host permission for https://lnd.kaleidoswap.test:8080",
    });
    expect(harness.fetch).not.toHaveBeenCalled();
  });

  it("parses RouterRPC newline-delimited payment updates and returns the terminal payment only", async () => {
    harness.fetch
      .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
      .mockResolvedValueOnce(
        ndjsonResponse(
          `{"result":{"status":"IN_FLIGHT","payment_hash":"${LIGHTNING_TEST_PAYMENT_HASH}"}}\n{"result":{"status":"SUCC`,
          `EEDED","payment_hash":"${LIGHTNING_TEST_PAYMENT_HASH}","value_msat":"10000","fee_msat":"2000","creation_time_ns":"1700000001000000000","payment_preimage":"${"aa".repeat(32)}"}}\n`,
        ),
      );
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });
    await service.connect({
      baseUrl: BASE_URL,
      macaroon: MACAROON,
      mnemonic: MNEMONIC,
    });

    await expect(
      service.payInvoice({
        bolt11: lightningBolt11Fixture(),
        requestId: "pay-lnd-1",
      }),
    ).resolves.toEqual({
      paymentHash: LIGHTNING_TEST_PAYMENT_HASH,
      amountMsat: "10000",
      amountSats: "10",
      feeMsat: "2000",
      feeSats: "2",
      status: "succeeded",
      createdAtUnixSeconds: 1_700_000_001,
    });

    const body = JSON.parse(String(harness.fetch.mock.calls[1]?.[1]?.body ?? "{}")) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({
      payment_request: lightningBolt11Fixture(),
      no_inflight_updates: true,
      timeout_seconds: 50,
      fee_limit_sat: "10",
    });
  });

  it.each(["abort", "truncated stream", "no terminal response"])(
    "classifies an uncertain payment submission (%s) as non-retryable and ambiguous",
    async (failure) => {
      const uncertainResponse =
        failure === "abort"
          ? Promise.reject(new DOMException("request aborted", "AbortError"))
          : failure === "truncated stream"
            ? Promise.resolve(ndjsonResponse('{"status":"IN_FLIGHT"'))
            : Promise.resolve(
                ndjsonResponse(
                  `{\"status\":\"IN_FLIGHT\",\"payment_hash\":\"${LIGHTNING_TEST_PAYMENT_HASH}\"}\n`,
                ),
              );
      harness.fetch
        .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
        .mockImplementationOnce(() => uncertainResponse);
      const service = new LightningLndService({
        fetchImpl: harness.fetch,
        nowUnixSeconds: harness.nowUnixSeconds,
      });
      await service.connect({ baseUrl: BASE_URL, macaroon: MACAROON, mnemonic: MNEMONIC });

      await expect(
        service.payInvoice({ bolt11: lightningBolt11Fixture(), requestId: `ambiguous-${failure}` }),
      ).rejects.toMatchObject({
        name: "LightningLndError",
        code: "PAYMENT_AMBIGUOUS",
        retryable: false,
        ambiguous: true,
        message: expect.stringMatching(/Activity|lookup/i),
      });
    },
  );

  it("reports a payment as ambiguous when the session is dropped while it is in flight", async () => {
    let respond!: (response: Response) => void;
    harness.fetch
      .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (respond = resolve)));
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });
    await service.connect({ baseUrl: BASE_URL, macaroon: MACAROON, mnemonic: MNEMONIC });

    const payment = service.payInvoice({ bolt11: lightningBolt11Fixture(), requestId: "locked" });
    await service.disconnect({ forget: false });
    respond(
      ndjsonResponse(
        `{"result":{"status":"SUCCEEDED","payment_hash":"${LIGHTNING_TEST_PAYMENT_HASH}"}}\n`,
      ),
    );

    await expect(payment).rejects.toMatchObject({ code: "PAYMENT_AMBIGUOUS", ambiguous: true });
    await expect(
      service.payInvoice({ bolt11: lightningBolt11Fixture(), requestId: "after-lock" }),
    ).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    expect(harness.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a proxy error", () => jsonResponse({}, { status: 502 })],
    ["a proxy timeout", () => jsonResponse({}, { status: 504 })],
    [
      "a gateway's own 500",
      () => jsonResponse({ code: 500, message: "upstream" }, { status: 500 }),
    ],
    [
      "a gateway's own low code",
      () => jsonResponse({ code: 5, message: "upstream" }, { status: 500 }),
    ],
    ["a 503 page", () => new Response("<html>unavailable</html>", { status: 503 })],
    [
      "a lost connection to the node",
      () => jsonResponse({ error: { code: 14, message: "transport is closing" } }, { status: 503 }),
    ],
    [
      "an unreadable payment hash",
      () => ndjsonResponse(`{"result":{"status":"SUCCEEDED","payment_hash":"??"}}\n`),
    ],
  ])("reports a payment answered with %s as ambiguous", async (_label, response) => {
    harness.fetch
      .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
      .mockResolvedValueOnce(response());
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });
    await service.connect({ baseUrl: BASE_URL, macaroon: MACAROON, mnemonic: MNEMONIC });

    await expect(
      service.payInvoice({ bolt11: lightningBolt11Fixture(), requestId: "unreadable" }),
    ).rejects.toMatchObject({ code: "PAYMENT_AMBIGUOUS", ambiguous: true });
  });

  it.each([
    { error: { grpc_code: 2, message: "invoice expired" } },
    { error: { code: 2, message: "invoice expired" } },
  ])("reports the node's own refusal as a failure: %o", async (body) => {
    harness.fetch
      .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
      .mockResolvedValueOnce(jsonResponse(body, { status: 500 }));
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });
    await service.connect({ baseUrl: BASE_URL, macaroon: MACAROON, mnemonic: MNEMONIC });

    await expect(
      service.payInvoice({ bolt11: lightningBolt11Fixture(), requestId: "refused" }),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("looks a payment up by the URL-safe base64 of its hash", async () => {
    harness.fetch
      .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 5 } }, { status: 404 }));
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });
    await service.connect({ baseUrl: BASE_URL, macaroon: MACAROON, mnemonic: MNEMONIC });

    await service.lookupPayment({
      paymentHash: "62f1b470511bcee1b73afdc96b3d76bfa9412447e52df0ed22032ec5c4ff610e",
    });
    expect(harness.fetch.mock.calls[1]?.[0]).toContain(
      "/v2/router/track/YvG0cFEbzuG3Ov3Jaz12v6lBJEflLfDtIgMuxcT_YQ4=?no_inflight_updates=true",
    );
  });

  it("does not accept another payment's result", async () => {
    const other = `{"result":{"status":"SUCCEEDED","payment_hash":"${"ab".repeat(32)}"}}\n`;
    harness.fetch
      .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
      .mockResolvedValueOnce(ndjsonResponse(other))
      .mockResolvedValueOnce(ndjsonResponse(other));
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });
    await service.connect({ baseUrl: BASE_URL, macaroon: MACAROON, mnemonic: MNEMONIC });

    await expect(
      service.payInvoice({ bolt11: lightningBolt11Fixture(), requestId: "other-hash" }),
    ).rejects.toMatchObject({ code: "PAYMENT_AMBIGUOUS", ambiguous: true });
    await expect(
      service.lookupPayment({ paymentHash: LIGHTNING_TEST_PAYMENT_HASH }),
    ).rejects.toMatchObject({ code: "UNKNOWN" });
  });

  it("preserves an explicit HTTP rejection instead of marking it ambiguous", async () => {
    harness.fetch
      .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
      .mockResolvedValueOnce(
        jsonResponse({ code: 3, message: "invalid request" }, { status: 400 }),
      );
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });
    await service.connect({ baseUrl: BASE_URL, macaroon: MACAROON, mnemonic: MNEMONIC });

    await expect(
      service.payInvoice({ bolt11: lightningBolt11Fixture(), requestId: "explicit-http-error" }),
    ).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
      retryable: false,
      ambiguous: false,
    });
  });

  it("returns not-found for a missing invoice lookup without surfacing provider bodies", async () => {
    harness.fetch
      .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
      .mockResolvedValueOnce(jsonResponse({ error: "provider-body-token" }, { status: 404 }));
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });
    await service.connect({
      baseUrl: BASE_URL,
      macaroon: MACAROON,
      mnemonic: MNEMONIC,
    });

    await expect(
      service.lookupInvoice({ paymentHash: LIGHTNING_TEST_PAYMENT_HASH }),
    ).resolves.toEqual({
      paymentHash: LIGHTNING_TEST_PAYMENT_HASH,
      status: "not-found",
    });
  });

  it("merges LND invoice and payment history, keeping only hash-bound preimages", async () => {
    const invoice = lightningBolt11Fixture({ hrp: "lnbcrt100n" });
    harness.fetch
      .mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()))
      .mockResolvedValueOnce(
        jsonResponse({
          invoices: [
            {
              r_hash_str: LIGHTNING_TEST_PAYMENT_HASH,
              payment_request: invoice,
              memo: "deposit",
              state: "SETTLED",
              creation_date: "1700000100",
              settle_date: "1700000105",
              expiry: "3600",
              value_msat: "10000",
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          payments: [
            {
              payment_hash: "ab".repeat(32),
              status: "SUCCEEDED",
              value_msat: "5000",
              fee_msat: "1000",
              creation_time_ns: "1700000200000000000",
              payment_preimage: "00".repeat(32),
            },
            {
              payment_hash: LIGHTNING_TEST_PAYMENT_HASH,
              status: "SUCCEEDED",
              value_msat: "3000",
              creation_time_ns: "1700000300000000000",
              payment_preimage: LIGHTNING_TEST_PREIMAGE,
            },
          ],
        }),
      );
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });
    await service.connect({
      baseUrl: BASE_URL,
      macaroon: MACAROON,
      mnemonic: MNEMONIC,
    });

    await expect(service.listHistory({ limit: 10 })).resolves.toEqual({
      supported: true,
      complete: true,
      items: [
        {
          direction: "outgoing",
          paymentHash: LIGHTNING_TEST_PAYMENT_HASH,
          amountMsat: "3000",
          amountSats: "3",
          status: "succeeded",
          createdAtUnixSeconds: 1_700_000_300,
          preimage: LIGHTNING_TEST_PREIMAGE,
        },
        {
          direction: "outgoing",
          paymentHash: "ab".repeat(32),
          amountMsat: "5000",
          amountSats: "5",
          feeMsat: "1000",
          feeSats: "1",
          status: "succeeded",
          createdAtUnixSeconds: 1_700_000_200,
        },
        {
          direction: "incoming",
          paymentHash: LIGHTNING_TEST_PAYMENT_HASH,
          amountMsat: "10000",
          amountSats: "10",
          description: "deposit",
          status: "paid",
          createdAtUnixSeconds: 1_700_000_100,
          expiresAtUnixSeconds: 1_700_003_700,
          settledAtUnixSeconds: 1_700_000_105,
        },
      ],
    });
  });

  it("restores from the encrypted bundle and clears only the LND credential on disconnect", async () => {
    harness.load.mockResolvedValueOnce({
      baseUrl: "https://lnd.kaleidoswap.test:8080",
      macaroon: MACAROON,
    });
    harness.fetch.mockResolvedValueOnce(jsonResponse(regtestGetInfoResponse()));
    const service = new LightningLndService({
      fetchImpl: harness.fetch,
      nowUnixSeconds: harness.nowUnixSeconds,
    });

    await expect(service.restore(MNEMONIC)).resolves.toMatchObject({
      configured: true,
      connected: true,
      network: "regtest",
    });
    expect(harness.load).toHaveBeenCalledWith(MNEMONIC);
    expect(harness.save).not.toHaveBeenCalled();

    await expect(service.disconnect({ forget: true })).resolves.toEqual({
      configured: false,
      connected: false,
    });
    expect(harness.clear).toHaveBeenCalledOnce();
  });
});
