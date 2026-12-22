/**
 * QA: mint a test BFA from the e2e faucet straight to an RGB invoice of a
 * popup, on Mutinynet, against the local anvil of the BFA suite.
 *
 *   docker run -d --name bfa-anvil -p 127.0.0.1:8545:8545 --entrypoint anvil \
 *     ghcr.io/foundry-rs/foundry:v1.5.1 --host 0.0.0.0 --port 8545 --chain-id 31337
 *   set -a; . ./.env; set +a   # FAUCET_MNEMONIC_B64
 *   npx jiti tests/integration-e2e/tools/bfa-mint.ts '<rgb invoice>' 100
 *
 * The faucet keeps its RGB state in memory, so every run issues a new BFA.
 * The extension under test must be a development build with the same chain, see
 * rgb-l1-bfa-transfer.spec.ts.
 */
import {
  connectRgbL1,
  ensureBfaAsset,
  mintBfaToInvoice,
  prepareEvmBridge,
  rgbL1EvmChains,
  safeDisconnect,
  waitForRgbWalletSettled,
} from "../helpers/faucet";
import { resolveFaucetMnemonic } from "../helpers/_helpers";

const [invoice, amountArg = "100"] = process.argv.slice(2);
const amount = Number(amountArg);
if (!invoice?.startsWith("rgb:") || !Number.isSafeInteger(amount) || amount <= 0) {
  console.error("usage: bfa-mint.ts '<rgb invoice>' [amount]");
  process.exit(2);
}

await prepareEvmBridge();
const faucet = await connectRgbL1(resolveFaucetMnemonic("bfa-mint"), "faucet", {
  evmChains: rgbL1EvmChains(),
});
try {
  await waitForRgbWalletSettled(faucet);
  const { assetId, ticker } = await ensureBfaAsset(faucet);
  const txid = await mintBfaToInvoice(faucet, { assetId, invoice, amount });
  console.log(`minted ${amount} ${ticker} (${assetId}) in ${txid}`);
  console.log("The popup shows it once the transaction has a confirmation.");
} finally {
  await safeDisconnect(faucet);
}
