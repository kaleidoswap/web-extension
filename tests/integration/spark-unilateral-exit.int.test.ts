import {
  buildUnilateralExitChain,
  constructUnilateralExitFeeBumpPackages,
  Network,
  NetworkToProto,
  WalletConfig,
} from "@buildonspark/spark-sdk";
import { TreeNode } from "@buildonspark/spark-sdk/proto/spark";
import { BitcoinFaucet, SparkWalletTesting } from "@buildonspark/spark-sdk/test-utils";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { p2wpkh, Transaction } from "@scure/btc-signer";
import { describe, expect, it } from "vitest";

const network = Network.LOCAL;

class RegtestExitWallet extends SparkWalletTesting {
  getOperator() {
    return this.connectionManager.createSparkClient(this.config.getCoordinatorAddress());
  }
}

async function requireLocalBitcoinRegtest() {
  if (process.env.SPARK_LOCAL_INGRESS_HOST) {
    throw new Error("Use the loopback Spark operator setup for this test");
  }
  const rpc = new URL(process.env.BITCOIN_RPC_URL || "http://127.0.0.1:8332");
  if (
    rpc.protocol !== "http:" ||
    (rpc.hostname !== "127.0.0.1" && rpc.hostname !== "[::1]") ||
    rpc.username ||
    rpc.password
  ) {
    throw new Error("Use a loopback Bitcoin RPC URL without embedded credentials");
  }
  const user = process.env.BITCOIN_RPC_USER || "testutil";
  const password = process.env.BITCOIN_RPC_PASSWORD || "testutilpassword";
  async function call<T>(method: string, params: unknown[] = []): Promise<T> {
    const response = await fetch(rpc, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "1.0", id: "spark-exit", method, params }),
    });
    const body = (await response.json()) as { result: T; error?: { code: number } | null };
    if (!response.ok || body.error) throw new Error(`Bitcoin RPC rejected ${method}`);
    return body.result;
  }
  const { chain } = await call<{ chain: string }>("getblockchaininfo");
  if (chain !== "regtest") throw new Error("Bitcoin RPC must report the regtest chain");
  return call;
}

function packageHexes(
  step: { tx: string; feeBumpTx?: string; feeBumpPsbt?: string },
  feeKey: Uint8Array,
): string[] {
  if (step.feeBumpTx) return [step.tx, step.feeBumpTx];
  if (!step.feeBumpPsbt) return [step.tx];
  const child = Transaction.fromPSBT(hexToBytes(step.feeBumpPsbt));
  child.sign(feeKey);
  child.finalize();
  return [step.tx, bytesToHex(child.extract())];
}

async function requireStoppedSsp() {
  try {
    await fetch(WalletConfig.LOCAL.sspClientOptions.baseUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(1_000),
    });
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED") return;
    throw new Error("Could not verify that the local SSP port is closed", { cause: error });
  }
  throw new Error("Stop the local Spark Service Provider before running this test");
}

describe.skipIf(process.env.SPARK_EXIT_REGTEST !== "true")(
  "Spark unilateral exit on local regtest",
  () => {
    it("validates and submits the exit packages to local regtest with the SSP stopped", async () => {
      const rpc = await requireLocalBitcoinRegtest();
      await requireStoppedSsp();

      const faucet = BitcoinFaucet.getInstance();
      const { wallet } = await RegtestExitWallet.initialize({ options: { network: "LOCAL" } });
      try {
        // Broadcast only the fresh fixture's exit on the validated regtest node.
        const depositAddress = await wallet.getSingleUseDepositAddress();
        expect(depositAddress).toMatch(/^bcrt1/);
        const deposit = await faucet.sendToAddress(depositAddress!, 100_000n);
        await faucet.mineBlocksAndWaitForMiningToComplete(6);
        await wallet.claimDeposit(deposit.id);
        await expect
          .poll(async () => (await wallet.getLeaves()).length, { timeout: 30_000 })
          .toBe(1);
        const [leaf] = await wallet.getLeaves();
        const operator = await wallet.getOperator();
        const lookup = await operator.query_nodes({
          source: { $case: "nodeIds", nodeIds: { nodeIds: [leaf.id] } },
          includeParents: true,
          network: NetworkToProto[network],
        });
        expect(lookup.nodes[leaf.id]?.id).toBe(leaf.id);
        const chain = await buildUnilateralExitChain(leaf, new Map(), operator, network);
        expect(chain.at(-1)?.id).toBe(leaf.id);
        expect(chain[0]?.parentNodeId).toBeFalsy();

        const feeWallet = await faucet.getNewExternalWPKHWallet();
        const fundingAmount = 50_000n;
        expect(feeWallet.address).toMatch(/^bcrt1/);
        const funding = await faucet.sendToAddress(feeWallet.address, fundingAmount);
        await faucet.mineBlocksAndWaitForMiningToComplete(6);
        const script = p2wpkh(feeWallet.pubKey).script;
        const [exit] = await constructUnilateralExitFeeBumpPackages(
          [bytesToHex(TreeNode.encode(leaf).finish())],
          [
            {
              txid: funding.id,
              vout: BitcoinFaucet.findOutputIndex(funding, script),
              value: fundingAmount,
              script: bytesToHex(script),
              publicKey: bytesToHex(feeWallet.pubKey),
            },
          ],
          { satPerVbyte: 5 },
          network,
          operator,
          undefined,
          wallet.getSigner(),
        );
        const refund = Transaction.fromRaw(leaf.refundTx);
        expect(refund.getInput(0).finalScriptWitness?.length ?? 0).toBeGreaterThan(0);
        expect(exit?.txPackages.at(-1)?.tx).toBe(bytesToHex(leaf.refundTx));
        if (!exit?.txPackages.length) throw new Error("The exit contains no packages");

        for (const step of exit.txPackages) {
          if (step.tx === bytesToHex(leaf.refundTx)) {
            const sequence = refund.getInput(0).sequence ?? 0;
            if (sequence & 0x00400000) throw new Error("The fixture must use a block-based delay");
            const blocks = sequence & 0xffff;
            if (blocks) await faucet.mineBlocksAndWaitForMiningToComplete(blocks);
          }
          const transactions = packageHexes(step, feeWallet.key);
          const acceptance = await rpc<Array<{ allowed?: boolean; "reject-reason"?: string }>>(
            "testmempoolaccept",
            [transactions],
          );
          expect(acceptance).toHaveLength(transactions.length);
          expect(acceptance.map((entry) => entry.allowed)).toEqual(transactions.map(() => true));
          const submission = await rpc<{ package_msg: string }>("submitpackage", [transactions]);
          expect(submission.package_msg).toBe("success");
          await faucet.mineBlocksAndWaitForMiningToComplete(1);
        }
        await requireStoppedSsp();
      } finally {
        await wallet.cleanup();
      }
    });
  },
);
