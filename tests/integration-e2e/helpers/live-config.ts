type Env = Record<string, string | undefined>;

export type DisabledLiveConfig = {
  enabled: false;
  skipReason: string;
};

export type FlashnetPopupConfig =
  | DisabledLiveConfig
  | {
      enabled: true;
      amountSats: number;
      fromTicker: string;
      toTicker: string;
      settlementTimeoutMs: number;
    };

export type RlnSwapPopupConfig =
  | DisabledLiveConfig
  | {
      enabled: true;
      amountSats: number;
      fromTicker: "BTC";
      toTicker: string;
      settlementTimeoutMs: number;
    };

export type RlnLightningPopupConfig =
  | DisabledLiveConfig
  | {
      enabled: true;
      amountSats: number;
      settlementTimeoutMs: number;
    };

function positiveInteger(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

function requirePresent(env: Env, name: string, suite: string): void {
  if (!env[name]?.trim()) {
    throw new Error(
      `${name} must be set for the enabled ${suite} suite. ` +
        "Keep funded credentials in protected CI variables; do not place them in the repository.",
    );
  }
}

export function resolveFlashnetPopupConfig(env: Env): FlashnetPopupConfig {
  if (env.FLASHNET_POPUP_INTEGRATION !== "true") {
    return {
      enabled: false,
      skipReason:
        "FLASHNET_POPUP_INTEGRATION is not true; the funded Flashnet popup suite is opt-in.",
    };
  }

  requirePresent(env, "FLASHNET_MNEMONIC", "Flashnet popup");

  return {
    enabled: true,
    amountSats: positiveInteger(env, "FLASHNET_SWAP_AMOUNT_SATS", 2_500),
    fromTicker: "BTC",
    toTicker: "USDB",
    settlementTimeoutMs: positiveInteger(env, "FLASHNET_SETTLEMENT_TIMEOUT_MS", 5 * 60_000),
  };
}

export function resolveRlnSwapPopupConfig(env: Env): RlnSwapPopupConfig {
  if (env.RLN_SWAP_INTEGRATION !== "true") {
    return {
      enabled: false,
      skipReason: "RLN_SWAP_INTEGRATION is not true; the funded maker/RLN popup suite is opt-in.",
    };
  }

  requirePresent(env, "RLN_PRIMARY_NODE_URL", "maker/RLN popup");
  requirePresent(env, "RLN_SWAP_ASSET_TICKER", "maker/RLN popup");
  const toTicker = env.RLN_SWAP_ASSET_TICKER!.trim().toUpperCase();
  if (toTicker === "BTC") {
    throw new Error("RLN_SWAP_ASSET_TICKER must identify an RGB asset, not BTC.");
  }

  return {
    enabled: true,
    amountSats: positiveInteger(env, "RLN_SWAP_AMOUNT_SATS", 3_000),
    fromTicker: "BTC",
    toTicker,
    settlementTimeoutMs: positiveInteger(env, "RLN_SETTLEMENT_TIMEOUT_MS", 5 * 60_000),
  };
}

export function resolveRlnLightningPopupConfig(env: Env): RlnLightningPopupConfig {
  if (env.RLN_LIGHTNING_INTEGRATION !== "true") {
    return {
      enabled: false,
      skipReason:
        "RLN_LIGHTNING_INTEGRATION is not true; the funded two-node Lightning popup suite is opt-in.",
    };
  }

  requirePresent(env, "RLN_PRIMARY_NODE_URL", "two-node RLN Lightning popup");
  requirePresent(env, "RLN_COUNTERPARTY_NODE_URL", "two-node RLN Lightning popup");
  const sameEndpoint = env.RLN_PRIMARY_NODE_URL!.trim() === env.RLN_COUNTERPARTY_NODE_URL!.trim();
  const primaryAuth = env.RLN_PRIMARY_BISCUIT?.trim();
  const counterpartyAuth = env.RLN_COUNTERPARTY_BISCUIT?.trim();
  if (sameEndpoint && (!primaryAuth || !counterpartyAuth || primaryAuth === counterpartyAuth)) {
    throw new Error(
      "RLN Lightning settlement requires two distinct nodes (different URLs, or distinct authenticated tenants at one URL).",
    );
  }

  return {
    enabled: true,
    amountSats: positiveInteger(env, "RLN_LN_AMOUNT_SATS", 1_500),
    settlementTimeoutMs: positiveInteger(env, "RLN_SETTLEMENT_TIMEOUT_MS", 5 * 60_000),
  };
}
