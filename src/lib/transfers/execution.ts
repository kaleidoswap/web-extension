/**
 * Transfer Execution — barrel re-export for '@/lib/transfers/execution'.
 *
 * Implementations live in withdraw-execution.ts (destination classification,
 * plan building, execution), deposit-execution.ts (address/invoice generation,
 * account receive), and shared.ts (TransferValidationIssue).
 */

export * from "./withdraw-execution";
export * from "./deposit-execution";
export type { TransferValidationIssue } from "./shared";
