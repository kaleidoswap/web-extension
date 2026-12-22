/**
 * For NWC suites about budgets, permissions and invoices, whose fake protocol
 * managers model no connection state or network: the wallet used by sites is
 * taken as connected, and an invoice is checked as a BOLT11 only. The site
 * wallet checks themselves are covered in nwc-site-wallet.test.ts.
 */
import { assertPayableBolt11 } from "@/lib/transfers/invoice-decode";

type SiteWalletRestore = typeof import("@/background/site-wallet-restore");
type WeblnMessages = typeof import("@/background/webln-messages");

export function stubSiteWalletRestore(actual: SiteWalletRestore): SiteWalletRestore {
  return {
    ...actual,
    resolveSiteWallet: async () => ({
      protocol: null,
      adapter: {} as Awaited<ReturnType<SiteWalletRestore["resolveSiteWallet"]>>["adapter"],
    }),
  };
}

export function stubSitePayableInvoice(actual: WeblnMessages): WeblnMessages {
  return {
    ...actual,
    assertSitePayableInvoice: async (_protocolManager, invoice) => assertPayableBolt11(invoice),
  };
}
