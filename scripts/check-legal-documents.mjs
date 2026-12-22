#!/usr/bin/env node
// Check the production popup without fetching the website during a build.
import { existsSync, readdirSync, readFileSync } from "node:fs";

if (existsSync("dist/legal")) {
  throw new Error("Unexpected bundled legal pages in dist/legal. Run a clean build.");
}

const bundles = [
  "dist/popup.js",
  ...readdirSync("dist/chunks")
    .filter((name) => name.endsWith(".js"))
    .map((name) => `dist/chunks/${name}`),
];
const missing = new Set(["https://kaleidoswap.com/privacy", "https://kaleidoswap.com/terms"]);

for (const file of bundles) {
  const js = readFileSync(file, "utf8");
  if (/legal\/(privacy|terms)\.html/.test(js)) {
    throw new Error(`Local legal link in ${file}`);
  }
  for (const url of missing) {
    if (js.includes(JSON.stringify(url))) missing.delete(url);
  }
}

if (missing.size) throw new Error(`Missing legal links: ${[...missing].join(", ")}`);
console.log("✓ Popup links to both legal documents on kaleidoswap.com");
