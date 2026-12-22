import { describe, expect, it, vi } from "vitest";
import { VHTLC } from "@arkade-os/sdk";
import { ArkadeIntentsVenue, deserializeVhtlcOptions } from "kaleidoswap/arkade";

// Exercise the installed SDK, including its real @arkade-os/swap dependency.
// Refunds must reach the lockup through the wallet's contract manager: an
// indexer alone cannot answer getContractsWithVtxos, so the lookup threw.
function fixture() {
  const contracts = {
    getContractsWithVtxos: vi.fn(async () => []),
    onContractEvent: vi.fn(() => () => {}),
  };
  const getContractManager = vi.fn(async () => contracts);
  const venue = new ArkadeIntentsVenue({
    wallet: { getContractManager },
    arkServerUrl: "https://ark.invalid",
    transport: {},
    store: {},
    arkProvider: {},
    indexerProvider: { getVtxos: vi.fn(async () => ({ vtxos: [] })) },
  } as unknown as ConstructorParameters<typeof ArkadeIntentsVenue>[0]);
  const runtime = venue as unknown as {
    defaultRefundArkade(record: { swapPkScriptHex: string }, script: unknown): Promise<null>;
    manager: { deps: { contracts: unknown } };
    contracts: unknown;
  };
  return { runtime, contracts, getContractManager };
}

describe("swap SDK Arkade contract-manager compatibility", () => {
  it("uses the wallet contract manager for refunds and manager reconciliation", async () => {
    const { runtime, contracts, getContractManager } = fixture();
    expect(runtime.manager.deps.contracts).toBe(runtime.contracts);
    expect(runtime.contracts).toBeDefined();
    await expect(runtime.defaultRefundArkade({ swapPkScriptHex: "5120" }, {})).resolves.toBeNull();
    await expect(runtime.defaultRefundArkade({ swapPkScriptHex: "5120" }, {})).resolves.toBeNull();
    expect(contracts.getContractsWithVtxos).toHaveBeenCalledWith({ script: "5120" });
    expect(getContractManager).toHaveBeenCalledTimes(1);
  });

  it("retries a failed wallet contract-manager load", async () => {
    const { runtime, getContractManager } = fixture();
    getContractManager.mockRejectedValueOnce(new Error("wallet unavailable"));
    await expect(runtime.defaultRefundArkade({ swapPkScriptHex: "5120" }, {})).rejects.toThrow(
      "wallet unavailable",
    );
    await expect(runtime.defaultRefundArkade({ swapPkScriptHex: "5120" }, {})).resolves.toBeNull();
    expect(getContractManager).toHaveBeenCalledTimes(2);
  });
});

describe("reopening funded Arkade swaps after an SDK upgrade", () => {
  // Addresses from SDK 0.5.15. Recovery must use the recorded covenant key
  // and tree, including records that predate the ninth leaf.
  it.each([
    {
      tree: "nine leaves",
      legacy: "current" as const,
      refundDelay: "512",
      soloRefundDelay: "4608",
      address:
        "tark1qrunpzspjfvvxyzfx38ct7ya2g5m2vwggkpklxdsscqlzyauuqm0jjvylt5tyd833yj00k628knj5dwfw4pxzknwgk6agntx2m572gqusmcgec",
    },
    {
      tree: "eight leaves",
      legacy: undefined,
      refundDelay: "1024",
      soloRefundDelay: "1536",
      address:
        "tark1qrunpzspjfvvxyzfx38ct7ya2g5m2vwggkpklxdsscqlzyauuqm0jkwa988d3xvqnpesx4a5kjpf7zd34ztxj3t0jtzzhhqwg0gnpnsysrvvyh",
    },
  ])(
    "recovers the original address for $tree",
    ({ legacy, refundDelay, soloRefundDelay, address }) => {
      const senderHex = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
      const receiverHex = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
      const options = deserializeVhtlcOptions({
        senderHex,
        receiverHex,
        serverHex: "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9",
        preimageHashHex: "cebaa98c19807134434d107b0d3e5692a516ea66",
        refundLocktime: "1800003600",
        unilateralClaimDelay: { type: "seconds", value: "512" },
        unilateralRefundDelay: { type: "seconds", value: refundDelay },
        unilateralRefundWithoutReceiverDelay: { type: "seconds", value: soloRefundDelay },
        nonInteractiveParameters: {
          emulatorPubkeyHex: "999413c46fa10ada5cbc4bcc79a1d09160c2ba3cfc812705d7a13e5e545fb2a9",
          receiverPkScriptHex: "5120" + receiverHex,
          senderPkScriptHex: "5120" + senderHex,
          ...(legacy && { legacy }),
        },
      });
      expect(new VHTLC.ScriptV2(options).address("tark", options.server).encode()).toBe(address);
    },
  );
});
