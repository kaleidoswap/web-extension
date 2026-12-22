import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { en } from "@/i18n/locales/en";
import { it as itLocale } from "@/i18n/locales/it";
import { describe, expect, it, vi } from "vitest";
import { Icon } from "kaleido-ui";
import { AssetActions } from "@/components/asset-detail/AssetActions";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function source(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), "utf8");
}

describe("AssetActions", () => {
  it.each([
    ["en", "Receive", "Send"],
    ["it", "Ricevi", "Invia"],
  ])("renders translated actions with canonical icons in %s", async (language, receive, send) => {
    const i18n = createInstance();
    await i18n.init({
      lng: language,
      resources: { en: { translation: en }, it: { translation: itLocale } },
    });
    const markup = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(AssetActions, {
          canSwap: true,
          onDeposit: vi.fn(),
          onSwap: vi.fn(),
          onWithdraw: vi.fn(),
        }),
      ),
    );
    for (const label of [receive, "Swap", send]) expect(markup).toContain(label);
    for (const icon of ["call_received", "swap_horiz", "arrow_outward"] as const)
      expect(markup).toContain(
        renderToStaticMarkup(createElement(Icon, { name: icon, className: "text-icon-xl" })),
      );
    expect(markup).not.toContain("Deposit");
    expect(markup).not.toContain("Withdraw");
  });

  it("keeps on-chain marks compact and avoids repeating the single USDB balance", () => {
    const assetDetail = source("src/components/AssetDetail.tsx");
    const usdb = source("src/components/Usdb.tsx");

    expect(assetDetail.match(/<OnchainIcon className="size-3"/g)).toHaveLength(2);
    expect(assetDetail).toContain('<RgbNetworkIcon className="size-4" alt="" />');
    expect(assetDetail).not.toContain('<OnchainIcon className="size-3.5"');
    expect(usdb).not.toContain("Account breakdown");
    expect(usdb).not.toContain("account balance");
  });
});
