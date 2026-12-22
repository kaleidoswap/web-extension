// A blinded/on-chain RGB operation needs a free colorable UTXO to allocate
// against. The hint list lives in transfer-errors.ts so the create-UTXOs
// prompt and the retry-safety classifier can never disagree.
import { classifyTransferError } from "@/lib/transfers/transfer-errors";

export function isNoColorableUtxosError(error: unknown): boolean {
  return classifyTransferError(error).category === "insufficient-allocations";
}
