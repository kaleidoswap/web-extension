import {
  buildUnilateralExitChain,
  constructUnilateralExitFeeBumpPackages,
  DefaultSparkSigner,
  getP2TRScriptFromPublicKey,
  KeyDerivationType,
  Network,
  NetworkToProto,
} from "@buildonspark/spark-sdk";
import { TreeNode } from "@buildonspark/spark-sdk/proto/spark";
import { BitcoinFaucet } from "@buildonspark/spark-sdk/test-utils";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { p2tr, p2wpkh, SigHash, Transaction } from "@scure/btc-signer";
import { afterEach, describe, expect, it, vi } from "vitest";

const network = Network.LOCAL;
const leafId = "disposable-test-leaf";
const leafDerivation = { type: KeyDerivationType.LEAF, path: leafId } as const;
type Operator = NonNullable<Parameters<typeof buildUnilateralExitChain>[2]>;

function treeNode(id: string, parentNodeId?: string): TreeNode {
  return TreeNode.fromPartial({
    id,
    parentNodeId,
    status: "AVAILABLE",
  });
}

describe("Spark unilateral-exit SDK Phase 0", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("hydrates all ancestors from the operator and replays the complete cache offline", async () => {
    const root = treeNode("root");
    const parent = treeNode("parent", root.id);
    const leaf = treeNode(leafId, parent.id);
    const queryNodes = vi.fn<Operator["query_nodes"]>().mockResolvedValue({
      nodes: { [parent.id]: parent, [root.id]: root },
      offset: 0,
    });
    const operator: Partial<Operator> = { query_nodes: queryNodes };
    const cache = new Map<string, TreeNode>();

    expect(await buildUnilateralExitChain(leaf, cache, operator as Operator, network)).toEqual([
      root,
      parent,
      leaf,
    ]);
    expect(queryNodes).toHaveBeenCalledExactlyOnceWith({
      source: { $case: "nodeIds", nodeIds: { nodeIds: [parent.id] } },
      includeParents: true,
      network: NetworkToProto[network],
    });

    expect(await buildUnilateralExitChain(leaf, cache, undefined, network)).toEqual([
      root,
      parent,
      leaf,
    ]);
    expect(queryNodes).toHaveBeenCalledTimes(1);
  });

  it("reports a missing parent from the operator, but can truncate an incomplete offline cache", async () => {
    const leaf = treeNode(leafId, "parent");
    const operator: Partial<Operator> = {
      query_nodes: vi.fn<Operator["query_nodes"]>().mockResolvedValue({ nodes: {}, offset: 0 }),
    };

    await expect(
      buildUnilateralExitChain(leaf, new Map(), operator as Operator, network),
    ).rejects.toThrow(/exit chain is incomplete/i);
    expect(await buildUnilateralExitChain(leaf, new Map(), undefined, network)).toEqual([leaf]);
  });

  it("uses the supplied signed refund and signs its anchorless fee child with the local leaf key", async () => {
    // The SDK checks chain status through this local regtest RPC facade. The
    // synthetic transactions never leave this process.
    const chainLookup = vi
      .spyOn(BitcoinFaucet.getInstance(), "getRawTransaction")
      .mockRejectedValue(new Error("Synthetic transaction is unconfirmed"));
    const networkFetch = vi.fn().mockRejectedValue(new Error("Network disabled for test"));
    vi.stubGlobal("fetch", networkFetch);
    // The fixtures use public, deterministic keys with fictional prevouts.
    const signer = new DefaultSparkSigner();
    await signer.createSparkWalletFromSeed(hexToBytes("12".repeat(32)));
    const ownerKey = await signer.getPublicKeyFromDerivation(leafDerivation);
    const ownerScript = getP2TRScriptFromPublicKey(ownerKey, network);
    const nodeKey = hexToBytes("21".repeat(32));
    const nodeOutput = p2tr(schnorr.getPublicKey(nodeKey));
    const depositKey = hexToBytes("31".repeat(32));
    const depositOutput = p2tr(schnorr.getPublicKey(depositKey));
    const amount = 100_000n;

    const nodeTx = new Transaction({ version: 3, allowUnknownOutputs: true });
    nodeTx.addInput({
      txid: "11".repeat(32),
      index: 0,
      witnessUtxo: { script: depositOutput.script, amount },
      tapInternalKey: depositOutput.tapInternalKey,
    });
    nodeTx.addOutput({ amount, script: nodeOutput.script });
    nodeTx.addOutput({ amount: 0n, script: hexToBytes("51024e73") });
    nodeTx.sign(depositKey);
    nodeTx.finalize();

    const refund = new Transaction({ version: 3 });
    refund.addInput({
      txid: nodeTx.id,
      index: 0,
      sequence: 2_000,
      witnessUtxo: { script: nodeOutput.script, amount },
      tapInternalKey: nodeOutput.tapInternalKey,
    });
    refund.addOutput({ amount, script: ownerScript });
    refund.sign(nodeKey);
    refund.finalize();
    const leaf = TreeNode.fromPartial({
      ...treeNode(leafId),
      nodeTx: nodeTx.extract(),
      refundTx: refund.extract(),
    });

    const feeKey = secp256k1.getPublicKey(hexToBytes("41".repeat(32)));
    const [exit] = await constructUnilateralExitFeeBumpPackages(
      [bytesToHex(TreeNode.encode(leaf).finish())],
      [
        {
          txid: "22".repeat(32),
          vout: 0,
          value: 50_000n,
          script: bytesToHex(p2wpkh(feeKey).script),
          publicKey: bytesToHex(feeKey),
        },
      ],
      { satPerVbyte: 5 },
      network,
      undefined,
      undefined,
      signer,
    );

    expect(exit?.txPackages).toHaveLength(2);
    expect(exit?.txPackages[0]?.feeBumpPsbt).toBeDefined();
    const refundPackage = exit?.txPackages[1];
    expect(refundPackage?.tx).toBe(bytesToHex(leaf.refundTx));
    const child = Transaction.fromRaw(hexToBytes(refundPackage!.feeBumpTx!));
    expect(bytesToHex(child.getInput(0).txid!)).toBe(refund.id);
    expect(child.getOutput(0).script).toEqual(ownerScript);
    expect(child.getOutput(0).amount!).toBeLessThan(amount);
    const sighash = child.preimageWitnessV1(0, [ownerScript], SigHash.DEFAULT, [amount]);
    expect(
      schnorr.verify(child.getInput(0).finalScriptWitness![0]!, sighash, ownerScript.slice(2)),
    ).toBe(true);
    expect(chainLookup).toHaveBeenCalledExactlyOnceWith(nodeTx.id);
    expect(networkFetch).not.toHaveBeenCalled();
  });
});
