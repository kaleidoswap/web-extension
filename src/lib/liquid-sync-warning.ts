export const LIQUID_WATERFALLS_FALLBACK_CODE = "LIQUID_WATERFALLS_FALLBACK" as const;

export type LiquidSyncWarningCode = typeof LIQUID_WATERFALLS_FALLBACK_CODE;

export interface LiquidSyncWarning {
  code: LiquidSyncWarningCode;
  message: string;
  occurredAt: number;
}

const WATERFALLS_FALLBACK_MESSAGE = "Liquid Waterfalls failed; using standard Esplora fallback.";

const MESSAGE_BY_CODE: Record<LiquidSyncWarningCode, string> = {
  [LIQUID_WATERFALLS_FALLBACK_CODE]: WATERFALLS_FALLBACK_MESSAGE,
};

/** Accept only known warning codes and cap untrusted diagnostic text — the
 * message is always the hardcoded copy for that code, never caller-supplied. */
export function sanitizeLiquidSyncWarning(
  value: unknown,
  occurredAt = Date.now(),
): LiquidSyncWarning | null {
  if (!value || typeof value !== "object") return null;
  const warning = value as Record<string, unknown>;
  const code = warning.code;
  if (code !== LIQUID_WATERFALLS_FALLBACK_CODE) {
    return null;
  }

  return {
    code,
    message: MESSAGE_BY_CODE[code],
    occurredAt,
  };
}

export function isLiquidSyncWarning(value: unknown): value is LiquidSyncWarning {
  if (!value || typeof value !== "object") return false;
  const warning = value as Record<string, unknown>;
  const code = warning.code;
  return (
    code === LIQUID_WATERFALLS_FALLBACK_CODE &&
    warning.message === MESSAGE_BY_CODE[code] &&
    typeof warning.occurredAt === "number"
  );
}
