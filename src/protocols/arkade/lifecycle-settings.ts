import { ARKADE_DELEGATOR_URLS, DEFAULT_VTXO_THRESHOLD_SECONDS } from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

export interface ArkadeLifecycleSettings {
  delegatorUrl: string;
  delegationEnabled: boolean;
  vtxoThresholdSeconds: number;
}

function sanitizeDelegatorUrl(rawUrl: unknown, network: "mainnet" | "signet" = "mainnet"): string {
  const defaultUrl = ARKADE_DELEGATOR_URLS[network];
  if (typeof rawUrl !== "string") return defaultUrl;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return defaultUrl;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:") return defaultUrl;
  } catch {
    return defaultUrl;
  }
  return trimmed;
}

function sanitizeDelegationEnabled(rawValue: unknown): boolean {
  if (rawValue === undefined) return true;
  if (typeof rawValue === "boolean") return rawValue;
  if (typeof rawValue === "number") return rawValue !== 0 && !Number.isNaN(rawValue);
  if (typeof rawValue === "string") {
    const normalized = rawValue.trim().toLowerCase();
    return normalized === "true" || normalized === "1" || normalized === "yes";
  }
  return false;
}

function sanitizeVtxoThresholdSeconds(rawValue: unknown): number {
  const parsed =
    typeof rawValue === "number" ? rawValue : typeof rawValue === "string" ? Number(rawValue) : NaN;

  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : DEFAULT_VTXO_THRESHOLD_SECONDS;
}

export function getArkadeLifecycleSettings(args?: {
  stored?: Record<string, unknown> | null;
  protocolConfig?: Record<string, unknown> | null;
}): ArkadeLifecycleSettings {
  const stored = args?.stored ?? {};
  const protocolConfig = args?.protocolConfig ?? {};
  const network = (protocolConfig.network as "mainnet" | "signet" | undefined) ?? "mainnet";
  const delegationEnabled = Object.prototype.hasOwnProperty.call(
    stored,
    STORAGE_KEYS.ARKADE_DELEGATION_ENABLED,
  )
    ? stored[STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]
    : Object.prototype.hasOwnProperty.call(protocolConfig, "delegationEnabled")
      ? protocolConfig.delegationEnabled
      : undefined;

  return {
    delegatorUrl: sanitizeDelegatorUrl(
      stored[STORAGE_KEYS.ARKADE_DELEGATOR_URL] ?? protocolConfig.delegatorUrl,
      network,
    ),
    delegationEnabled: sanitizeDelegationEnabled(delegationEnabled),
    vtxoThresholdSeconds: sanitizeVtxoThresholdSeconds(
      stored[STORAGE_KEYS.ARKADE_VTXO_THRESHOLD] ?? protocolConfig.vtxoThresholdSeconds,
    ),
  };
}

/**
 * Resolve the Arkade receive-address model from the stored protocol config.
 * "hd" rotates addresses across …/0/N (matches the arkade-os reference wallet's
 * "rotate addresses" mode); "static" (default) pins a single key at index 0,
 * the extension's historical behaviour. Anything unrecognized → "static".
 */
export function sanitizeArkadeWalletMode(raw: unknown): "static" | "hd" {
  return raw === "hd" ? "hd" : "static";
}

export function buildArkadeLifecycleStoragePatch(
  settings: ArkadeLifecycleSettings,
): Record<string, unknown> {
  return {
    [STORAGE_KEYS.ARKADE_DELEGATOR_URL]: settings.delegatorUrl,
    [STORAGE_KEYS.ARKADE_DELEGATION_ENABLED]: settings.delegationEnabled,
    [STORAGE_KEYS.ARKADE_VTXO_THRESHOLD]: settings.vtxoThresholdSeconds,
  };
}
