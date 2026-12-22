import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The module reads VITE_WEB3FORMS_ACCESS_KEY at module-load time into a const,
// so we need a fresh import per env-state to exercise both transports.
// `vi.resetModules()` evicts the cached module; `vi.stubEnv` mutates process.env
// for the next import.
async function loadModule() {
  return import("@/lib/feedback-transport");
}

describe("feedback-transport — mailto branch (no access key)", () => {
  let opened: { url: string; target?: string; features?: string } | null = null;

  beforeEach(async () => {
    opened = null;
    vi.resetModules();
    vi.stubEnv("VITE_WEB3FORMS_ACCESS_KEY", "");
    // jsdom isn't loaded here — provide a tiny window.open stub.
    (globalThis as { window?: { open: typeof window.open } }).window = {
      open: ((url: string, target?: string, features?: string) => {
        opened = { url: String(url), target, features };
        return null;
      }) as typeof window.open,
    } as Window & typeof globalThis;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete (globalThis as { window?: unknown }).window;
  });

  it("getActiveTransport returns 'mailto'", async () => {
    const { getActiveTransport } = await loadModule();
    expect(getActiveTransport()).toBe("mailto");
  });

  it("submitFeedback opens a mailto: URL and resolves ok:true", async () => {
    const { submitFeedback, FEEDBACK_EMAIL } = await loadModule();
    const result = await submitFeedback({
      name: "Alice",
      email: "alice@example.com",
      message: "hi there",
    });
    expect(result).toEqual({ ok: true });
    expect(opened?.url).toContain(`mailto:${FEEDBACK_EMAIL}`);
    expect(opened?.url).toContain("subject=");
    // Subject default is "KaleidoSwap feedback from Alice"
    expect(decodeURIComponent(opened!.url)).toContain("KaleidoSwap feedback from Alice");
    expect(decodeURIComponent(opened!.url)).toContain("hi there");
    expect(opened?.features).toContain("noopener");
  });

  it("uses the email when name is missing for the default subject", async () => {
    const { submitFeedback } = await loadModule();
    await submitFeedback({ name: "", email: "alice@example.com", message: "x" });
    expect(decodeURIComponent(opened!.url)).toContain(
      "KaleidoSwap feedback from alice@example.com",
    );
  });

  it("honours a caller-supplied subject", async () => {
    const { submitFeedback } = await loadModule();
    await submitFeedback({
      name: "Alice",
      email: "a@b.c",
      message: "x",
      subject: "Custom subject line",
    });
    expect(decodeURIComponent(opened!.url)).toContain("Custom subject line");
  });

  it("appends a 'Diagnostics (already redacted)' block when provided", async () => {
    const { submitFeedback } = await loadModule();
    await submitFeedback({
      name: "Alice",
      email: "a@b.c",
      message: "see attached",
      diagnostics: "REDACTED LOG LINE 1\nREDACTED LOG LINE 2",
    });
    const body = decodeURIComponent(opened!.url);
    expect(body).toContain("Diagnostics (already redacted):");
    expect(body).toContain("REDACTED LOG LINE 1");
    expect(body).toContain("REDACTED LOG LINE 2");
  });

  it("does not include a diagnostics block when none is supplied", async () => {
    const { submitFeedback } = await loadModule();
    await submitFeedback({ name: "Alice", email: "a@b.c", message: "plain" });
    expect(decodeURIComponent(opened!.url)).not.toContain("Diagnostics");
    expect(decodeURIComponent(opened!.url)).not.toContain("---");
  });
});

describe("feedback-transport — web3forms branch (access key set)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_WEB3FORMS_ACCESS_KEY", "test-access-key-abc123");
    fetchMock.mockReset();
    (globalThis as { fetch?: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  it("getActiveTransport returns 'web3forms'", async () => {
    const { getActiveTransport } = await loadModule();
    expect(getActiveTransport()).toBe("web3forms");
  });

  it("submits the JSON payload to the Web3Forms endpoint", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });

    const { submitFeedback } = await loadModule();
    const result = await submitFeedback({
      name: "Alice",
      email: "alice@example.com",
      message: "hello",
    });

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.web3forms.com/submit");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");

    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.access_key).toBe("test-access-key-abc123");
    expect(body.name).toBe("Alice");
    expect(body.email).toBe("alice@example.com");
    expect(body.message).toBe("hello");
    expect(body.from_name).toBe("KaleidoSwap Extension");
    // Honeypot field — must be present and empty so humans pass; bots that
    // auto-fill all inputs are filtered out by Web3Forms.
    expect(body.botcheck).toBe("");
    expect(body.subject).toContain("Alice");
  });

  it("appends diagnostics inside the message body with a redaction banner", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });

    const { submitFeedback } = await loadModule();
    await submitFeedback({
      name: "Alice",
      email: "a@b.c",
      message: "see attached",
      diagnostics: "log line A\nlog line B",
    });

    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as {
      message: string;
    };
    expect(body.message).toContain("see attached");
    expect(body.message).toContain("--- diagnostics (already redacted) ---");
    expect(body.message).toContain("log line A");
    expect(body.message).toContain("log line B");
  });

  it("truncates oversize diagnostics to the tail and marks the banner", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });

    // 35_000 chars; cap is 30_000 → the first 5_000 should be dropped.
    const head = "HEADHEADHEAD-" + "x".repeat(4_987);
    const tail = "y".repeat(30_000);
    const oversize = head + tail;
    expect(oversize.length).toBe(35_000);

    const { submitFeedback } = await loadModule();
    await submitFeedback({
      name: "Alice",
      email: "a@b.c",
      message: "msg",
      diagnostics: oversize,
    });

    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as {
      message: string;
    };
    expect(body.message).toContain("truncated to last 30000 chars");
    expect(body.message).toContain(tail.slice(-100));
    expect(body.message).not.toContain("HEADHEADHEAD");
  });

  it("returns ok:false with the response text on a non-2xx HTTP response", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
      text: () => Promise.resolve("upstream down"),
    });

    const { submitFeedback } = await loadModule();
    const result = await submitFeedback({
      name: "x",
      email: "x@x",
      message: "x",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("503");
    expect(result.error).toContain("upstream down");
  });

  it("falls back to statusText when the response body can't be read", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      text: () => Promise.reject(new Error("body read failed")),
    });

    const { submitFeedback } = await loadModule();
    const result = await submitFeedback({
      name: "x",
      email: "x@x",
      message: "x",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("500");
    expect(result.error).toContain("Internal Server Error");
  });

  it("returns ok:false when Web3Forms responds 200 but rejects the submission", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: false, message: "spam detected" }),
    });

    const { submitFeedback } = await loadModule();
    const result = await submitFeedback({
      name: "x",
      email: "x@x",
      message: "x",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("spam detected");
  });

  it("falls back to a generic error when Web3Forms rejects without a message", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: false }),
    });

    const { submitFeedback } = await loadModule();
    const result = await submitFeedback({
      name: "x",
      email: "x@x",
      message: "x",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("Web3Forms rejected the submission");
  });

  it.each(["", "<html>OK</html>", "{}", '{"success":"true"}'])(
    "requires a positive provider acknowledgement for %j",
    async (body) => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => JSON.parse(body),
      });

      const { submitFeedback } = await loadModule();
      const result = await submitFeedback({
        name: "x",
        email: "x@x",
        message: "x",
      });
      expect(result).toEqual({ ok: false, error: "Web3Forms did not confirm the submission" });
    },
  );

  it("returns ok:false with the Error message on a network failure", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ENETUNREACH"));

    const { submitFeedback } = await loadModule();
    const result = await submitFeedback({
      name: "x",
      email: "x@x",
      message: "x",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("ENETUNREACH");
  });

  it("returns a 'Network error' fallback when a non-Error is thrown", async () => {
    fetchMock.mockRejectedValueOnce("string thrown");
    const { submitFeedback } = await loadModule();
    const result = await submitFeedback({
      name: "x",
      email: "x@x",
      message: "x",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("Network error");
  });
});
