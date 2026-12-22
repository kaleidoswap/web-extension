import { describe, expect, it } from "vitest";
import { useWalletStore } from "@/store/wallet-store";

describe("generateMasterMnemonic", () => {
  it("keeps the phrase already in the store", async () => {
    useWalletStore.setState({ masterMnemonic: null });
    const first = await useWalletStore.getState().generateMasterMnemonic();
    expect(first.split(" ")).toHaveLength(12);

    const second = await useWalletStore.getState().generateMasterMnemonic();
    expect(second).toBe(first);
    expect(useWalletStore.getState().masterMnemonic).toBe(first);
  });
});
