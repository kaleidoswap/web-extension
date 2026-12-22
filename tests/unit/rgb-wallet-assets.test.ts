// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RgbWalletAssets } from "@/components/settings/RgbWalletAssets";
import { findListedRgbContract, rgbContractMetadata } from "@/lib/assets/rgb-contract-metadata";

const mocks = vi.hoisted(() => ({
  listConnectedRgbAssets: vi.fn(),
  getRgbContractMetadata: vi.fn(),
  store: {
    balanceVisible: true,
    accounts: {
      RGB_L1: { connected: true, network: "mainnet", networkChangedAt: 1 },
      RGB: { connected: true, network: "regtest", networkChangedAt: 2 },
    },
  },
}));
vi.mock("@/lib/runtime/background-api-protocol", () => mocks);
vi.mock("@/store/wallet-store", () => ({
  useWalletStore: (select: (state: typeof mocks.store) => unknown) => select(mocks.store),
}));

const contract = {
  id: "rgb:contract",
  ticker: "BTC",
  name: "Test contract",
  precision: 2,
  protocol: "RGB_L1",
  balance: { total: 350, available: 200, pending: 150 },
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.getRgbContractMetadata.mockReset();
  mocks.listConnectedRgbAssets.mockReset();
  mocks.store.balanceVisible = true;
});
afterEach(() => act(() => root.unmount()));

it("joins the NWC contract record by ID and preserves the node's schema and supply", () => {
  const list = {
    nia: [{ asset_id: "rgb:different", ticker: "TOKEN" }],
    ifa: [{ asset_id: "rgb:selected", ticker: "TOKEN", issued_supply: "10000000000000000001" }],
  };
  expect(
    rgbContractMetadata("rgb:selected", findListedRgbContract("rgb:selected", list)),
  ).toMatchObject({
    schema: "ifa",
    issuedSupply: "10000000000000000001",
  });
  expect(findListedRgbContract("rgb:missing", list)).toBeNull();
});

it("lists assets immediately, reads metadata on selection and distinguishes an RGB asset named BTC from bitcoin", async () => {
  mocks.listConnectedRgbAssets.mockResolvedValue([
    contract,
    { ...contract, id: "BTC", name: "Bitcoin" },
  ]);
  mocks.getRgbContractMetadata.mockResolvedValue(
    rgbContractMetadata(contract.id, {
      assetSchema: "Nia",
      initialSupply: 12345678901234567890n,
      precision: 2,
      timestamp: 1,
      media: { mime: "image/png", digest: "abc", filePath: "/wallet/private" },
    }),
  );
  await act(async () => root.render(createElement(RgbWalletAssets, { protocol: "RGB_L1" })));
  expect(container.querySelector("h3")?.textContent).toBe("Wallet assets");
  expect(container.querySelector("h2 button")).toBeNull();
  expect(mocks.listConnectedRgbAssets).toHaveBeenCalledWith("RGB_L1");
  expect(mocks.getRgbContractMetadata).not.toHaveBeenCalled();
  expect(container.textContent).toContain("3.5 BTC");
  expect(container.textContent).not.toContain("Bitcoin");
  const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(mocks.getRgbContractMetadata).toHaveBeenCalledWith("rgb:contract", "RGB_L1");
  expect(container.textContent).toContain("123,456,789,012,345,678.9");
  expect(container.querySelector("pre")?.textContent).toContain(
    '"initialSupply": "12345678901234567890"',
  );
  expect(container.textContent).not.toContain("/wallet/private");
});

it("drops the previous account on switch, masks wallet balances and retries failed reads", async () => {
  mocks.store.balanceVisible = false;
  mocks.listConnectedRgbAssets
    .mockResolvedValueOnce([contract])
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce([]);
  await act(async () => root.render(createElement(RgbWalletAssets, { protocol: "RGB_L1" })));
  expect(container.textContent).toContain("••••••");
  expect(container.textContent).not.toContain("3.5");
  await act(async () => root.render(createElement(RgbWalletAssets, { protocol: "RGB" })));
  expect(mocks.listConnectedRgbAssets).toHaveBeenCalledWith("RGB_LN");
  expect(container.textContent).not.toContain("Test contract");
  expect(container.textContent).toContain("Could not load");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Reload wallet assets"]')!.click(),
  );
  expect(container.textContent).toContain("No RGB assets found");
});

it("ignores a pending inventory response from the previously open account", async () => {
  let finishLocalRead!: (assets: (typeof contract)[]) => void;
  mocks.listConnectedRgbAssets
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLocalRead = resolve;
        }),
    )
    .mockResolvedValueOnce([]);
  await act(async () => root.render(createElement(RgbWalletAssets, { protocol: "RGB_L1" })));
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Loading wallet assets…");
  expect(
    container.querySelector<HTMLButtonElement>('[aria-label="Reload wallet assets"]')?.disabled,
  ).toBe(true);
  await act(async () => root.render(createElement(RgbWalletAssets, { protocol: "RGB" })));
  await act(async () => finishLocalRead([contract]));
  expect(container.textContent).toContain("No RGB assets found");
  expect(container.textContent).not.toContain(contract.name);
});

it("keeps the inventory's contract fields available while additional metadata is unavailable", async () => {
  mocks.listConnectedRgbAssets.mockResolvedValue([contract]);
  mocks.getRgbContractMetadata
    .mockRejectedValueOnce(new Error("Read failed"))
    .mockResolvedValueOnce(null);
  await act(async () => root.render(createElement(RgbWalletAssets, { protocol: "RGB_L1" })));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click(),
  );
  const payload = () => JSON.parse(container.querySelector("pre")!.textContent!);
  expect(container.textContent).toContain("Could not read contract metadata.");
  expect(payload()).toEqual({
    assetId: contract.id,
    name: contract.name,
    ticker: "BTC",
    precision: 2,
  });
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[role="status"] button')!.click(),
  );
  expect(container.textContent).toContain(
    "This connection does not expose additional contract metadata.",
  );
  expect(payload().assetId).toBe(contract.id);
});
