import { afterEach, describe, expect, it, vi } from "vitest";

async function loadInto(preset: Record<string, unknown>) {
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  win.location = { origin: "https://dapp.example" };
  win.postMessage = () => {};
  Object.assign(win, preset);
  const ready = vi.fn();
  win.addEventListener("kaleidoswap:ready", ready);
  vi.stubGlobal("window", win);
  vi.resetModules();
  await import("@/injected");
  return { win, ready };
}

type Namespace = Record<string, unknown> & { isKaleidoSwap: boolean };

describe("window.kaleidoswap", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes the same providers as the free generic keys", async () => {
    const { win, ready } = await loadInto({});
    const ks = win.kaleidoswap as Namespace;
    expect(ks.isKaleidoSwap).toBe(true);
    for (const key of ["webln", "webbtc", "bitcoin", "rgb", "nostr"]) {
      expect(ks[key]).toBeDefined();
      expect(ks[key]).toBe(win[key]);
    }
    expect(ready).toHaveBeenCalledOnce();
  });

  it("stays reachable when another wallet owns the generic keys", async () => {
    const other = { bitcoin: { isUnisat: true }, webln: { isAlby: true } };
    const { win } = await loadInto(other);
    const ks = win.kaleidoswap as Namespace;
    expect(win.bitcoin).toBe(other.bitcoin);
    expect(win.webln).toBe(other.webln);
    expect(ks.bitcoin).not.toBe(other.bitcoin);
    expect(ks.webln).not.toBe(other.webln);
    expect(typeof (ks.bitcoin as { connect: unknown }).connect).toBe("function");
    expect(typeof (ks.webln as { enable: unknown }).enable).toBe("function");
  });

  it("cannot be replaced or mutated by the page", async () => {
    const { win } = await loadInto({});
    const ks = win.kaleidoswap as Namespace;
    expect(() => {
      "use strict";
      win.kaleidoswap = {};
    }).toThrow();
    expect(win.kaleidoswap).toBe(ks);
    expect(Object.isFrozen(ks)).toBe(true);
  });

  it("is not announced when the page took the name first", async () => {
    const impostor = { isKaleidoSwap: true };
    const win = new EventTarget() as EventTarget & Record<string, unknown>;
    Object.defineProperty(win, "kaleidoswap", { value: impostor, configurable: false });
    win.location = { origin: "https://dapp.example" };
    win.postMessage = () => {};
    const ready = vi.fn();
    const rgbReady = vi.fn();
    win.addEventListener("kaleidoswap:ready", ready);
    win.addEventListener("rgb:ready", rgbReady);
    vi.stubGlobal("window", win);
    vi.resetModules();
    await import("@/injected");
    expect(win.kaleidoswap).toBe(impostor);
    expect(ready).not.toHaveBeenCalled();
    expect(rgbReady).toHaveBeenCalledOnce();
  });

  it("still announces the other providers when the name is a throwing getter", async () => {
    const win = new EventTarget() as EventTarget & Record<string, unknown>;
    Object.defineProperty(win, "kaleidoswap", {
      configurable: false,
      get() {
        throw new Error("trap");
      },
    });
    win.location = { origin: "https://dapp.example" };
    win.postMessage = () => {};
    const ready = vi.fn();
    const rgbReady = vi.fn();
    win.addEventListener("kaleidoswap:ready", ready);
    win.addEventListener("rgb:ready", rgbReady);
    vi.stubGlobal("window", win);
    vi.resetModules();
    await import("@/injected");
    expect(ready).not.toHaveBeenCalled();
    expect(rgbReady).toHaveBeenCalledOnce();
  });
});
