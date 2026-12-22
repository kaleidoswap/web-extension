/**
 * window.rgb.issueAsset must never reach the wallet without an explicit,
 * per-request user confirmation, and a denial must reach the dApp as an error.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBackgroundMessageHandlers } from "@/background/messages";
import { approveWebAppOrigin } from "@/background/permission-store";
import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import { clearStorage } from "./setup";

const ORIGIN = "https://rgb-issue.example";
const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const ISSUE = { schema: "nia", ticker: "PIN", name: "Pinned", amounts: [1000], precision: 0 };

function setup() {
  const rgb = {
    isConnected: () => true,
    getConnectionInfo: vi.fn().mockResolvedValue({ network: "signet" }),
    issueAssetNia: vi.fn().mockResolvedValue({ assetId: "rgb:issued", asset: {} }),
  };
  const manager = {
    getActiveProtocol: () => "RGB_L1",
    getActiveAdapter: vi.fn(() => rgb),
    getSupportedProtocols: () => ["RGB_L1"],
    getAdapter: vi.fn((p: string) => {
      if (p === "RGB_L1") return rgb;
      throw new Error("Not registered");
    }),
  };
  const handlers = createBackgroundMessageHandlers({
    protocolManager: manager as unknown as ProtocolManager,
    saveActiveProtocol: vi.fn().mockResolvedValue(undefined),
    isWalletLocked: vi.fn().mockResolvedValue(false),
    getWalletMnemonic: () => MNEMONIC,
    ensureAdapterConnected: vi.fn().mockResolvedValue(undefined),
  });
  const issue = () => {
    const p = handlers.handleWebAppRequest({
      type: "RGB_ISSUE_ASSET",
      params: ISSUE,
      origin: ORIGIN,
      domain: "rgb-issue.example",
    });
    p.catch(() => {});
    return p;
  };
  return { rgb, handlers, issue };
}

async function pendingConfirmations(): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const area of [chrome.storage.session, chrome.storage.local]) {
    const stored = await area.get("pendingConfirmations");
    out.push(...Object.values((stored.pendingConfirmations as object) ?? {}));
  }
  return out as Record<string, unknown>[];
}

async function waitForPrompt(): Promise<Record<string, unknown>> {
  let pending: Record<string, unknown> | undefined;
  await vi.waitFor(async () => {
    [pending] = await pendingConfirmations();
    expect(pending?.requestId).toEqual(expect.stringMatching(/^confirmation_/));
  });
  return pending!;
}

async function rejectionOf(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => undefined,
    (e: unknown) => e,
  );
}

beforeEach(async () => {
  Object.assign(chrome, {
    windows: {
      create: vi.fn().mockResolvedValue({ id: 1 }),
      remove: vi.fn().mockResolvedValue(undefined),
      onRemoved: { addListener: vi.fn() },
    },
    runtime: {
      ...chrome.runtime,
      getURL: vi.fn((path: string) => `chrome-extension://test-extension-id/${path}`),
    },
  });
  await clearStorage();
});

describe("window.rgb issueAsset approval gate", () => {
  it("prompts before issuing and does not touch the wallet while undecided", async () => {
    await approveWebAppOrigin(ORIGIN);
    const { rgb, handlers, issue } = setup();
    const issuing = issue();

    const pending = await waitForPrompt();
    expect(pending.type).toBe("RGB_ISSUE_ASSET");
    expect(chrome.windows.create).toHaveBeenCalled();
    expect(rgb.issueAssetNia).not.toHaveBeenCalled();
    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: pending.requestId as string,
    });
    await rejectionOf(issuing);
  });

  it("a denial rejects the dApp call and never reaches the wallet", async () => {
    await approveWebAppOrigin(ORIGIN);
    const { rgb, handlers, issue } = setup();
    const p = issue();

    const pending = await waitForPrompt();
    await handlers.handleConfirmationResponse({
      approved: false,
      requestId: pending.requestId as string,
    });

    const err = await rejectionOf(p);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/cancelled by user/i);
    expect(rgb.issueAssetNia).not.toHaveBeenCalled();
  });

  it("only an explicit approval hands the request to the wallet", async () => {
    await approveWebAppOrigin(ORIGIN);
    const { rgb, handlers, issue } = setup();
    const p = issue();

    const pending = await waitForPrompt();
    expect(rgb.issueAssetNia).not.toHaveBeenCalled();
    await handlers.handleConfirmationResponse({
      approved: true,
      requestId: pending.requestId as string,
    });

    await expect(p).resolves.toMatchObject({ assetId: "rgb:issued" });
    expect(rgb.issueAssetNia).toHaveBeenCalledTimes(1);
    expect(rgb.issueAssetNia).toHaveBeenCalledWith({
      ticker: "PIN",
      name: "Pinned",
      precision: 0,
      amounts: [1000],
    });
  });

  it.each([
    ["an allowlist without issueAsset", ["sendPayment"]],
    ["a legacy record with no allowlist", undefined],
  ])("%s is refused before any prompt or wallet call", async (_label, methods) => {
    await chrome.storage.local.set({
      webappPermissions: {
        [ORIGIN]: { origin: ORIGIN, approvedAt: Date.now(), ...(methods ? { methods } : {}) },
      },
    });
    const { rgb, issue } = setup();

    const err = await rejectionOf(issue());
    // A record without any capability is not a wallet connection at all.
    expect((err as Error).message).toMatch(
      methods ? /not permitted to use "issueAsset"/ : /Website is not connected/,
    );
    expect(await pendingConfirmations()).toHaveLength(0);
    expect(rgb.issueAssetNia).not.toHaveBeenCalled();
  });
});
