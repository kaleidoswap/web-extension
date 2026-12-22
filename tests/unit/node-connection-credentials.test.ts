// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "@/lib/runtime/storage-keys";
import { clearStorage, seedStorage } from "./setup";

const mocks = vi.hoisted(() => ({
  connectToMaker: vi.fn(),
  loadDecryptedJwtForNode: vi.fn(),
}));

vi.mock("@/store/wallet-store", () => {
  const wallet = {
    accounts: { RGB: { connected: false } },
    isConnecting: false,
    masterMnemonic: "wallet fixture",
    connectToMaker: mocks.connectToMaker,
  };
  return { useWalletStore: (select = (state: typeof wallet) => state) => select(wallet) };
});
vi.mock("@/lib/wallet/credential-store", () => ({
  loadDecryptedJwtForNode: mocks.loadDecryptedJwtForNode,
  loadDecryptedNwcUri: vi.fn().mockResolvedValue(""),
}));
vi.mock("@/lib/runtime/background-api-protocol", () => ({
  lightningNwcGetStatus: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/runtime/host-permissions", () => ({
  ensureOriginsPermission: vi.fn().mockResolvedValue(undefined),
}));

import { NodeConnection } from "@/components/NodeConnection";

const SAVED_NODE = "https://saved-node.example";
const NEXT_NODE = "https://next-node.example";
const MAKER = "https://maker.example";
let root: Root;

function input(id: string): HTMLInputElement {
  return document.getElementById(id) as HTMLInputElement;
}

async function enter(id: string, value: string): Promise<void> {
  await act(() => {
    const element = input(id);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function connect(): Promise<void> {
  const button = [...document.querySelectorAll("button")].at(-1);
  if (!button) throw new Error("The Connect button is missing");
  await act(async () => button.click());
}

async function mount(): Promise<void> {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(NodeConnection)));
}

describe("Node connection credential ownership", () => {
  beforeEach(() => {
    clearStorage();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mocks.connectToMaker.mockReset().mockResolvedValue(true);
    mocks.loadDecryptedJwtForNode.mockReset().mockResolvedValue("saved-credential-fixture");
    seedStorage({
      [STORAGE_KEYS.SAVED_NODE_URL]: SAVED_NODE,
      [STORAGE_KEYS.SAVED_MAKER_URL]: MAKER,
    });
  });

  afterEach(async () => {
    await act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("prefills the saved node through its owner-bound loader and keeps equivalent URL edits", async () => {
    await mount();
    expect(mocks.loadDecryptedJwtForNode).toHaveBeenCalledWith("wallet fixture", SAVED_NODE);
    await enter("node-url", `${SAVED_NODE}/`);
    await connect();
    expect(mocks.connectToMaker).toHaveBeenCalledWith(
      MAKER,
      SAVED_NODE,
      "saved-credential-fixture",
      { switchExternalNode: false },
    );
  });

  it("clears the token on endpoint change and accepts a token entered for the new endpoint", async () => {
    await mount();
    await enter("node-url", NEXT_NODE);
    expect(input("jwt").value).toBe("");
    await connect();
    expect(mocks.connectToMaker).toHaveBeenLastCalledWith(MAKER, NEXT_NODE, undefined, {
      switchExternalNode: false,
    });

    await enter("jwt", "new-credential-fixture");
    await connect();
    expect(mocks.connectToMaker).toHaveBeenLastCalledWith(
      MAKER,
      NEXT_NODE,
      "new-credential-fixture",
      { switchExternalNode: false },
    );
  });

  it("keeps explicit entry when an earlier prefill completes later", async () => {
    let finishPrefill!: (value: string) => void;
    mocks.loadDecryptedJwtForNode.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finishPrefill = resolve;
      }),
    );
    await mount();
    await enter("jwt", "explicit-credential-fixture");
    await act(async () => finishPrefill("saved-credential-fixture"));
    expect(input("jwt").value).toBe("explicit-credential-fixture");
  });
});
