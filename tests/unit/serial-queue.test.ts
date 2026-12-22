import { describe, expect, it } from "vitest";

import { createSerialQueue } from "@/lib/runtime/serial-queue";

describe("createSerialQueue", () => {
  it("runs tasks in call order, one at a time", async () => {
    const run = createSerialQueue();
    const order: string[] = [];
    const first = run(async () => {
      order.push("first:start");
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push("first:end");
      return 1;
    });
    const second = run(async () => {
      order.push("second:start");
      return 2;
    });
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    expect(order).toEqual(["first:start", "first:end", "second:start"]);
  });

  it("reports a rejection to its caller without blocking later tasks", async () => {
    const run = createSerialQueue();
    const failing = run(async () => {
      throw new Error("boom");
    });
    const next = run(async () => "ok");
    await expect(failing).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });
});
