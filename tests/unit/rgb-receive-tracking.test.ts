import { beforeEach, describe, expect, it, vi } from "vitest";
import * as backgroundApi from "@/lib/runtime/background-api-protocol";
import {
  readRgbReceiveState,
  rgbReceiveStateFromStatus,
} from "@/lib/transfers/rgb-receive-tracking";

vi.mock("@/lib/runtime/background-api-protocol", () => ({
  listNodeTransfers: vi.fn(),
  listAllAssets: vi.fn(),
}));

const listNodeTransfersMock = vi.mocked(backgroundApi.listNodeTransfers);
const listAllAssetsMock = vi.mocked(backgroundApi.listAllAssets);

const ASSET = "rgb:usdt";

beforeEach(() => {
  listNodeTransfersMock.mockReset();
  listAllAssetsMock.mockReset().mockResolvedValue([]);
});

describe("rgbReceiveStateFromStatus", () => {
  it("maps rgb-lib statuses, string or enum-object", () => {
    expect(rgbReceiveStateFromStatus("WaitingCounterparty")).toBe("waiting");
    expect(rgbReceiveStateFromStatus({ WaitingConfirmations: null })).toBe("incoming");
    expect(rgbReceiveStateFromStatus("WaitingSafeHeight")).toBe("held");
    expect(rgbReceiveStateFromStatus("Settled")).toBe("received");
    expect(rgbReceiveStateFromStatus("Failed")).toBe("failed");
    expect(rgbReceiveStateFromStatus(undefined)).toBe(null);
  });
});

describe("readRgbReceiveState", () => {
  it("reads the invoice's transfer under its asset", async () => {
    listNodeTransfersMock.mockResolvedValue({
      transfers: [
        { recipient_id: "other", status: "Settled" },
        { recipient_id: "inv", status: "WaitingConfirmations" },
      ],
    });
    await expect(
      readRgbReceiveState({ recipientId: "inv", assetId: ASSET, protocol: "RGB_L1" }),
    ).resolves.toBe("incoming");
    expect(listNodeTransfersMock).toHaveBeenCalledWith({ asset_id: ASSET }, "RGB_L1");
    expect(listAllAssetsMock).not.toHaveBeenCalled();
  });

  it("finds an unspecified-asset invoice still in the unassigned bucket", async () => {
    listNodeTransfersMock.mockResolvedValue({
      transfers: [{ recipient_id: "any", status: "WaitingCounterparty" }],
    });
    await expect(
      readRgbReceiveState({ recipientId: "any", assetId: null, protocol: "RGB_L1" }),
    ).resolves.toBe("waiting");
    expect(listNodeTransfersMock).toHaveBeenCalledWith({}, "RGB_L1");
  });

  // Once paid, rgb-lib files the transfer under the asset it received.
  it("follows an unspecified-asset invoice into the asset it was paid in", async () => {
    listNodeTransfersMock.mockImplementation(async (opts) => ({
      transfers:
        opts?.asset_id === ASSET ? [{ recipient_id: "any", status: "WaitingConfirmations" }] : [],
    }));
    listAllAssetsMock.mockResolvedValue([
      { id: "BTC", protocol: "RGB_L1" },
      { id: "rgb:other-wallet", protocol: "RGB_LN" },
      { id: ASSET, protocol: "RGB_L1" },
    ] as never);
    await expect(
      readRgbReceiveState({ recipientId: "any", assetId: null, protocol: "RGB_L1" }),
    ).resolves.toBe("incoming");
    expect(listNodeTransfersMock).toHaveBeenCalledTimes(2);
  });

  it("returns null when the invoice is nowhere to be found", async () => {
    listNodeTransfersMock.mockResolvedValue({ transfers: [] });
    await expect(
      readRgbReceiveState({ recipientId: "gone", assetId: ASSET, protocol: "RGB_L1" }),
    ).resolves.toBe(null);
  });
});
