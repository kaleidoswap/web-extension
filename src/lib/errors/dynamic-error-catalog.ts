/**
 * Catalog of thrown Error() messages from src/protocols/** and src/lib/**
 * that carry a runtime-interpolated value (amounts, URLs, status codes, …),
 * paired with the i18next key + template used to translate them.
 *
 * Each `template` is deliberately the SAME string passed to `t()` for
 * interpolation AND the source `templateToMatcher` derives its matching
 * regex from — one string, so the pattern can never drift out of sync with
 * the translation key's own placeholders. `{{name}}` marks a variable; the
 * text around it is escaped and used verbatim.
 *
 * This intentionally does not attempt 100% coverage of every thrown message
 * in the codebase — only the ones judged to plausibly reach a user (bad
 * input, network/service failures). Purely internal/developer invariant
 * violations are left as English diagnostic text.
 */

interface DynamicErrorSource {
  /** i18next key under `caughtErrors.*` in src/i18n/locales/*.ts. */
  key: string;
  /** English template; `{{name}}` placeholders become named regex groups. */
  template: string;
}

export interface DynamicErrorEntry extends DynamicErrorSource {
  regex: RegExp;
  varNames: string[];
}

function templateToMatcher(template: string): { regex: RegExp; varNames: string[] } {
  const parts = template.split(/\{\{(\w+)\}\}/);
  const varNames: string[] = [];
  let pattern = "^";
  parts.forEach((part, i) => {
    if (i % 2 === 0) {
      pattern += part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else {
      varNames.push(part);
      const isLast = i === parts.length - 2;
      pattern += isLast ? "(.+)" : "(.+?)";
    }
  });
  pattern += "$";
  return { regex: new RegExp(pattern), varNames };
}

const SOURCES: DynamicErrorSource[] = [
  { key: "caughtErrors.notValidUrl", template: "{{label}} is not a valid URL: {{url}}" },
  {
    key: "caughtErrors.mustUseHttps",
    template: "{{label}} must use HTTPS (or .onion/localhost): {{url}}",
  },
  {
    key: "caughtErrors.amountOutOfRange",
    template: "Amount {{satoshi}} sat is out of range [{{minSat}}, {{maxSat}}]",
  },
  { key: "caughtErrors.assetNotFound", template: "Asset not found: {{ticker}}" },
  {
    key: "caughtErrors.bip21UnsupportedParam",
    template: "BIP-21: unsupported required parameter {{key}}",
  },
  { key: "caughtErrors.blockchainInfoStatus", template: "Blockchain.info {{status}}" },
  { key: "caughtErrors.broadcastRejected", template: "Broadcast rejected: {{reason}}" },
  { key: "caughtErrors.coinGeckoStatus", template: "CoinGecko {{status}}" },
  {
    key: "caughtErrors.couldNotResolveLightningAddress",
    template: "Could not resolve Lightning address: {{address}}",
  },
  { key: "caughtErrors.failedToDeriveKey", template: "Failed to derive {{type}} key at {{path}}" },
  { key: "caughtErrors.failedToParsePsbt", template: "Failed to parse PSBT: {{message}}" },
  { key: "caughtErrors.httpStatusFetching", template: "HTTP {{status}} when fetching {{url}}" },
  {
    key: "caughtErrors.httpStatusDetail",
    template: "HTTP {{status}}: {{statusText}} - {{errorText}}",
  },
  { key: "caughtErrors.invalidUrl", template: "Invalid URL: {{url}}" },
  {
    key: "caughtErrors.invalidNodeUriMissingAt",
    template: "Invalid node URI (missing @): {{uri}}",
  },
  {
    key: "caughtErrors.invalidNodeUriMissingPort",
    template: "Invalid node URI (missing port): {{uri}}",
  },
  { key: "caughtErrors.invalidNodeUriPort", template: "Invalid node URI port: {{value}}" },
  { key: "caughtErrors.invalidTransaction", template: "Invalid transaction: {{message}}" },
  {
    key: "caughtErrors.invoiceRequestFailedStatus",
    template: "Invoice request failed with status {{status}}",
  },
  { key: "caughtErrors.lnurlEndpointReturned", template: "LNURL endpoint returned {{status}}" },
  {
    key: "caughtErrors.lnurlAuthCallbackFailed",
    template: "LNURL-auth callback failed with status {{status}}",
  },
  {
    key: "caughtErrors.lnurlChannelCallbackFailed",
    template: "LNURL-channel callback failed with status {{status}}",
  },
  {
    key: "caughtErrors.lnurlPayAmountMismatch",
    template:
      "LNURL-pay invoice amount ({{invoiceMsat}} msat) does not match requested ({{amountMsat}} msat)",
  },
  {
    key: "caughtErrors.lnurlWithdrawCallbackFailed",
    template: "LNURL-withdraw callback failed with status {{status}}",
  },
  {
    key: "caughtErrors.liquidUriUnsupportedParam",
    template: "Liquid URI: unsupported required parameter {{key}}",
  },
  { key: "caughtErrors.mempoolSpaceStatus", template: "Mempool.space {{status}}" },
  {
    key: "caughtErrors.missingHostPermission",
    template: "Missing host permission for {{origins}}",
  },
  {
    key: "caughtErrors.networkPermissionNeeded",
    template: "Network permission needed for {{host}}. Approve the access prompt and try again.",
  },
  {
    key: "caughtErrors.noBroadcastEndpoint",
    template:
      'No broadcast endpoint available for network "{{network}}". The active wallet protocol must support broadcasting.',
  },
  {
    key: "caughtErrors.orchestraApiFailed",
    template: "Orchestra API {{method}} {{path}} failed ({{status}}): {{text}}",
  },
  {
    key: "caughtErrors.psbtNotFullySigned",
    template: "PSBT is not fully signed / could not be finalized: {{message}}",
  },
  { key: "caughtErrors.paymentFailedStatus", template: "Payment failed with status: {{status}}" },
  { key: "caughtErrors.permissionDeniedFor", template: "Permission denied for: {{origins}}" },
  { key: "caughtErrors.swapFailed", template: "Swap failed: {{message}}" },
  { key: "caughtErrors.unsupportedLnurlTag", template: "Unsupported LNURL tag: {{tag}}" },
  { key: "caughtErrors.unsupportedNip46Method", template: "Unsupported NIP-46 method: {{method}}" },
  {
    key: "caughtErrors.withdrawAmountOutOfRange",
    template: "Withdraw amount {{amountMsat}} msat outside service range [{{min}}, {{max}}]",
  },
];

export const DYNAMIC_ERROR_ENTRIES: DynamicErrorEntry[] = SOURCES.map((source) => {
  const { regex, varNames } = templateToMatcher(source.template);
  return { ...source, regex, varNames };
});
