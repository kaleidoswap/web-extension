import { createSerialQueue } from "@/lib/runtime/serial-queue";

/**
 * Serialize mutations of the mutually-exclusive RGB_LN / RGB_L1 runtime.
 * Requests run in enqueue order even when an earlier operation rejects.
 */
export const enqueueRgbLifecycleOperation = createSerialQueue();
