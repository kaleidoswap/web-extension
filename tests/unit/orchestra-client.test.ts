import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The module reads `VITE_FLASHNET_ORCHESTRA_KEY` at module-load time, so each
// describe block re-imports after stubbing the env it expects (no-key path vs
// key-present path). Same trick as feedback-transport.test.ts.
async function loadModule() {
  return import("@/protocols/spark/orchestra-client");
}

const BASE_URL = "https://orchestration.flashnet.xyz";

describe("orchestra-client — no API key (anonymous requests)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_FLASHNET_ORCHESTRA_KEY", "");
    fetchMock.mockReset();
    (globalThis as { fetch?: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  describe("getRoutes", () => {
    it("unwraps the canonical { routes: [...] } envelope", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            routes: [
              { sourceChain: "ethereum", sourceAsset: "USDT" },
              { sourceChain: "polygon", sourceAsset: "USDC" },
            ],
          }),
      });

      const { getRoutes } = await loadModule();
      const routes = await getRoutes();
      expect(routes).toHaveLength(2);
      expect(routes[0]).toMatchObject({ sourceChain: "ethereum" });

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${BASE_URL}/v1/orchestration/routes`);
      expect(init.method).toBe("GET");
      // No Authorization header when API key isn't set
      expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    });

    it("accepts a flat array response too (defensive)", async () => {
      // Older or newer API revisions; the client supports both forms.
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([{ sourceChain: "spark", sourceAsset: "BTC" }]),
      });

      const { getRoutes } = await loadModule();
      const routes = await getRoutes();
      expect(routes).toEqual([{ sourceChain: "spark", sourceAsset: "BTC" }]);
    });
  });

  describe("getEstimate", () => {
    it("encodes all 5 identifier fields as query params and hits the estimate endpoint", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ estimatedOut: "950" }),
      });

      const { getEstimate } = await loadModule();
      const out = await getEstimate({
        sourceChain: "ethereum",
        sourceAsset: "USDT",
        destinationChain: "spark",
        destinationAsset: "USDB",
        amount: "1000",
      });
      expect(out).toMatchObject({ estimatedOut: "950" });

      const url = new URL((fetchMock.mock.calls[0] as [string, RequestInit])[0]);
      expect(url.pathname).toBe("/v1/orchestration/estimate");
      expect(url.searchParams.get("sourceChain")).toBe("ethereum");
      expect(url.searchParams.get("sourceAsset")).toBe("USDT");
      expect(url.searchParams.get("destinationChain")).toBe("spark");
      expect(url.searchParams.get("destinationAsset")).toBe("USDB");
      expect(url.searchParams.get("amount")).toBe("1000");
    });

    it("preserves raw integer amounts above Number.MAX_SAFE_INTEGER in the query", async () => {
      const rawAmount = "9007199254740993";
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ estimatedOut: rawAmount }),
      });

      const { getEstimate } = await loadModule();
      const out = await getEstimate({
        sourceChain: "spark",
        sourceAsset: "USDB",
        destinationChain: "base",
        destinationAsset: "USDC",
        amount: rawAmount,
      });

      const url = new URL((fetchMock.mock.calls[0] as [string, RequestInit])[0]);
      expect(url.searchParams.get("amount")).toBe(rawAmount);
      expect(out.estimatedOut).toBe(rawAmount);
    });

    it("skips undefined query params instead of stringifying them", async () => {
      // The request() helper checks `if (v !== undefined)`. Make sure that
      // means an omitted optional doesn't show up as `?key=undefined`.
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({}),
      });

      const { getEstimate } = await loadModule();
      await getEstimate({
        sourceChain: "ethereum",
        sourceAsset: "USDT",
        destinationChain: "spark",
        destinationAsset: "USDB",
        amount: "1000",
      });
      const url = (fetchMock.mock.calls[0] as [string, RequestInit])[0];
      expect(url).not.toContain("undefined");
    });
  });

  describe("error handling", () => {
    it("throws a labeled error on non-2xx with body text appended", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: () => Promise.resolve("upstream down"),
      });

      const { getRoutes } = await loadModule();
      await expect(getRoutes()).rejects.toThrow(
        /Orchestra API GET \/v1\/orchestration\/routes failed \(503\): upstream down/,
      );
    });

    it("still labels the error when the body can't be read", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: () => Promise.reject(new Error("body read failed")),
      });

      const { getRoutes } = await loadModule();
      await expect(getRoutes()).rejects.toThrow(/failed \(500\)/);
    });
  });
});

describe("orchestra-client — API key present (authenticated + idempotent)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_FLASHNET_ORCHESTRA_KEY", "test-orchestra-key-123");
    fetchMock.mockReset();
    (globalThis as { fetch?: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  describe("createQuote", () => {
    it("POSTs the body with auth + idempotency headers + default slippageBps", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            quoteId: "q-1",
            depositAddress: "sp1qexample",
          }),
      });

      const { createQuote } = await loadModule();
      await createQuote({
        sourceChain: "ethereum",
        sourceAsset: "USDT",
        destinationChain: "spark",
        destinationAsset: "USDB",
        amount: "1000",
        recipientAddress: "sp1qexample",
      });

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${BASE_URL}/v1/orchestration/quote`);
      expect(init.method).toBe("POST");
      const headers = init.headers as Record<string, string>;
      expect(headers["Content-Type"]).toBe("application/json");
      expect(headers.Authorization).toBe("Bearer test-orchestra-key-123");
      expect(headers["X-Idempotency-Key"]).toMatch(/^quote:create:/);

      const body = JSON.parse(String(init.body));
      // Default slippageBps is 100 when caller omits it — locks in the
      // documented "1% default slippage" behavior so a future inline-
      // edit doesn't silently change the default.
      expect(body.slippageBps).toBe(100);
    });

    it("preserves raw integer amounts above Number.MAX_SAFE_INTEGER in the body and response", async () => {
      const rawAmount = "9007199254740993";
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            quoteId: "q-precision",
            depositAddress: "spark1precision",
            amountIn: rawAmount,
          }),
      });

      const { createQuote } = await loadModule();
      const quote = await createQuote({
        sourceChain: "spark",
        sourceAsset: "USDB",
        destinationChain: "base",
        destinationAsset: "USDC",
        amount: rawAmount,
        recipientAddress: "0xprecision",
      });

      const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
      expect(body.amount).toBe(rawAmount);
      expect(quote.amountIn).toBe(rawAmount);
    });

    it("honours an explicit slippageBps override", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({}),
      });

      const { createQuote } = await loadModule();
      await createQuote({
        sourceChain: "ethereum",
        sourceAsset: "USDT",
        destinationChain: "spark",
        destinationAsset: "USDB",
        amount: "1000",
        recipientAddress: "sp1qexample",
        slippageBps: 50,
      });

      const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
      expect(body.slippageBps).toBe(50);
    });

    it("uses a unique X-Idempotency-Key per call", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({}),
      });

      const { createQuote } = await loadModule();
      const params = {
        sourceChain: "ethereum",
        sourceAsset: "USDT",
        destinationChain: "spark",
        destinationAsset: "USDB",
        amount: "1000",
        recipientAddress: "sp1qexample",
      };
      await createQuote(params);
      await createQuote(params);

      const key1 = (
        (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>
      )["X-Idempotency-Key"];
      const key2 = (
        (fetchMock.mock.calls[1] as [string, RequestInit])[1].headers as Record<string, string>
      )["X-Idempotency-Key"];
      expect(key1).not.toBe(key2);
    });
  });

  describe("getOrder", () => {
    it("sends quoteId in query params + auth header", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ quote: null, order: null }),
      });

      const { getOrder } = await loadModule();
      await getOrder("quote-1");

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const parsed = new URL(url);
      expect(parsed.pathname).toBe("/v1/orchestration/order");
      expect(parsed.searchParams.get("quoteId")).toBe("quote-1");
      expect((init.headers as Record<string, string>).Authorization).toBe(
        "Bearer test-orchestra-key-123",
      );
    });
  });

  describe("submitOrder", () => {
    it("POSTs the full params object as body, with auth + idempotency", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ orderId: "ord-1", status: "processing" }),
      });

      const { submitOrder } = await loadModule();
      const params = {
        quoteId: "q-1",
        txHash: "0xabc",
        sourceAddress: "0xfeed",
      };
      const out = await submitOrder(params);
      expect(out).toEqual({ orderId: "ord-1", status: "processing" });

      const init = (fetchMock.mock.calls[0] as [string, RequestInit])[1];
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>)["X-Idempotency-Key"]).toMatch(/^submit:/);
      expect(JSON.parse(String(init.body))).toEqual(params);
    });

    it("passes through the per-order readToken from the response", async () => {
      // The live API returns a readToken that client keys need to read status.
      // Losing it strands the order untrackable (the 403 read_token_required bug).
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({ orderId: "ord-1", status: "processing", readToken: "rt_abc" }),
      });

      const { submitOrder } = await loadModule();
      const out = await submitOrder({ quoteId: "q-1", sparkTxHash: "spark-tx" });
      expect(out.readToken).toBe("rt_abc");
    });
  });

  describe("getStatus", () => {
    it("picks id over quoteId over txHash when multiple are supplied", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: "x", status: "processing", createdAt: "" }),
      });

      const { getStatus } = await loadModule();
      await getStatus({ id: "id-1", quoteId: "q-1", txHash: "0xabc" });

      const url = new URL((fetchMock.mock.calls[0] as [string, RequestInit])[0]);
      expect(url.searchParams.get("id")).toBe("id-1");
      expect(url.searchParams.get("quoteId")).toBeNull();
      expect(url.searchParams.get("txHash")).toBeNull();
    });

    it("falls back to quoteId when id isn't given", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: "x", status: "processing", createdAt: "" }),
      });

      const { getStatus } = await loadModule();
      await getStatus({ quoteId: "q-1", txHash: "0xabc" });

      const url = new URL((fetchMock.mock.calls[0] as [string, RequestInit])[0]);
      expect(url.searchParams.get("quoteId")).toBe("q-1");
      expect(url.searchParams.get("txHash")).toBeNull();
    });

    it("sends the readToken query param when provided (client-key status read)", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: "x", status: "processing", createdAt: "" }),
      });

      const { getStatus } = await loadModule();
      await getStatus({ id: "ord-1", readToken: "rt_abc" });

      const url = new URL((fetchMock.mock.calls[0] as [string, RequestInit])[0]);
      expect(url.searchParams.get("id")).toBe("ord-1");
      expect(url.searchParams.get("readToken")).toBe("rt_abc");
    });

    it("omits the readToken param entirely when not provided", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: "x", status: "processing", createdAt: "" }),
      });

      const { getStatus } = await loadModule();
      await getStatus({ id: "ord-1" });

      const url = (fetchMock.mock.calls[0] as [string, RequestInit])[0];
      expect(url).not.toContain("readToken");
    });

    it("falls back to txHash when neither id nor quoteId is given", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: "x", status: "processing", createdAt: "" }),
      });

      const { getStatus } = await loadModule();
      await getStatus({ txHash: "0xabc" });

      const url = new URL((fetchMock.mock.calls[0] as [string, RequestInit])[0]);
      expect(url.searchParams.get("txHash")).toBe("0xabc");
    });

    it("returns a flat OrchestraOrder response as-is", async () => {
      // Older API shape: response IS the order
      const flat = {
        id: "ord-1",
        quoteId: "q-1",
        status: "completed" as const,
        createdAt: "2024-01-01T00:00:00Z",
      };
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(flat),
      });

      const { getStatus } = await loadModule();
      const out = await getStatus({ id: "ord-1" });
      expect(out).toEqual(flat);
    });

    it("unwraps the wrapped { order, stages } shape", async () => {
      // Newer API shape — without this defensive unwrap, callers see
      // `status: undefined` and the bridge tracking poller silently
      // strands the UI on a stale status.
      const wrapped = {
        order: {
          id: "ord-2",
          quoteId: "q-2",
          status: "completed",
          createdAt: "2024-01-02T00:00:00Z",
        },
        stages: [
          { name: "bridging", state: "completed" },
          { name: "delivering", state: "completed" },
        ],
      };
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(wrapped),
      });

      const { getStatus } = await loadModule();
      const out = await getStatus({ id: "ord-2" });
      expect(out.id).toBe("ord-2");
      expect(out.status).toBe("completed");
      // Stages attached so the progress UI doesn't need a second request.
      expect(out.stages).toEqual(wrapped.stages);
    });

    it("unwraps even when stages is missing on the wrapped form", async () => {
      const wrapped = {
        order: {
          id: "ord-3",
          quoteId: "q-3",
          status: "processing",
          createdAt: "2024-01-03T00:00:00Z",
        },
      };
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(wrapped),
      });

      const { getStatus } = await loadModule();
      const out = await getStatus({ id: "ord-3" });
      expect(out.id).toBe("ord-3");
      expect(out.status).toBe("processing");
    });
  });
  describe("origin_required (403)", () => {
    // Client keys (fnp_*) reject any authed request that arrives without an
    // Origin header. `fetch()` cannot set Origin (forbidden header name), so it
    // is injected by a declarativeNetRequest rule in the background; when that
    // injection isn't in effect every status poll 403s. This must surface as a
    // distinct error, NOT as an auth failure — the key is fine.
    it("throws OrchestraOriginError rather than OrchestraAuthError", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: () =>
          Promise.resolve(
            JSON.stringify({
              error: { code: "origin_required", message: "Origin header is required for this key" },
            }),
          ),
      });

      const { getStatus, OrchestraOriginError, OrchestraAuthError, ORCHESTRA_ORIGIN_ERROR_CODE } =
        await loadModule();
      const err = await getStatus({ id: "ord-1" }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(OrchestraOriginError);
      expect(err).not.toBeInstanceOf(OrchestraAuthError);
      // The marker has to ride in `message`: only that survives the SW → popup hop.
      expect((err as Error).message).toContain(ORCHESTRA_ORIGIN_ERROR_CODE);
    });

    it("still reports a plain 403 as an auth failure", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: () => Promise.resolve(JSON.stringify({ error: { code: "forbidden" } })),
      });

      const { getStatus, OrchestraAuthError } = await loadModule();
      const err = await getStatus({ id: "ord-1" }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(OrchestraAuthError);
    });
  });

  describe("probeOriginHeader", () => {
    it("returns false when the API answers origin_required", async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: () => Promise.resolve('{"error":{"code":"origin_required"}}'),
      });
      const { probeOriginHeader } = await loadModule();
      await expect(probeOriginHeader()).resolves.toBe(false);
    });

    it("returns true once the request gets past the origin gate", async () => {
      // 403 read_token_required means the Origin check already passed.
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: () => Promise.resolve('{"error":{"code":"read_token_required"}}'),
      });
      const { probeOriginHeader } = await loadModule();
      await expect(probeOriginHeader()).resolves.toBe(true);
    });

    it("does not cry wolf on a network failure", async () => {
      fetchMock.mockRejectedValueOnce(new Error("Failed to fetch"));
      const { probeOriginHeader } = await loadModule();
      await expect(probeOriginHeader()).resolves.toBe(true);
    });
  });
});
