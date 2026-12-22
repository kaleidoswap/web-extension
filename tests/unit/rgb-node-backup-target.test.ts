import { afterEach, expect, it, vi } from "vitest";
import { handleRouteMessage } from "@/background/routes";
import type { MiddlewareDeps } from "@/background/middleware";
import { rgbNodeBackupTarget } from "@/lib/runtime/rgb-node-backup-target";
import { kaleidoClientManager } from "@/protocols/rgb/client-manager";

afterEach(() => vi.restoreAllMocks());

function backupOn(nodeUrl: string, transport: "http" | "nwc") {
  const rln = { backup: vi.fn().mockResolvedValue(undefined), lockWallet: vi.fn() };
  vi.spyOn(kaleidoClientManager, "getConfig").mockReturnValue({ baseUrl: "", nodeUrl, transport });
  vi.spyOn(kaleidoClientManager, "getClient").mockReturnValue({ rln } as unknown as ReturnType<
    typeof kaleidoClientManager.getClient
  >);
  const execute = () =>
    handleRouteMessage({
      action: "BACKUP_RGB_NODE_FILE",
      data: {
        expectedTarget: rgbNodeBackupTarget("https://node.example/rln/"),
        backupPath: "/backups/rgb.zip",
        password: "test",
      },
      deps: { ensureAdapterConnected: vi.fn() } as unknown as MiddlewareDeps,
    });
  return { rln, execute };
}

it("creates the archive on the HTTP node selected when entering the form", async () => {
  const { rln, execute } = backupOn("https://node.example/rln", "http");
  await expect(execute()).resolves.toMatchObject({ backupPath: "/backups/rgb.zip" });
  expect(rln.backup).toHaveBeenCalledWith({ backup_path: "/backups/rgb.zip", password: "test" });
});

it.each([
  ["https://other.example/rln", "http"],
  ["https://node.example/rln", "nwc"],
] as const)(
  "rejects a switched or unsupported node without sending its backup password",
  async (url, transport) => {
    const { rln, execute } = backupOn(url, transport);
    await expect(execute()).rejects.toThrow();
    expect(rln.backup).not.toHaveBeenCalled();
    expect(rln.lockWallet).not.toHaveBeenCalled();
  },
);

it("only fingerprints HTTP(S) targets and keeps credential-bearing URLs out of metadata", () => {
  const original = "https://user:secret@node.example/rln?token=auth";
  expect(rgbNodeBackupTarget(original)).toMatch(/^[0-9a-f]{64}$/);
  expect(rgbNodeBackupTarget(original)).not.toBe(rgbNodeBackupTarget("https://node.example/rln"));
  expect(rgbNodeBackupTarget("nwc")).toBeNull();
});
