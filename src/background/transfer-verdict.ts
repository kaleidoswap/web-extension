/**
 * One send guard for every `sendAsset` caller, background-side so it survives
 * the popup unmounting: `attachTransferVerdict` combines error classification
 * with the wallet's own transfer evidence and rides the verdict on the error's
 * `data`; an unresolved outcome is remembered in `chrome.storage.session`
 * keyed by protocol+asset, and `assertNoUnresolvedOutcome` refuses the next
 * send of that asset until fresh evidence proves nothing was submitted.
 */

import { log } from "@/lib/log";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { classifyTransferError } from "@/lib/transfers/transfer-errors";
import type { TransferErrorClassification } from "@/lib/transfers/transfer-errors";
import { assessTransferSubmission, decideRecovery } from "@/lib/transfers/submission-state";
import type {
  RecoveryDecision,
  TransferSubmissionAssessment,
} from "@/lib/transfers/submission-state";

interface GuardableAdapter {
  protocolName: string;
  network?: string;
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

async function resolveScope(protocolName: string, adapterNetwork?: string): Promise<string> {
  try {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT,
      STORAGE_KEYS.PROTOCOLS,
    ]);
    const fpRaw = stored[STORAGE_KEYS.MASTER_MNEMONIC_FINGERPRINT];
    const walletScope =
      typeof fpRaw === "string" && fpRaw.length > 0 ? fpRaw.slice(0, 12) : "default";
    let network = adapterNetwork;
    if (!network) {
      const protos = stored[STORAGE_KEYS.PROTOCOLS] as
        Record<string, { network?: unknown } | undefined> | undefined;
      const protoKey =
        protocolName === "RGB_L1"
          ? "rgbL1"
          : protocolName === "RGB_LN" || protocolName === "RGB"
            ? "rgb"
            : protocolName.toLowerCase();
      const rawNet = protos?.[protoKey]?.network;
      if (typeof rawNet === "string" && rawNet.length > 0) network = rawNet;
    }
    return `${walletScope}:${network || "unknown"}`;
  } catch {
    return `default:${adapterNetwork || "unknown"}`;
  }
}

function unresolvedKey(protocolName: string, scope: string, assetId: string): string {
  return `${UNRESOLVED_KEY_PREFIX}${scope}:${protocolName}:${assetId}`;
}

async function rememberUnresolvedOutcome(
  protocolName: string,
  scope: string,
  assetId: string,
  verdict: TransferVerdict,
): Promise<void> {
  await chrome.storage.local
    .set({
      [unresolvedKey(protocolName, scope, assetId)]: {
        at: Date.now(),
        category: verdict.classification.category,
        observedStatus: verdict.assessment?.observedStatus ?? null,
      },
    })
    .catch((err) => {
      log.warn("[Background] failed to persist unresolved-send hold", {
        protocol: protocolName,
        assetId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
}

async function readUnresolvedOutcome(
  protocolName: string,
  scope: string,
  assetId: string,
): Promise<Record<string, unknown> | null> {
  const key = unresolvedKey(protocolName, scope, assetId);
  try {
    const stored = await chrome.storage.local.get(key);
    const value = (stored as Record<string, unknown>)[key];
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch (err) {
    // Fail CLOSED on storage read errors so a transient storage failure cannot
    // silently bypass an active unresolved-send hold.
    log.warn("[Background] could not read unresolved-send hold; failing closed", {
      protocol: protocolName,
      assetId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { storageReadError: true };
  }
}

export async function clearUnresolvedOutcome(
  protocolName: string,
  assetId: string,
  scope?: string,
): Promise<void> {
  const resolvedScope = scope ?? (await resolveScope(protocolName));
  await chrome.storage.local
    .remove(unresolvedKey(protocolName, resolvedScope, assetId))
    .catch(() => undefined);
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
    const scope = await resolveScope(adapter.protocolName, adapter.network);
    await rememberUnresolvedOutcome(adapter.protocolName, scope, assetId, verdict);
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
  const scope = await resolveScope(adapter.protocolName, adapter.network);
  const block = await readUnresolvedOutcome(adapter.protocolName, scope, assetId);
  if (!block) return;

  const assessment = await assessFromWallet(adapter, assetId);
  if (assessment?.state === "not-submitted") {
    log.info("[Background] unresolved-outcome block lifted by evidence", {
      protocol: adapter.protocolName,
      assetId,
    });
    await clearUnresolvedOutcome(adapter.protocolName, assetId, scope);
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
