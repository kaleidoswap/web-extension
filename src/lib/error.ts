import { ErrorCode, ProtocolError } from "@/protocols/types/base";

/**
 * Extract a human-readable message from an unknown caught value.
 * Use this in every catch block instead of inline `err instanceof Error ? err.message : 'fallback'`.
 */
export function getErrorMessage(err: unknown, fallback = "An unexpected error occurred"): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string" && err.length > 0) return err;
  return fallback;
}

/**
 * Extract the error code from a ProtocolError, or undefined for other error types.
 */
export function getErrorCode(err: unknown): string | undefined {
  if (err instanceof ProtocolError) return err.code;
  if (
    err &&
    typeof err === "object" &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string"
  ) {
    return (err as { code: string }).code;
  }
  return undefined;
}

/**
 * Check whether an error is a connection-related ProtocolError.
 */
export function isConnectionError(err: unknown): boolean {
  return getErrorCode(err) === ErrorCode.CONNECTION_ERROR;
}
