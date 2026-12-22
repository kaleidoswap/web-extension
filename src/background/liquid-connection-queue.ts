import { createSerialQueue } from "@/lib/runtime/serial-queue";

/**
 * Serialize Liquid adapter lifecycle operations. MV3 startup/unlock reconnects
 * and user-triggered connect/disconnect messages can overlap otherwise, allowing
 * an older connect to re-activate the adapter after a newer disconnect.
 */
export const enqueueLiquidConnectionOperation = createSerialQueue();
