import type { ReactNode } from "react";

declare module "kaleido-ui" {
  interface AssetSelectorOption {
    protocol?: string;
    venue?: string;
    assetId?: string;
  }

  interface SwapInputCardProps {
    fromSelectedId?: string;
    toSelectedId?: string;
    fromDisplayUnit?: "token" | "sats" | "BTC" | "mBTC";
    receiveDisplayUnit?: "token" | "sats" | "BTC" | "mBTC";
    submitIcon?: ReactNode;
  }
}
