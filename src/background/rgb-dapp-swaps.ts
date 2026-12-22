/**
 * window.rgb reverse swaps: a page asks this wallet to receive an RGB asset
 * for a Lightning payment, through the maker the wallet is configured with.
 *
 * The wallet creates the swap, keeps the preimage and claim key, and its own
 * watcher claims the maker's lock once the invoice is paid. The page only gets
 * the invoice to pay and a status to show. A swap is bound to the origin that
 * created it: a page reads only its own.
 */
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import {
  canonicalWireStatus,
  REVERSE_ABANDONED_STATUSES,
  REVERSE_LOCKUP_HINT_STATUSES,
} from "./maker-v2";
import { ProviderRequestError } from "./provider-errors";

export const DAPP_SWAP_REQUEST_TYPES = ["RGB_CREATE_REVERSE_SWAP", "RGB_GET_REVERSE_SWAP"] as const;
export type DappSwapRequestType = (typeof DAPP_SWAP_REQUEST_TYPES)[number];

/** What the wallet's reverse create returns, as far as this module reads it. */
export interface DappReverseCreated {
  id: string;
  invoice: string;
  invoiceAmount: number;
  /** Payout units the maker committed to lock (contract units for USDT-RGB). */
  receiveAmount: number;
  assetId: string;
}

/** The wallet's record of a reverse swap, as far as this module reads it. */
export interface DappReverseRecord {
  id: string;
  kind?: string;
  dappOrigin?: string;
  status?: string;
  claimTxid?: string;
  claimBroadcastAt?: number;
  claimConfirmedAt?: number;
  lockupLostAt?: number;
  lastError?: string;
}

export interface DappSwapDeps {
  /** The maker the wallet swaps with; throws when none is configured. */
  makerUrl(): Promise<string>;
  createReverse(request: {
    amountSats: number;
    to: "USDT-RGB";
    minReceive: number;
    dapp: { origin: string; makerUrl: string };
  }): Promise<DappReverseCreated>;
  getRecord(id: string): Promise<DappReverseRecord | null>;
  /** Show the confirmation popup; resolves whether the user approved. */
  confirm(request: {
    type: string;
    domain: string;
    params: Record<string, unknown>;
  }): Promise<boolean>;
}

const MAX_SWAP_ID_LENGTH = 64;

function invalid(message: string): ProviderRequestError {
  return new ProviderRequestError(message, "INVALID_PARAMS");
}

function positiveInteger(value: unknown, name: string): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0) {
    throw invalid(`${name} must be a positive whole number`);
  }
  return n;
}

// Earlier builds wrote the origin separately. Prefer the binding saved in the swap itself.
async function legacyOrigin(swapId: string): Promise<string | undefined> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.RGB_DAPP_REVERSE_SWAPS);
  const old = stored[STORAGE_KEYS.RGB_DAPP_REVERSE_SWAPS]?.[swapId];
  return old?.swapId === swapId ? old.origin : undefined;
}

/**
 * One word a page can act on, from the wallet's record. `paid` means the
 * maker has the payment and the wallet is waiting to claim; `claimed` that
 * the claim is broadcast; `settled` that it is confirmed.
 */
export function dappSwapState(record: DappReverseRecord): string {
  if (record.claimConfirmedAt) return "settled";
  if (record.lockupLostAt) return "failed";
  if (record.claimBroadcastAt) return "claimed";
  // A prepared claim still needs broadcasting, even if the maker reports expiry.
  if (record.claimTxid) return "paid";
  const status = canonicalWireStatus(record.status);
  if (REVERSE_ABANDONED_STATUSES.has(status) || status === "transaction.lockupFailed")
    return "failed";
  if (REVERSE_LOCKUP_HINT_STATUSES.has(status)) return "paid";
  return "created";
}

export async function handleDappSwapRequest(
  type: DappSwapRequestType,
  params: Record<string, unknown>,
  site: { origin: string; domain: string },
  deps: DappSwapDeps,
): Promise<Record<string, unknown>> {
  switch (type) {
    case "RGB_CREATE_REVERSE_SWAP": {
      const to = typeof params.to === "string" ? params.to : "";
      if (to !== "USDT-RGB") {
        throw new ProviderRequestError(
          `Lightning to ${to || "this asset"} is not offered to pages`,
          "METHOD_NOT_SUPPORTED",
        );
      }
      const amountSats = positiveInteger(params.amountSats, "amountSats");
      // Required: it is the figure the user approves, and the wallet refuses a
      // lock below it, so a page can never get more approved than it shows.
      const minReceive = positiveInteger(params.minReceive, "minReceive");
      const makerUrl = await deps.makerUrl();
      const confirmed = await deps.confirm({
        type: "RGB_CREATE_REVERSE_SWAP",
        domain: site.domain,
        params: { to, amountSats, minReceive, precision: 6, ticker: "USDT", makerUrl },
      });
      if (!confirmed) {
        throw new ProviderRequestError("Swap cancelled by user", "USER_REJECTED");
      }
      const created = await deps.createReverse({
        amountSats,
        to,
        minReceive,
        dapp: { origin: site.origin, makerUrl },
      });
      return {
        swapId: created.id,
        invoice: created.invoice,
        amountSats: created.invoiceAmount,
        receiveAmount: created.receiveAmount,
        assetId: created.assetId,
        makerUrl,
      };
    }

    case "RGB_GET_REVERSE_SWAP": {
      const swapId = typeof params.swapId === "string" ? params.swapId.trim() : "";
      if (!swapId || swapId.length > MAX_SWAP_ID_LENGTH) throw invalid("swapId is required");
      const record = await deps.getRecord(swapId);
      if (
        !record ||
        record.kind !== "reverse" ||
        (record.dappOrigin ?? (await legacyOrigin(swapId))) !== site.origin
      ) {
        throw new ProviderRequestError("No such swap for this site", "SWAP_NOT_FOUND");
      }
      const state = dappSwapState(record);
      return {
        swapId,
        state,
        status: record.status ?? null,
        claimTxid: state === "claimed" || state === "settled" ? (record.claimTxid ?? null) : null,
        error: record.lastError ?? null,
      };
    }
  }
}
