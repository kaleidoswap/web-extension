import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStorage } from "./setup";
import {
  SPARK_DEPOSIT_SWEEP_ALARM,
  startSparkDepositSweepAlarm,
  sweepSparkDeposits,
} from "@/background/spark-deposit-sweep";

const alarms = { get: vi.fn(), create: vi.fn(), clear: vi.fn() };
(globalThis as unknown as { chrome: { alarms: typeof alarms } }).chrome.alarms = alarms;

function managerWithSweep(sweep: ReturnType<typeof vi.fn>) {
  return {
    getAdapter: () => ({ isConnected: () => true, sweepSparkL1Deposits: sweep }),
  } as never;
}

beforeEach(async () => {
  await clearStorage();
  alarms.get.mockReset().mockResolvedValue(undefined);
  alarms.create.mockReset();
});

describe("startSparkDepositSweepAlarm", () => {
  it("creates the alarm when none is scheduled", async () => {
    await startSparkDepositSweepAlarm();
    expect(alarms.create).toHaveBeenCalledWith(SPARK_DEPOSIT_SWEEP_ALARM, expect.anything());
  });

  // Re-creating would reset the countdown on every service-worker cold start,
  // and each sweep costs one request per unused deposit address.
  it("leaves an already-scheduled alarm alone", async () => {
    alarms.get.mockResolvedValue({ name: SPARK_DEPOSIT_SWEEP_ALARM });
    await startSparkDepositSweepAlarm();
    expect(alarms.create).not.toHaveBeenCalled();
  });
});

describe("sweepSparkDeposits", () => {
  it("sweeps and reports claimed deposits", async () => {
    const sweep = vi.fn().mockResolvedValue({ claimedTxids: ["a"], errors: [] });
    expect(await sweepSparkDeposits(managerWithSweep(sweep))).toBe(1);
    expect(sweep).toHaveBeenCalledOnce();
  });

  it("skips a second sweep that lands right behind the first", async () => {
    const sweep = vi.fn().mockResolvedValue({ claimedTxids: [], errors: [] });
    await sweepSparkDeposits(managerWithSweep(sweep));
    await sweepSparkDeposits(managerWithSweep(sweep));
    expect(sweep).toHaveBeenCalledOnce();
  });

  it("sweeps again once the gap has passed", async () => {
    const sweep = vi.fn().mockResolvedValue({ claimedTxids: [], errors: [] });
    await sweepSparkDeposits(managerWithSweep(sweep));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
    await sweepSparkDeposits(managerWithSweep(sweep));
    expect(sweep).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });
});
