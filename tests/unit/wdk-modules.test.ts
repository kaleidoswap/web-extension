import { describe, expect, it, vi } from "vitest";
import {
  hasWdkModule,
  isWdkModuleRegistrySealed,
  registerWdkModule,
} from "@kaleidoswap/wallet-engine/adapters/wdk";
import { registerAndSealWdkModules } from "@/background/wdk-modules";

vi.mock("@/protocols/rgb-l1/wasm-loader", () => ({
  loadRgbLibWasmModule: vi.fn(async () => ({})),
}));

describe("registerAndSealWdkModules", () => {
  it("registers the host modules, then refuses later registrations", () => {
    registerAndSealWdkModules();

    expect(hasWdkModule("kaleidoswap/arkade")).toBe(true);
    expect(hasWdkModule("@utexo/rgb-lib-wasm")).toBe(true);
    expect(isWdkModuleRegistrySealed()).toBe(true);
    expect(() => registerWdkModule("@utexo/rgb-lib-wasm", () => ({}))).toThrow(/sealed/);
  });

  it("is a no-op once sealed", () => {
    expect(() => registerAndSealWdkModules()).not.toThrow();
  });
});
