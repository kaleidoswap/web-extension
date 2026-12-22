import { create } from "zustand";
import { describe, expect, it } from "vitest";
import { createUiSlice } from "@/store/slices/ui.slice";
import type { WalletStore } from "@/store/slices/types";

function store() {
  return create<WalletStore>()(
    (...args) => ({ ...createUiSlice(...args), updateActivity: () => {} }) as WalletStore,
  );
}

describe("back navigation", () => {
  it("returns to the page the user came from, not a fixed parent", () => {
    const s = store();
    s.getState().setCurrentView("asset-detail");
    s.getState().setCurrentView("withdraw");
    s.getState().goBack("dashboard");
    expect(s.getState().currentView).toBe("asset-detail");
    s.getState().goBack("dashboard");
    expect(s.getState().currentView).toBe("dashboard");
  });

  it("walks back through several pages in order", () => {
    const s = store();
    s.getState().setCurrentView("settings");
    s.getState().setCurrentView("settings-security");
    s.getState().setCurrentView("settings-backup");
    s.getState().goBack("settings-security");
    expect(s.getState().currentView).toBe("settings-security");
    s.getState().goBack("settings");
    expect(s.getState().currentView).toBe("settings");
    s.getState().goBack("dashboard");
    expect(s.getState().currentView).toBe("dashboard");
  });

  it("uses the fallback when there is no history, e.g. a restored popup", () => {
    const s = store();
    s.setState({ currentView: "settings-backup", viewHistory: [] });
    s.getState().goBack("settings-security");
    expect(s.getState().currentView).toBe("settings-security");
  });

  it("starts a fresh stack on the dashboard", () => {
    const s = store();
    s.getState().setCurrentView("settings");
    s.getState().setCurrentView("dashboard");
    expect(s.getState().viewHistory).toEqual([]);
    s.getState().setCurrentView("deposit");
    s.getState().goBack("settings");
    expect(s.getState().currentView).toBe("dashboard");
  });

  it("does not record a view navigated to from itself", () => {
    const s = store();
    s.getState().setCurrentView("settings");
    s.getState().setCurrentView("settings");
    expect(s.getState().viewHistory).toEqual(["dashboard"]);
  });

  it("returns network settings to wherever they were opened from", () => {
    const s = store();
    s.getState().setCurrentView("settings");
    s.getState().setCurrentView("settings-networks");
    s.getState().openNetworkSettings("settings-account-spark");
    s.getState().closeNetworkSettings("settings");
    expect(s.getState().currentView).toBe("settings-networks");
  });
});
