const controllers = new Map<string, AbortController>();

/** Starts tracking a preview so a later cancel can stop its sync and dry run. */
export function beginAbortablePreview(operationId: string): AbortSignal {
  controllers.get(operationId)?.abort();
  const controller = new AbortController();
  controllers.set(operationId, controller);
  return controller.signal;
}

export function endAbortablePreview(operationId: string, signal: AbortSignal): void {
  if (controllers.get(operationId)?.signal === signal) controllers.delete(operationId);
}

/** Aborts a running preview; false when it already finished. */
export function abortPreview(operationId: string): boolean {
  const controller = controllers.get(operationId);
  if (!controller) return false;
  controller.abort();
  controllers.delete(operationId);
  return true;
}
