// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  LocalValidationDetails,
  NodeValidationDetails,
} from "@/components/settings/RgbValidationDetails";
import { getDefaultRgbL1Proxy, RGB_LN_PROXY_ENDPOINT } from "@/lib/config";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { getConnectedRgbNodeInfo } from "@/lib/runtime/background-api-protocol";

vi.mock("@/lib/runtime/background-api-protocol", () => ({ getConnectedRgbNodeInfo: vi.fn() }));
const read = vi.fn();
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("chrome", { storage: { local: { get: read } } });
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("shows the configured indexer and effective proxies, without URL credentials", async () => {
  read.mockResolvedValue({
    [STORAGE_KEYS.PROTOCOLS]: {
      rgbL1: {
        indexerUrl: "https://user:password@index.example/api?token=secret",
        transportEndpoints: [
          "rpcs://old.example/0.2/json-rpc",
          "rpcs://proxy.example/rgb#fragment",
        ],
      },
    },
  });
  await act(async () => root.render(createElement(LocalValidationDetails, { network: "signet" })));
  expect(container.textContent).toContain("https://index.example/api");
  expect(container.textContent).toContain("rpcs://proxy.example/rgb");
  expect(container.textContent).toContain("Signet");
  expect(container.textContent).not.toMatch(/password|secret|fragment|old.example/);
  expect(getConnectedRgbNodeInfo).not.toHaveBeenCalled();
});

it("shows the runtime proxy fallback for wallets with only a legacy endpoint", async () => {
  read.mockResolvedValue({
    [STORAGE_KEYS.PROTOCOLS]: {
      rgbL1: { transportEndpoints: ["rpcs://old.example/0.2/json-rpc"] },
    },
  });
  await act(async () =>
    root.render(createElement(LocalValidationDetails, { network: "mutinynet" })),
  );
  expect(container.textContent).toContain(getDefaultRgbL1Proxy("mutinynet"));
  expect(container.textContent).toContain("Mutinynet");
});

it("keeps an offline node distinct from a connected NWC node and the local WASM wallet", async () => {
  read.mockResolvedValue({ [STORAGE_KEYS.SAVED_RGB_TRANSPORT]: "nwc" });
  vi.mocked(getConnectedRgbNodeInfo).mockResolvedValue({
    alias: "Node A",
    synced_to_chain: false,
    block_height: 0,
  });
  await act(async () =>
    root.render(createElement(NodeValidationDetails, { network: "regtest", connected: false })),
  );
  expect(getConnectedRgbNodeInfo).not.toHaveBeenCalled();
  expect(container.textContent).toContain(RGB_LN_PROXY_ENDPOINT);
  await act(async () =>
    root.render(createElement(NodeValidationDetails, { network: "regtest", connected: true })),
  );
  expect(getConnectedRgbNodeInfo).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Node A");
  expect(container.textContent).toContain("Syncing");
  expect(container.textContent).not.toContain("rgb-lib-wasm");
});
