/**
 * Shared wallet state types used by both the background service worker
 * and the popup UI to communicate wallet connection status.
 */

import type { ProtocolType } from "@/protocols/types/base";

export type WalletStatus =
  "uninitialized" | "locked" | "unlocking" | "connected" | "partial" | "error";
export type ProtocolStatus = "unconfigured" | "connecting" | "connected" | "error";

/**
 * Every protocol account the wallet tracks, at its default status.
 *
 * Lives here rather than in the store slice so consumers that only need the
 * account LIST — diagnostics, tests — don't have to import a Zustand slice and
 * take its module-level side effects with it. Add an account here and it reaches
 * the store and the feedback diagnostics together.
 */
export const DEFAULT_PROTOCOL_STATUSES = {
  spark: "unconfigured",
  arkade: "unconfigured",
  bark: "unconfigured",
  rgb: "unconfigured",
  rgbL1: "unconfigured",
  liquid: "unconfigured",
} as const satisfies Record<string, ProtocolStatus>;

export interface WalletStatePayload {
  walletStatus: WalletStatus;
  protocols: {
    spark: ProtocolStatus;
    arkade: ProtocolStatus;
    bark: ProtocolStatus;
    rgb: ProtocolStatus;
    rgbL1: ProtocolStatus;
    liquid: ProtocolStatus;
  };
  rgbConfigured: boolean;
  rgbL1Configured: boolean;
  liquidConfigured: boolean;
  barkConfigured: boolean;
  /** False when the user turned Spark or Arkade off; absent means on. */
  sparkEnabled?: boolean;
  arkadeEnabled?: boolean;
  activeProtocol: ProtocolType | null;
}
