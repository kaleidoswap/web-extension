import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { ProtocolConfig } from "@/protocols/base/IProtocolAdapter";
import { log } from "@/lib/log";
import { hasOriginPermission } from "@/lib/runtime/host-permissions";
import { beginLiquidSyncWarningSession } from "@/background/liquid-sync-warning";
import { enqueueLiquidConnectionOperation } from "@/background/liquid-connection-queue";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";

type LiquidUnlockParams = {
  protocolManager: ProtocolManager;
  mnemonic: string;
  network: string;
  esploraUrl: string;
  waterfalls: boolean;
  allowDefaultEsploraFallback: boolean;
  checkOriginPermission?: (url: string) => Promise<boolean>;
  requirePersistedConfiguration?: boolean;
  afterConnect?: () => Promise<void>;
  isCurrent?: () => boolean;
};

async function connectLiquidAfterUnlockInternal(params: LiquidUnlockParams): Promise<unknown> {
  const {
    protocolManager,
    mnemonic,
    network,
    esploraUrl,
    waterfalls,
    allowDefaultEsploraFallback,
    checkOriginPermission = hasOriginPermission,
    requirePersistedConfiguration = false,
    afterConnect,
    isCurrent = () => true,
  } = params;

  if (requirePersistedConfiguration) {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.PROTOCOLS);
    if (!isCurrent()) return;
    const protocols = stored[STORAGE_KEYS.PROTOCOLS] as
      { liquid?: { connected?: boolean } } | undefined;
    if (protocols?.liquid?.connected !== true) {
      log.info("[Background] Skipping stale Liquid restore after disconnect");
      return;
    }
  }

  if (!isCurrent()) return;
  const onWarning = await beginLiquidSyncWarningSession();
  if (!isCurrent()) return;
  const hasPermission = /^https?:\/\//i.test(esploraUrl)
    ? await checkOriginPermission(esploraUrl)
    : true;
  if (!isCurrent()) return;
  if (!hasPermission) {
    log.warn(
      `[Background] Missing host permission for stored Liquid Esplora ${esploraUrl} — skipping unlock auto-connect`,
    );
    return;
  }
  const result = await protocolManager.connect("LIQUID", {
    protocol: "LIQUID",
    mnemonic,
    esploraUrl,
    waterfalls,
    allowDefaultEsploraFallback: waterfalls && allowDefaultEsploraFallback,
    network,
    onWarning: (value: unknown) => {
      if (isCurrent()) onWarning(value);
    },
  } as unknown as ProtocolConfig);
  if (!isCurrent()) return;
  await afterConnect?.();
  if (!isCurrent()) return;
  return result;
}

export function connectLiquidAfterUnlock(params: LiquidUnlockParams): Promise<unknown> {
  return enqueueLiquidConnectionOperation(() => connectLiquidAfterUnlockInternal(params));
}
