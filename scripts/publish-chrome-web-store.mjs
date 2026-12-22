#!/usr/bin/env node
/**
 * Upload a store package to the Chrome Web Store and submit it for review,
 * through the Chrome Web Store API v2.
 *
 *   node scripts/publish-chrome-web-store.mjs <package.zip>
 *
 * Environment:
 *   CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN  OAuth client and refresh
 *     token of the Google account that owns the item (scope
 *     https://www.googleapis.com/auth/chromewebstore).
 *   CWS_PUBLISHER_ID  Developer Dashboard > Publisher > Settings.
 *   CWS_ITEM_ID       the extension ID shown on the item's Package tab.
 *   CWS_PUBLISH_TYPE  STAGED_PUBLISH (default: an approved version waits for a
 *     manual Publish) or DEFAULT_PUBLISH (goes live as soon as it is approved).
 *
 * The API cannot create items: the first version was submitted by hand.
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { compareChromeVersions } from "./store-version.mjs";

const API = "https://chromewebstore.googleapis.com";
const POLL_MS = 5_000;
const POLL_LIMIT = 60;

function env(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function json(response, what) {
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  if (!response.ok) {
    throw new Error(`${what} failed: HTTP ${response.status} ${JSON.stringify(body.error ?? body)}`);
  }
  return body;
}

async function accessToken() {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("CWS_CLIENT_ID"),
      client_secret: env("CWS_CLIENT_SECRET"),
      refresh_token: env("CWS_REFRESH_TOKEN"),
      grant_type: "refresh_token",
    }),
  });
  const body = await json(response, "Token refresh");
  if (!body.access_token) throw new Error("Token refresh returned no access token");
  return body.access_token;
}

function zipVersion(zipPath) {
  const manifest = JSON.parse(execFileSync("unzip", ["-p", zipPath, "manifest.json"], { encoding: "utf8" }));
  return { version: manifest.version, versionName: manifest.version_name ?? manifest.version };
}

async function main() {
  const zipPath = process.argv[2];
  if (!zipPath) throw new Error("usage: publish-chrome-web-store.mjs <package.zip>");
  const publishType = (process.env.CWS_PUBLISH_TYPE || "STAGED_PUBLISH").trim();
  if (!["STAGED_PUBLISH", "DEFAULT_PUBLISH"].includes(publishType)) {
    throw new Error(`CWS_PUBLISH_TYPE must be STAGED_PUBLISH or DEFAULT_PUBLISH, not ${publishType}`);
  }
  const item = `publishers/${env("CWS_PUBLISHER_ID")}/items/${env("CWS_ITEM_ID")}`;
  const { version, versionName } = zipVersion(zipPath);
  const token = await accessToken();
  const auth = { Authorization: `Bearer ${token}` };

  // Refuse before uploading: the store rejects a version that is not higher,
  // and the error is clearer here.
  const status = await json(await fetch(`${API}/v2/${item}:fetchStatus`, { headers: auth }), "fetchStatus");
  const known = [status.publishedItemRevisionStatus, status.submittedItemRevisionStatus]
    .flatMap((revision) => revision?.distributionChannels ?? [])
    .map((channel) => channel.crxVersion)
    .filter(Boolean);
  for (const existing of known) {
    if (compareChromeVersions(version, existing) <= 0) {
      throw new Error(`Package version ${version} is not higher than ${existing} already in the store`);
    }
  }
  console.log(`Uploading ${versionName} (store version ${version}) to ${item}`);

  let upload = await json(
    await fetch(`${API}/upload/v2/${item}:upload`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/zip" },
      body: readFileSync(zipPath),
    }),
    "Upload",
  );
  for (let i = 0; upload.uploadState === "IN_PROGRESS" && i < POLL_LIMIT; i++) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const poll = await json(await fetch(`${API}/v2/${item}:fetchStatus`, { headers: auth }), "fetchStatus");
    upload = { ...upload, uploadState: poll.lastAsyncUploadState };
  }
  if (upload.uploadState !== "SUCCEEDED") {
    throw new Error(`Upload did not succeed: ${upload.uploadState ?? "unknown state"}`);
  }
  console.log(`Uploaded: store reports version ${upload.crxVersion ?? version}`);

  const published = await json(
    await fetch(`${API}/v2/${item}:publish`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ publishType }),
    }),
    "Publish",
  );
  for (const warning of published.warningInfo?.warnings ?? []) {
    console.warn(`Store warning: ${warning.reason}: ${warning.description}`);
  }
  console.log(
    `Submitted for review (${publishType}); item state: ${published.state ?? "unknown"}.` +
      (publishType === "STAGED_PUBLISH"
        ? " Once approved, publish it from the Developer Dashboard."
        : " It goes live once approved."),
  );
}

main().catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});
