import type { IconName } from "kaleido-ui";

export type BottomNavView = "dashboard" | "swap" | "activity-list" | "settings";

export type BottomNavItem = {
  id: BottomNavView;
  label: string;
  iconName: IconName;
};

export const bottomNavItems: BottomNavItem[] = [
  { id: "dashboard", label: "Wallet", iconName: "account_balance_wallet" },
  { id: "swap", label: "Swap", iconName: "swap_horiz" },
  { id: "activity-list", label: "Activity", iconName: "history" },
  { id: "settings", label: "Settings", iconName: "settings" },
];
