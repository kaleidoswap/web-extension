import { expect, it, vi } from "vitest";
import { handleAssetMessage } from "@/background/assets";
import type { MiddlewareDeps } from "@/background/middleware";

function inspect(
  action: string,
  protocol: "RGB_L1" | "RGB_LN",
  adapter: { isConnected: () => boolean } & Record<string, unknown>,
) {
  return handleAssetMessage({
    action,
    data: { protocol, assetId: "rgb:selected" },
    deps: {
      protocolManager: {
        getAdapter(selected: string) {
          expect(selected).toBe(protocol);
          return adapter;
        },
      } as unknown as MiddlewareDeps["protocolManager"],
      ensureAdapterConnected: () => {
        throw new Error("Unexpected reconnect");
      },
    },
    ensureArkadeConnected: vi.fn(),
    ensureSparkConnected: vi.fn(),
  });
}

it("does not reconnect or fall back to another account when an RGB wallet goes offline", async () => {
  const offline = { isConnected: () => false, listAssets: vi.fn() };
  for (const action of ["LIST_RGB_WALLET_ASSETS", "GET_RGB_CONTRACT_METADATA"]) {
    await expect(inspect(action, "RGB_L1", offline)).rejects.toThrow("offline");
  }
  expect(offline.listAssets).not.toHaveBeenCalled();
});

it("reads the same public contract fields from the WASM wallet and the HTTP node", async () => {
  const wasm = vi.fn().mockResolvedValue({ assetSchema: "Nia", initialSupply: 0n });
  const node = vi.fn().mockResolvedValue({ asset_schema: "Nia", initial_supply: 0 });
  const expected = { assetId: "rgb:selected", schema: "Nia", initialSupply: "0" };
  await expect(
    inspect("GET_RGB_CONTRACT_METADATA", "RGB_L1", {
      isConnected: () => true,
      getRgbAssetMetadataRaw: wasm,
    }),
  ).resolves.toMatchObject(expected);
  await expect(
    inspect("GET_RGB_CONTRACT_METADATA", "RGB_LN", {
      isConnected: () => true,
      executeProtocolOperation: node,
    }),
  ).resolves.toMatchObject(expected);
  expect(wasm).toHaveBeenCalledWith("rgb:selected");
  expect(node).toHaveBeenCalledWith("getAssetMetadata", "rgb:selected");
});

it("reads only public node identity and sync fields from a connected RGB Lightning node", async () => {
  const getNodeInfo = vi.fn().mockResolvedValue({
    alias: "Example",
    pubkey: "02abc",
    block_height: 123,
    synced_to_chain: false,
    account_xpub_colored: "unused",
  });
  await expect(
    inspect("GET_CONNECTED_RGB_NODE_INFO", "RGB_LN", {
      isConnected: () => false,
      getNodeInfo,
    }),
  ).rejects.toThrow("offline");
  expect(getNodeInfo).not.toHaveBeenCalled();
  await expect(
    inspect("GET_CONNECTED_RGB_NODE_INFO", "RGB_LN", {
      isConnected: () => true,
      getNodeInfo,
    }),
  ).resolves.toEqual({
    alias: "Example",
    pubkey: "02abc",
    block_height: 123,
    synced_to_chain: false,
  });
});
