import { beforeEach, describe, expect, it, vi } from "vitest";

// Loads the real page script against a stand-in `window` whose postMessage
// answers the way content.ts does, so the codes a dApp catches are the ones
// window.rgb actually produces.

type Reply = { payload?: Record<string, unknown>; error?: { message: string; code?: string } };
type RgbProvider = {
  enable(): Promise<void>;
  blindReceive(args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  witnessReceive(args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  createUtxos(args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  signPsbt(psbt: string, opts?: { finalize?: boolean }): Promise<Record<string, unknown>>;
  signMessage(message: string): Promise<{ signature: string; origin: string }>;
  getReverseSwap(swapId: string): Promise<Record<string, unknown>>;
  getBtcBalance(): Promise<Record<string, unknown>>;
  getAssetBalance(assetId: string): Promise<unknown>;
};

const ORIGIN = "https://dapp.example";

async function loadProvider(answer: (type: string, params: Record<string, unknown>) => Reply) {
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  const requests: Array<{ type: string; params: Record<string, unknown> }> = [];
  win.location = { origin: ORIGIN };
  win.postMessage = (data: Record<string, unknown>) => {
    if (data.type !== "RGB_LIGHTNING_REQUEST") return;
    const { type, params } = data.payload as { type: string; params: Record<string, unknown> };
    requests.push({ type, params });
    const reply = type === "RGB_ENABLE" ? { payload: { enabled: true } } : answer(type, params);
    queueMicrotask(() => {
      const event = new MessageEvent("message", {
        origin: ORIGIN,
        data: {
          application: "KaleidoSwap",
          type: "RGB_LIGHTNING_RESPONSE",
          requestId: data.requestId,
          ...reply,
        },
      });
      Object.defineProperty(event, "source", { value: win });
      win.dispatchEvent(event);
    });
  };
  vi.stubGlobal("window", win);
  vi.resetModules();
  await import("@/injected");
  const rgb = win.rgb as RgbProvider;
  await rgb.enable();
  return { rgb, requests };
}

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  return p.then(
    () => undefined,
    (err: { code?: string }) => err.code,
  );
}

describe("window.rgb rejection codes", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends no asset id for an any-asset blindReceive and returns the confirmations used", async () => {
    const { rgb, requests } = await loadProvider(() => ({
      payload: { invoice: "rgb:~/~/bcrt:utxob:x", recipientId: "utxob:x", minConfirmations: 3 },
    }));
    await expect(rgb.blindReceive()).resolves.toMatchObject({
      invoice: "rgb:~/~/bcrt:utxob:x",
      minConfirmations: 3,
    });
    const sent = requests.find((r) => r.type === "CREATE_RGB_INVOICE");
    expect(sent?.params.assetId).toBeUndefined();
  });

  it("asks for a witness invoice from witnessReceive and a blinded one from blindReceive", async () => {
    const { rgb, requests } = await loadProvider(() => ({
      payload: { invoice: "rgb:~/~/bcrt:wvout:x", recipientId: "wvout:x" },
    }));
    await expect(rgb.witnessReceive({ amount: 5 })).resolves.toMatchObject({
      invoice: "rgb:~/~/bcrt:wvout:x",
    });
    await rgb.blindReceive({ amount: 5 });
    const sent = requests.filter((r) => r.type === "CREATE_RGB_INVOICE");
    expect(sent[0]?.params).toMatchObject({ amount: 5, witness: true });
    expect(sent[1]?.params).not.toHaveProperty("witness");
  });

  it("forwards createUtxos params and normalizes the result", async () => {
    const { rgb, requests } = await loadProvider(() => ({
      payload: { created: 2, size: 5000, feeRate: 3 },
    }));
    await expect(rgb.createUtxos({ num: 2, size: 5000 })).resolves.toEqual({
      created: 2,
      size: 5000,
      feeRate: 3,
    });
    const sent = requests.find((r) => r.type === "RGB_CREATE_UTXOS");
    expect(sent?.params).toMatchObject({ num: 2, size: 5000 });
  });

  it("passes UNSAFE_PSBT through from signPsbt", async () => {
    const { rgb, requests } = await loadProvider(() => ({
      error: { message: "colored input", code: "UNSAFE_PSBT" },
    }));
    expect(await codeOf(rgb.signPsbt("cHNidP8=", { finalize: true }))).toBe("UNSAFE_PSBT");
    expect(requests.find((r) => r.type === "RGB_SIGN_PSBT")?.params).toEqual({
      psbt: "cHNidP8=",
      finalize: true,
    });
  });

  it("returns the signature and its origin from signMessage", async () => {
    const { rgb, requests } = await loadProvider(() => ({
      payload: { signature: "signature", origin: ORIGIN },
    }));
    await expect(rgb.signMessage("challenge")).resolves.toEqual({
      signature: "signature",
      origin: ORIGIN,
    });
    expect(requests.find((r) => r.type === "RGB_SIGN_MESSAGE")?.params).toEqual({
      message: "challenge",
    });
  });

  it("rejects a signMessage response without the calling origin", async () => {
    const { rgb } = await loadProvider(() => ({ payload: { signature: "signature" } }));
    expect(await codeOf(rgb.signMessage("challenge"))).toBe("INTERNAL_ERROR");
  });

  it("reports an unknown free-UTXO count as null", async () => {
    const { rgb } = await loadProvider(() => ({
      payload: { vanilla: { settled: 1, future: 2, spendable: 1 }, colored: {} },
    }));
    await expect(rgb.getBtcBalance()).resolves.toEqual({
      vanilla: { settled: 1, future: 2, spendable: 1 },
      colored: { settled: 0, future: 0, spendable: 0 },
      freeColorableUtxos: null,
    });
  });

  it("passes NO_AVAILABLE_UTXOS through so a page can offer createUtxos", async () => {
    const { rgb } = await loadProvider(() => ({
      error: { message: "no free UTXO", code: "NO_AVAILABLE_UTXOS" },
    }));
    expect(await codeOf(rgb.blindReceive())).toBe("NO_AVAILABLE_UTXOS");
  });

  it("preserves SWAP_NOT_FOUND when the site asks for a swap it does not own", async () => {
    const { rgb } = await loadProvider(() => ({
      error: { message: "No such swap for this site", code: "SWAP_NOT_FOUND" },
    }));
    expect(await codeOf(rgb.getReverseSwap("other-id"))).toBe("SWAP_NOT_FOUND");
  });

  it.each([
    ["ASSET_NOT_FOUND", "ASSET_NOT_FOUND"],
    ["INVALID_PARAMS", "INVALID_PARAMS"],
    ["USER_REJECTED", "USER_REJECTED"],
    // wallet-engine ProtocolError codes the bridge forwards verbatim
    ["NO_ASSET", "ASSET_NOT_FOUND"],
    ["BAD_REQUEST", "INVALID_PARAMS"],
    ["INVALID_REQUEST", "INVALID_PARAMS"],
    ["CONNECTION_ERROR", "INTERNAL_ERROR"],
    [undefined, "INTERNAL_ERROR"],
  ])("maps a bridge code %s to %s", async (bridgeCode, expected) => {
    const { rgb } = await loadProvider(() => ({
      error: { message: "boom", ...(bridgeCode ? { code: bridgeCode } : {}) },
    }));
    expect(await codeOf(rgb.blindReceive({ assetId: "rgb:abc" }))).toBe(expected);
    expect(await codeOf(rgb.getAssetBalance("rgb:abc"))).toBe(expected);
  });
});
