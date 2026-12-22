import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PageHeader } from "kaleido-ui";

function renderBackHeader(title: string) {
  return renderToStaticMarkup(
    createElement(PageHeader, {
      title,
      onBack: () => undefined,
      backLabel: "Back to settings",
      right: createElement("button", { type: "button" }, "Help"),
    }),
  );
}

function expectLeftCluster(markup: string, title: string) {
  const leadingStart = markup.indexOf('data-slot="page-header-leading"');
  const backButton = markup.indexOf('aria-label="Back to settings"');
  const renderedTitle = markup.indexOf(title);
  const actionsStart = markup.indexOf('data-slot="page-header-actions"');
  const trailingAction = markup.indexOf("Help");

  expect(leadingStart).toBeGreaterThanOrEqual(0);
  expect(backButton).toBeGreaterThan(leadingStart);
  expect(renderedTitle).toBeGreaterThan(backButton);
  expect(actionsStart).toBeGreaterThan(renderedTitle);
  expect(trailingAction).toBeGreaterThan(actionsStart);
  expect(markup.slice(leadingStart, actionsStart)).toContain("text-left");
  expect(markup.slice(leadingStart, actionsStart)).not.toContain("text-center");
}

describe("extension page back headers", () => {
  it("keeps the back button and title in one left cluster while actions stay right-aligned", () => {
    expectLeftCluster(renderBackHeader("Network details"), "Network details");
  });

  it("keeps the Lightning Address title immediately after its back button", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/settings/KaleidoswapHandle.tsx"),
      "utf8",
    );

    expect(source).toMatch(
      /<PageHeader\s+title="Lightning Address"\s+onBack=\{\(\) => goBack\("settings"\)\}/,
    );
    expectLeftCluster(renderBackHeader("Lightning Address"), "Lightning Address");
  });

  it("routes every consumer-owned back header through the shared PageHeader", () => {
    const migratedHeaders = [
      ["src/components/LnurlAuth.tsx", "LNURL Login"],
      ["src/components/LnurlWithdraw.tsx", "LNURL Withdraw"],
      ["src/components/settings/LiquidAccountSettings.tsx", "Liquid"],
    ] as const;

    for (const [file, title] of migratedHeaders) {
      const source = readFileSync(resolve(process.cwd(), file), "utf8");

      expect(source).toContain("PageHeader");
      expect(source).toContain(`title="${title}"`);
      expect(source).toContain("onBack=");
      expect(source).not.toMatch(/<header\b[\s\S]*?arrow_back[\s\S]*?<\/header>/);
    }
  });
});
