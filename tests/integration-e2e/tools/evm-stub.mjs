// QA stand-in for the anvil of the BFA suite, with no Docker. Stop it after
// testing. A JSON-RPC
// server on 127.0.0.1:8545 (chain 31337) whose every bridge reports each mint
// lock as included in block 1. Blocks advance one every 2 s; finalized trails
// latest by 64. anvil_setCode / anvil_mine are accepted (mine skips ahead).
//
//   node tests/integration-e2e/tools/evm-stub.mjs [port]
import { createServer } from "node:http";

const PORT = Number(process.argv[2] || 8545);
const FUNDS_IN_BLOCK = "0x2ce06e2d";
const start = Date.now();
let mined = 0;
// stub_setLocksRecorded [false] makes every bridge report no lock yet.
let locksRecorded = true;
const latest = () => 1_000 + mined + Math.floor((Date.now() - start) / 2_000);
const hex = (n) => `0x${n.toString(16)}`;
const block = (n) => ({ number: hex(n), hash: `0x${n.toString(16).padStart(64, "0")}` });

function handle({ method, params = [] }) {
  switch (method) {
    case "eth_chainId":
      return hex(31337);
    case "eth_blockNumber":
      return hex(latest());
    case "eth_getBlockByNumber": {
      const tag = params[0];
      if (tag === "finalized") return block(latest() - 64);
      if (tag === "latest") return block(latest());
      return block(Number(tag));
    }
    case "eth_call":
      // getFundsInBlock answers block 1 (+1); any other contract has no code
      return locksRecorded && String(params[0]?.data ?? "").startsWith(FUNDS_IN_BLOCK)
        ? `0x${"2".padStart(64, "0")}`
        : "0x";
    case "anvil_mine":
      mined += Number(params[0] ?? 1);
      return true;
    case "anvil_setCode":
      return true;
    case "stub_setLocksRecorded":
      locksRecorded = params[0] !== false;
      return locksRecorded;
    default:
      throw Object.assign(new Error(`method ${method} not supported`), { code: -32601 });
  }
}

// Only the extension under test (and Node, which sends no Origin) may call it:
// a web page open in the same browser must not drive the chain.
const allowedOrigin = (origin) => !origin || origin.startsWith("chrome-extension://");

createServer((req, res) => {
  const origin = req.headers.origin;
  if (!allowedOrigin(origin)) return res.writeHead(403).end();
  if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let reply;
    try {
      const msg = JSON.parse(body);
      try {
        reply = { jsonrpc: "2.0", id: msg.id, result: handle(msg) };
      } catch (e) {
        reply = {
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: e.code ?? -32000, message: e.message },
        };
      }
    } catch {
      reply = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } };
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
  });
}).listen(PORT, "127.0.0.1", () =>
  console.log(`EVM stub on http://127.0.0.1:${PORT} (chain 31337)`),
);
