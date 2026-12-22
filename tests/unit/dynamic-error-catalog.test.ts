import { describe, expect, it } from "vitest";

import { DYNAMIC_ERROR_ENTRIES } from "@/lib/errors/dynamic-error-catalog";
import { en } from "@/i18n/locales/en";

describe("dynamic error catalog", () => {
  it("every entry's key exists in en.ts caughtErrors and interpolates back the same var names", () => {
    for (const entry of DYNAMIC_ERROR_ENTRIES) {
      const leaf = entry.key.replace(/^caughtErrors\./, "");
      const enTemplate = (en.caughtErrors as Record<string, string>)[leaf];
      expect(enTemplate, `missing en.ts caughtErrors.${leaf}`).toBeDefined();
      for (const name of entry.varNames) {
        expect(enTemplate, `en.ts caughtErrors.${leaf} missing {{${name}}}`).toContain(
          `{{${name}}}`,
        );
      }
    }
  });

  it("each entry's regex matches a realistic sample of its own template and captures every var", () => {
    for (const entry of DYNAMIC_ERROR_ENTRIES) {
      const sample = entry.template.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => `<${name}-value>`);
      const match = entry.regex.exec(sample);
      expect(match, `${entry.key}: regex did not match its own template "${sample}"`).not.toBeNull();
      entry.varNames.forEach((name, i) => {
        expect(match![i + 1], `${entry.key}: var ${name} not captured correctly`).toBe(
          `<${name}-value>`,
        );
      });
    }
  });

  it("matches the real thrown messages from the audited call sites", () => {
    const samples: Array<{ message: string; key: string; vars: Record<string, string> }> = [
      {
        message: "Discovery endpoint is not a valid URL: not-a-url",
        key: "caughtErrors.notValidUrl",
        vars: { label: "Discovery endpoint", url: "not-a-url" },
      },
      {
        message: "Amount 5 sat is out of range [1, 100000]",
        key: "caughtErrors.amountOutOfRange",
        vars: { satoshi: "5", minSat: "1", maxSat: "100000" },
      },
      {
        message: "HTTP 404: Not Found - asset unknown",
        key: "caughtErrors.httpStatusDetail",
        vars: { status: "404", statusText: "Not Found", errorText: "asset unknown" },
      },
      {
        message:
          "LNURL-pay invoice amount (1000 msat) does not match requested (2000 msat)",
        key: "caughtErrors.lnurlPayAmountMismatch",
        vars: { invoiceMsat: "1000", amountMsat: "2000" },
      },
      {
        message:
          'No broadcast endpoint available for network "liquid". The active wallet protocol must support broadcasting.',
        key: "caughtErrors.noBroadcastEndpoint",
        vars: { network: "liquid" },
      },
      {
        message: "Missing host permission for https://a.example, https://b.example",
        key: "caughtErrors.missingHostPermission",
        vars: { origins: "https://a.example, https://b.example" },
      },
    ];

    for (const { message, key, vars } of samples) {
      const entry = DYNAMIC_ERROR_ENTRIES.find((e) => e.regex.test(message));
      expect(entry, `no catalog entry matched: "${message}"`).toBeDefined();
      expect(entry!.key).toBe(key);
      const match = entry!.regex.exec(message)!;
      entry!.varNames.forEach((name, i) => {
        expect(match[i + 1], `var ${name} in "${message}"`).toBe(vars[name]);
      });
    }
  });
});
