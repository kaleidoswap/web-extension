import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { createSerialQueue } from "@/lib/runtime/serial-queue";

export type ExternalLightningNode = "rln" | "nwc" | "lnd";
export type ExternalLightningSelectionIssue = "conflict" | "selected-node-unavailable" | null;

export interface ExternalLightningNodeState {
  selectedNode: ExternalLightningNode | null;
  selectionIssue: ExternalLightningSelectionIssue;
  rlnConfigured: boolean;
  nwcConfigured: boolean;
  lndConfigured: boolean;
}

export async function getExternalLightningNodeState(): Promise<ExternalLightningNodeState> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE,
    STORAGE_KEYS.RGB_MODE,
    STORAGE_KEYS.SAVED_NODE_URL,
    STORAGE_KEYS.SAVED_RGB_TRANSPORT,
    STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED,
    STORAGE_KEYS.SAVED_NWC_URI_SALT,
    STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED,
    STORAGE_KEYS.LIGHTNING_NWC_URI_SALT,
    STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_ENCRYPTED,
    STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_SALT,
  ]);
  const rlnConfigured =
    (typeof stored[STORAGE_KEYS.SAVED_NODE_URL] === "string" &&
      stored[STORAGE_KEYS.SAVED_NODE_URL].trim().length > 0) ||
    (stored[STORAGE_KEYS.SAVED_RGB_TRANSPORT] === "nwc" &&
      typeof stored[STORAGE_KEYS.SAVED_NWC_URI_ENCRYPTED] === "string" &&
      typeof stored[STORAGE_KEYS.SAVED_NWC_URI_SALT] === "string");
  const nwcConfigured =
    typeof stored[STORAGE_KEYS.LIGHTNING_NWC_URI_ENCRYPTED] === "string" &&
    typeof stored[STORAGE_KEYS.LIGHTNING_NWC_URI_SALT] === "string";
  const lndConfigured =
    typeof stored[STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_ENCRYPTED] === "string" &&
    typeof stored[STORAGE_KEYS.LIGHTNING_LND_CREDENTIALS_SALT] === "string";

  return resolveExternalLightningNodeState({
    persistedSelection: stored[STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE],
    rgbMode: stored[STORAGE_KEYS.RGB_MODE],
    rlnConfigured,
    nwcConfigured,
    lndConfigured,
  });
}

export async function setExternalLightningNodeSelection(
  selection: ExternalLightningNode | null,
): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.EXTERNAL_LIGHTNING_NODE]: selection ?? "none",
  });
}

export async function assertExternalLightningNodeSelected(
  expected: ExternalLightningNode,
): Promise<ExternalLightningNodeState> {
  const state = await getExternalLightningNodeState();
  if (state.selectedNode !== expected || state.selectionIssue) {
    const error = new Error(
      state.selectionIssue === "conflict"
        ? "Choose one external Lightning node in Settings before continuing"
        : `The ${
            expected === "rln"
              ? "RGB Lightning node"
              : expected === "nwc"
                ? "Lightning wallet"
                : "direct LND node"
          } is not selected`,
    );
    error.name = "ExternalLightningSelectionError";
    throw error;
  }
  return state;
}

export const enqueueExternalLightningNodeOperation = createSerialQueue();

export function resolveExternalLightningNodeState(params: {
  persistedSelection?: unknown;
  rgbMode?: unknown;
  rlnConfigured: boolean;
  nwcConfigured: boolean;
  lndConfigured: boolean;
}): ExternalLightningNodeState {
  const { rlnConfigured, nwcConfigured, lndConfigured } = params;
  const persistedSelection =
    params.persistedSelection === "rln" ||
    params.persistedSelection === "nwc" ||
    params.persistedSelection === "lnd"
      ? params.persistedSelection
      : null;

  if (params.persistedSelection === "none") {
    return {
      selectedNode: null,
      selectionIssue: null,
      rlnConfigured,
      nwcConfigured,
      lndConfigured,
    };
  }

  if (persistedSelection) {
    const available =
      persistedSelection === "rln"
        ? rlnConfigured
        : persistedSelection === "nwc"
          ? nwcConfigured
          : lndConfigured;
    return {
      selectedNode: available ? persistedSelection : null,
      selectionIssue: available ? null : "selected-node-unavailable",
      rlnConfigured,
      nwcConfigured,
      lndConfigured,
    };
  }

  const configuredNodes = [
    ...(rlnConfigured ? (["rln"] as const) : []),
    ...(nwcConfigured ? (["nwc"] as const) : []),
    ...(lndConfigured ? (["lnd"] as const) : []),
  ];
  if (configuredNodes.length === 1) {
    return {
      selectedNode: configuredNodes[0],
      selectionIssue: null,
      rlnConfigured,
      nwcConfigured,
      lndConfigured,
    };
  }

  const rgbMode = params.rgbMode === "rln" ? "rln" : "l1";
  if (!lndConfigured && rgbMode === "rln" && rlnConfigured && nwcConfigured) {
    return {
      selectedNode: null,
      selectionIssue: "conflict",
      rlnConfigured,
      nwcConfigured,
      lndConfigured,
    };
  }

  if (configuredNodes.length > 1 && lndConfigured) {
    return {
      selectedNode: null,
      selectionIssue: "conflict",
      rlnConfigured,
      nwcConfigured,
      lndConfigured,
    };
  }

  return {
    selectedNode:
      rgbMode === "rln" && rlnConfigured
        ? "rln"
        : rgbMode !== "rln" && nwcConfigured
          ? "nwc"
          : null,
    selectionIssue: null,
    rlnConfigured,
    nwcConfigured,
    lndConfigured,
  };
}

/**
 * Serialize a node switch so capabilities are fail-closed between providers.
 * `restoreCurrent` owns both reconnecting and restoring its selection after a
 * failed target preparation.
 */
export async function switchExternalLightningNode(params: {
  currentNode: ExternalLightningNode | null;
  targetNode: ExternalLightningNode;
  clearSelection: () => Promise<unknown>;
  deactivateCurrent: () => Promise<unknown>;
  prepareTarget: () => Promise<unknown>;
  commitTarget: () => Promise<unknown>;
  rollbackTarget?: () => Promise<unknown>;
  restoreCurrent: () => Promise<unknown>;
}): Promise<void> {
  if (params.currentNode === params.targetNode) return;

  await params.clearSelection();
  let targetPrepared = false;
  try {
    await params.deactivateCurrent();
    await params.prepareTarget();
    targetPrepared = true;
    await params.commitTarget();
  } catch (error) {
    if (targetPrepared) {
      const rollbackSucceeded = params.rollbackTarget
        ? await params.rollbackTarget().then(
            () => true,
            () => false,
          )
        : false;
      if (!rollbackSucceeded) return Promise.reject(error);
    }
    await params.restoreCurrent().catch(() => undefined);
    throw error;
  }
}
