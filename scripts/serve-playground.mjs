#!/usr/bin/env node
/**
 * Zero-dependency static server for the dApp provider playground.
 *
 * The KaleidoSwap content script injects `window.webln` / `webbtc` / `bitcoin`
 * / `nostr` into any http(s) page, and the wallet only accepts dApp requests
 * from https or http-localhost origins. So the playground must be *served* over
 * http://localhost — opening the file via file:// won't get the providers.
 *
 * Usage:  pnpm playground            (serves dev/ on http://localhost:8088)
 *         PORT=3001 pnpm playground  (custom port)
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "dev");
const PORT = Number(process.env.PORT) || 8088;
const INDEX = "provider-playground.html";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const rel = url.pathname === "/" ? INDEX : url.pathname.replace(/^\/+/, "");
    // Contain path traversal to the dev/ root.
    const filePath = normalize(join(ROOT, rel));
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    const body = await readFile(filePath);
    res.writeHead(200, { "content-type": MIME[extname(filePath)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  }
});

server.listen(PORT, () => {
  console.log(`\n  Provider playground → http://localhost:${PORT}\n`);
  console.log("  Load the unpacked extension (dist/), unlock the wallet, then");
  console.log("  open the URL above and click Enable / Connect to begin.\n");
});
