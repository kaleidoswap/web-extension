import { log } from "@/lib/log";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { WalletStatePayload, ProtocolStatus } from "@/lib/wallet/state";

export function buildWalletStatePayload(params: {
  protocolManager: ProtocolManager;
  walletMnemonic: string | null;
  rgbConfigured: boolean;
  rgbL1Configured?: boolean;
  liquidConfigured?: boolean;
  barkConfigured?: boolean;
  /** Spark and Arkade the user turned off report "unconfigured", not "error". */
  sparkEnabled?: boolean;
  arkadeEnabled?: boolean;
  unlocking?: boolean;
  /**
   * Protocol connects are still in flight (unlock or service-worker restore).
   * A configured protocol that has not connected yet reports "connecting"
   * rather than "error" / "unconfigured" until its connect settles.
   */
  connecting?: boolean;
}): WalletStatePayload {
  const {
    protocolManager,
    walletMnemonic,
    rgbConfigured,
    rgbL1Configured = false,
    liquidConfigured = false,
    barkConfigured = false,
    sparkEnabled = true,
    arkadeEnabled = true,
    unlocking,
    connecting = false,
  } = params;
  const isLocked = walletMnemonic === null;
  const pending = connecting && !isLocked;

  const sparkAdapter = (() => {
    try {
      return protocolManager.getAdapter("SPARK");
    } catch {
      return null;
    }
  })();
  const arkadeAdapter = (() => {
    try {
      return protocolManager.getAdapter("ARKADE");
    } catch {
      return null;
    }
  })();
  const rgbAdapter = (() => {
    try {
      return protocolManager.getAdapter("RGB_LN");
    } catch {
      return null;
    }
  })();
  const rgbL1Adapter = (() => {
    try {
      return protocolManager.getAdapter("RGB_L1");
    } catch {
      return null;
    }
  })();
  const liquidAdapter = (() => {
    try {
      return protocolManager.getAdapter("LIQUID");
    } catch {
      return null;
    }
  })();
  const barkAdapter = (() => {
    try {
      return protocolManager.getAdapter("BARK");
    } catch {
      return null;
    }
  })();

  const spark: ProtocolStatus = sparkAdapter?.isConnected()
    ? "connected"
    : isLocked || !sparkEnabled
      ? "unconfigured"
      : pending
        ? "connecting"
        : "error";
  const arkade: ProtocolStatus = arkadeAdapter?.isConnected()
    ? "connected"
    : isLocked || !arkadeEnabled
      ? "unconfigured"
      : pending
        ? "connecting"
        : "error";
  const optIn = (connected: boolean | undefined, configured: boolean): ProtocolStatus =>
    connected ? "connected" : pending && configured ? "connecting" : "unconfigured";
  // A saved node URL alone does not mean RLN mode: L1 mode never connects it.
  const rgb = optIn(rgbAdapter?.isConnected(), rgbConfigured && !rgbL1Configured);
  const rgbL1 = optIn(rgbL1Adapter?.isConnected(), rgbL1Configured);
  const liquid = optIn(liquidAdapter?.isConnected(), liquidConfigured);
  // Opt-in like Liquid/RGB-L1: not being connected is the normal state, never
  // an error, even with the wallet unlocked.
  const bark: ProtocolStatus = barkAdapter?.isConnected() ? "connected" : "unconfigured";

  const activeProtocol = protocolManager.getActiveProtocol() ?? null;
  if (activeProtocol) {
    const activeAdapter = (() => {
      try {
        return protocolManager.getAdapter(activeProtocol);
      } catch {
        return null;
      }
    })();
    if (!activeAdapter?.isConnected()) {
      log.warn(
        `[Background] Inconsistent wallet state: active protocol ${activeProtocol} is not connected`,
      );
    }
  }
  if (rgbAdapter?.isConnected() && !rgbConfigured) {
    log.warn("[Background] Inconsistent wallet state: RGB is connected but rgbConfigured=false");
  }

  const anyConnected =
    sparkAdapter?.isConnected() ||
    arkadeAdapter?.isConnected() ||
    rgbAdapter?.isConnected() ||
    rgbL1Adapter?.isConnected() ||
    liquidAdapter?.isConnected() ||
    barkAdapter?.isConnected();
  const walletStatus =
    unlocking || (pending && !anyConnected)
      ? "unlocking"
      : isLocked
        ? "locked"
        : anyConnected
          ? "connected"
          : "error";

  return {
    walletStatus,
    protocols: { spark, arkade, bark, rgb, rgbL1, liquid },
    rgbConfigured: rgbAdapter?.isConnected() ? true : rgbConfigured,
    rgbL1Configured: rgbL1Adapter?.isConnected() ? true : rgbL1Configured,
    liquidConfigured: liquidAdapter?.isConnected() ? true : liquidConfigured,
    barkConfigured: barkAdapter?.isConnected() ? true : barkConfigured,
    sparkEnabled,
    arkadeEnabled,
    activeProtocol,
  };
}

export function broadcastWalletStateChanged(state: WalletStatePayload): void {
  void chrome.runtime.sendMessage({ action: "WALLET_STATE_CHANGED", data: state }).catch(() => {}); // no listeners yet
}
