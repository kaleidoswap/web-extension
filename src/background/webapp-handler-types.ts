import type { ProtocolManager } from "@/protocols/manager/ProtocolManager";
import type { IProtocolAdapter } from "@/protocols/base/IProtocolAdapter";
import type { ConfirmationRequest } from "./confirmations";
import type { RunWithDappAuthority } from "./dapp-authority";

/** Internal context supplied only after the shared dispatcher authorizes a request. */
export interface WebappHandlerContext {
  type: string;
  params: Record<string, unknown>;
  origin: string;
  domain?: string;
  protocolManager: ProtocolManager;
  adapter: IProtocolAdapter;
  getWalletMnemonic: () => string | null;
  getActiveBitcoinNetwork: () => Promise<string | undefined>;
  showUserConfirmation: (request: ConfirmationRequest) => Promise<boolean>;
  runWithAuthority: RunWithDappAuthority;
  handleWebAppRequest: (
    request: Record<string, unknown> & {
      domain?: string;
      origin?: string;
      requestedOrigin?: string;
    },
  ) => Promise<unknown>;
}
