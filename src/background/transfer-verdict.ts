/**
 * One send guard for every `sendAsset` caller, background-side so it survives
 * the popup unmounting: `attachTransferVerdict` combines error classification
 * with the wallet's own transfer evidence and rides the verdict on the error's
 * `data`; an unresolved outcome is remembered in `chrome.storage.session`
 * keyed by protocol+asset, and `assertNoUnresolvedOutcome` refuses the next
 * send of that asset until fresh evidence proves nothing was submitted.
 */

import { log } from "@/lib/log";
import { classifyTransferError } from "@/lib/transfers/transfer-errors";
import type { TransferErrorClassification } from "@/lib/transfers/transfer-errors";
import { assessTransferSubmission, decideRecovery } from "@/lib/transfers/submission-state";
import type {
  RecoveryDecision,
  TransferSubmissionAssessment,
} from "@/lib/transfers/submission-state";

interface GuardableAdapter {
  protocolName: string;
  listTransfers?: (options?: { asset_id?: string }) => Promise<unknown>;
  failRgbTransfers?: (params?: {
    batchTransferIdx?: number | null;
    noAssetOnly?: boolean;
  }) => Promise<unknown>;
}

export interface TransferVerdict {
  classification: TransferErrorClassification;
  assessment: TransferSubmissionAssessment | null;
  decision: RecoveryDecision;
}

const UNRESOLVED_KEY_PREFIX = "unresolved_send:";

function unresolvedKey(protocolName: string, assetId: string): string {
  return `${UNRESOLVED_KEY_PREFIX}${protocolName}:${assetId}`;
}

async function rememberUnresolvedOutcome(
  protocolName: string,
  assetId: string,
  verdict: TransferVerdict,
): Promise<void> {
  await chrome.storage.session
    .set({
      [unresolvedKey(protocolName, assetId)]: {
        at: Date.now(),
        category: verdict.classification.category,
        observedStatus: verdict.assessment?.observedStatus ?? null,
      },
    })
    .catch(() => undefined);
}

async function readUnresolvedOutcome(
  protocolName: string,
  assetId: string,
): Promise<Record<string, unknown> | null> {
  const key = unresolvedKey(protocolName, assetId);
  const stored = await chrome.storage.session.get(key).catch(() => ({}) as Record<string, unknown>);
  const value = (stored as Record<string, unknown>)[key];
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

export async function clearUnresolvedOutcome(protocolName: string, assetId: string): Promise<void> {
  await chrome.storage.session.remove(unresolvedKey(protocolName, assetId)).catch(() => undefined);
}

async function assessFromWallet(
  adapter: GuardableAdapter,
  assetId: string | undefined,
): Promise<TransferSubmissionAssessment | null> {
  if (!adapter.listTransfers || !assetId) return null;
  const raw = await adapter.listTransfers({ asset_id: assetId }).catch(() => null);
  return raw === null ? null : assessTransferSubmission(raw);
}

/**
 * Classify a failed send, gather submission evidence, and attach the verdict
 * to the error's `data`. `retry-after-cleanup` is acted on here — the stuck
 * inputs are released immediately — rather than relayed to the UI.
 */
export async function attachTransferVerdict(
  adapter: GuardableAdapter,
  error: unknown,
  assetId: string | undefined,
): Promise<TransferVerdict> {
  const classification = classifyTransferError(error);
  const assessment = await assessFromWallet(adapter, assetId);
  let decision = decideRecovery(classification, assessment);

  if (decision.action === "retry-after-cleanup" && adapter.failRgbTransfers) {
    const cleanup = await adapter
      .failRgbTransfers({ noAssetOnly: false })
      .then(() => "done" as const)
      .catch((err) => (err instanceof Error ? err.message : String(err)));
    if (cleanup === "done") {
      decision = {
        action: "retry",
        allowsResend: true,
        reason: "Stuck inputs were released; the failure happened before anything was sent.",
      };
    }
    log.warn("[Background] released stuck transfer inputs before offering a retry", {
      protocol: adapter.protocolName,
      assetId,
      cleanup,
    });
  }

  const verdict: TransferVerdict = { classification, assessment, decision };

  log.warn("[Background] transfer failed; recovery assessed", {
    protocol: adapter.protocolName,
    category: classification.category,
    retryability: classification.retryability,
    submission: assessment?.state ?? "unavailable",
    observedStatus: assessment?.observedStatus,
    action: decision.action,
  });

  if (decision.action === "inspect" && assetId) {
    await rememberUnresolvedOutcome(adapter.protocolName, assetId, verdict);
  }

  // Must ride inside `data`: the message boundary serializes only
  // message/code/protocol/data (see background-protocol.ts).
  if (error && typeof error === "object") {
    const carrier = error as { data?: unknown };
    const existingData = carrier.data;
    carrier.data = {
      ...(existingData && typeof existingData === "object" ? existingData : {}),
      transferError: verdict,
    };
  }

  return verdict;
}

/**
 * Refuse a new send of an asset whose previous send has an unresolved outcome,
 * unless fresh evidence shows nothing was submitted. Runs before dispatch so
 * the block holds across popup restarts and lifts itself on proof.
 */
export async function assertNoUnresolvedOutcome(
  adapter: GuardableAdapter,
  assetId: string | undefined,
): Promise<void> {
  if (!assetId) return;
  const block = await readUnresolvedOutcome(adapter.protocolName, assetId);
  if (!block) return;

  const assessment = await assessFromWallet(adapter, assetId);
  if (assessment?.state === "not-submitted") {
    log.info("[Background] unresolved-outcome block lifted by evidence", {
      protocol: adapter.protocolName,
      assetId,
    });
    await clearUnresolvedOutcome(adapter.protocolName, assetId);
    return;
  }

  const error = new Error(
    "A previous transfer of this asset has an unresolved outcome. Check Activity before sending again.",
  );
  (error as Error & { data?: unknown }).data = {
    transferError: {
      classification: classifyTransferError(error),
      assessment,
      decision: {
        action: "inspect",
        allowsResend: false,
        reason: "An earlier send of this asset may still be on the wire.",
      } satisfies RecoveryDecision,
    },
  };
  throw error;
}
