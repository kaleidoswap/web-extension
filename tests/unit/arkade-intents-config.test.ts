import { beforeEach, describe, expect, it, vi } from "vitest";
import { setArkadeIntentsConfig } from "@/background/arkade-intents";
import { clearStorage } from "./setup";

const manager = vi.hoisted(() => ({ dispose: vi.fn(async () => undefined) }));
vi.mock("@kaleidoswap/wallet-engine/adapters/arkade", async (original) => ({
  ...(await original<object>()),
  arkadeIntentsClientManager: manager,
}));

describe("changing the Arkade Intents solver", () => {
  beforeEach(async () => {
    clearStorage();
    vi.stubGlobal("chrome", { ...chrome, alarms: { create: vi.fn(), clear: vi.fn() } });
    await setArkadeIntentsConfig({ enabled: true, provider: "kaleidoswap" });
    manager.dispose.mockClear();
  });

  it.each([
    { provider: "arkade-labs" as const },
    { solverUrl: "https://solver.example" },
    { relays: ["wss://relay.example"] },
    { solverPubkey: "b".repeat(64) },
  ])("drops the client built for the old one: %o", async (update) => {
    await setArkadeIntentsConfig(update);
    expect(manager.dispose).toHaveBeenCalledOnce();
  });

  it("keeps the client when the solver stays the same", async () => {
    await setArkadeIntentsConfig({ enabled: true, provider: "kaleidoswap" });
    expect(manager.dispose).not.toHaveBeenCalled();
  });
});
