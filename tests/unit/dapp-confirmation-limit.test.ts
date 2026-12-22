import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import { withDappConfirmationLimit } from "@/background/dapp-confirmation-limit";

const origin = "https://app.example";
const limited = { code: "CONFIRMATION_RATE_LIMITED" };

describe("dApp confirmation rate", () => {
  beforeEach(() => clearStorage());
  afterEach(() => vi.useRealTimers());

  it("limits repeated prompts from the same origin without hitting the global cap", async () => {
    vi.useFakeTimers();
    const confirm = vi.fn().mockResolvedValue(false);
    for (let i = 0; i < 4; i++) await withDappConfirmationLimit(origin, confirm);
    await expect(withDappConfirmationLimit(origin, confirm)).rejects.toMatchObject(limited);
    await withDappConfirmationLimit("https://other.example", confirm);
    vi.setSystemTime(Date.now() + 30_000);
    await withDappConfirmationLimit(origin, confirm);
    expect(confirm).toHaveBeenCalledTimes(6);
  });

  it("limits prompts across distinct origins", async () => {
    vi.useFakeTimers();
    const confirm = vi.fn().mockResolvedValue(false);
    for (let i = 0; i < 8; i++)
      await withDappConfirmationLimit(`https://site${i}.example`, confirm);
    await expect(withDappConfirmationLimit(origin, confirm)).rejects.toMatchObject(limited);
    expect(confirm).toHaveBeenCalledTimes(8);
  });

  it("keeps only one dApp action open across origins and releases the slot on failure", async () => {
    let finish!: (error: Error) => void;
    const first = withDappConfirmationLimit(
      origin,
      () =>
        new Promise((_, reject) => {
          finish = reject;
        }),
    );
    const rejected = expect(first).rejects.toThrow("Popup failed");
    const another = vi.fn().mockResolvedValue(false);
    const queued = withDappConfirmationLimit("https://other.example", another);
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(another).not.toHaveBeenCalled();
    finish(new Error("Popup failed"));
    await rejected;
    await queued;
    expect(another).toHaveBeenCalledOnce();
  });
});
