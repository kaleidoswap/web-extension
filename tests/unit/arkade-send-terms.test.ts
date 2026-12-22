import { describe, expect, it, vi } from "vitest";
import type { OperatorInfo } from "@arkade-os/sdk";

const getTxStatus = vi.fn();
const getInfo = vi.fn();
vi.mock("@/protocols/arkade/client-manager", () => ({
  arkadeClientManager: {
    getWallet: () => ({ arkProvider: { getInfo }, onchainProvider: { getTxStatus } }),
  },
}));

import {
  estimateArkadeOffboardFeeSat,
  readArkadeSendTerms,
  readArkadeTxConfirmed,
} from "@/background/arkade-send-terms";

const ADDRESS = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";

function info(onchainOutput?: string): OperatorInfo {
  return {
    dust: 330n,
    network: "bitcoin",
    fees: { intentFee: onchainOutput ? { onchainOutput } : {}, txFeeRate: "1" },
  } as unknown as OperatorInfo;
}

describe("Arkade send terms", () => {
  it("prices an exit with the operator's own output fee program", () => {
    expect(estimateArkadeOffboardFeeSat(info("200.0"), ADDRESS, 10_000)).toBe(200);
    expect(estimateArkadeOffboardFeeSat(info("amount * 0.01"), ADDRESS, 10_000)).toBe(100);
    expect(estimateArkadeOffboardFeeSat(info(), ADDRESS, 10_000)).toBe(0);
  });

  it("reports the operator's dust and prices an exit only when asked", async () => {
    getInfo.mockResolvedValue(info("150.0"));
    await expect(readArkadeSendTerms({})).resolves.toEqual({ dustSat: 330, offboardFeeSat: null });
    await expect(readArkadeSendTerms({ address: ADDRESS, amount: 5_000 })).resolves.toEqual({
      dustSat: 330,
      offboardFeeSat: 150,
    });
  });

  it("reports confirmation only for transactions the explorer answered for", async () => {
    const confirmed = "a".repeat(64);
    const pending = "b".repeat(64);
    const unknown = "c".repeat(64);
    getTxStatus.mockImplementation(async (txid: string) => {
      if (txid === unknown) throw new Error("not found");
      return { confirmed: txid === confirmed };
    });
    await expect(
      readArkadeTxConfirmed([confirmed, pending, unknown, "not-a-txid"]),
    ).resolves.toEqual({ [confirmed]: true, [pending]: false });
  });
});
