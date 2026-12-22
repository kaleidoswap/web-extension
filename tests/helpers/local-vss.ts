import type { BrowserContext } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const operations = new Set(["getObject", "putObjects", "listKeyVersions", "deleteObject"]);
const defaultHost = "vss.kaleidoswap.com";

export type LocalVssEvent = {
  at: number;
  target: "default" | "custom";
  operation: string;
  method: string;
  status: number;
};

/** A private TLS front end for each of two independently configured local VSS databases. */
export async function startLocalVss({ separateHost = false } = {}) {
  const customHost = separateHost ? "backup-permissions.test" : defaultHost;
  const upstreams = [process.env.VSS_QA_PRIMARY_URL, process.env.VSS_QA_SECONDARY_URL].map(
    (raw) => {
      if (!raw)
        throw new Error("Set VSS_QA_PRIMARY_URL and VSS_QA_SECONDARY_URL to local VSS URLs");
      const url = new URL(raw);
      if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/vss")
        throw new Error("VSS QA upstreams must be loopback HTTP servers with the /vss path");
      return url;
    },
  );
  if (upstreams[0].href === upstreams[1].href) throw new Error("Use two distinct VSS servers");
  const dir = await mkdtemp(path.join(tmpdir(), "ks-local-vss-"));
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-subj",
        "/CN=localhost",
        "-addext",
        `subjectAltName=DNS:${defaultHost},DNS:backup-permissions.test,DNS:localhost,IP:127.0.0.1`,
      ],
      { stdio: "ignore" },
    );
    const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
    const spki = createHash("sha256")
      .update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" }))
      .digest("base64");
    const marker = randomUUID();
    const events: LocalVssEvent[] = [];
    const servers = upstreams.map((upstream, index) =>
      createServer({ key, cert }, (req, res) => {
        if (req.url === "/qa-ready") {
          res.writeHead(200, { "content-type": "text/plain" }).end(marker);
          return;
        }
        const op = req.url?.slice("/vss/".length);
        if (!req.url?.startsWith("/vss/") || !op || !operations.has(op)) {
          res.writeHead(404).end();
          return;
        }
        const at = Date.now();
        const outgoing = httpRequest(
          {
            hostname: "127.0.0.1",
            port: upstream.port,
            path: req.url,
            method: req.method,
            headers: req.headers,
          },
          (reply) => {
            const status = reply.statusCode ?? 502;
            events.push({
              at,
              target: index === 0 ? "default" : "custom",
              operation: op,
              method: req.method ?? "",
              status,
            });
            res.writeHead(status, reply.headers);
            reply.pipe(res);
          },
        );
        outgoing.on("error", () => res.writeHead(502).end());
        req.pipe(outgoing);
      }),
    );
    try {
      for (const server of servers) {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
      }
      const [primary, secondary] = servers.map((server) => (server.address() as AddressInfo).port);
      const customOrigin = separateHost
        ? `https://${customHost}`
        : `https://${customHost}:${secondary}`;
      const routing = [
        `MAP ${defaultHost}:443 127.0.0.1:${primary}`,
        `MAP ${customHost}:${separateHost ? 443 : secondary} 127.0.0.1:${secondary}`,
        `MAP ${defaultHost} ~NOTFOUND`,
        ...(separateHost ? [`MAP ${customHost} ~NOTFOUND`] : []),
      ];
      return {
        events,
        customUrl: `${customOrigin}/vss`,
        args: [
          "--no-proxy-server",
          "--disable-quic",
          `--host-resolver-rules=${routing.join(", ")}`,
          `--ignore-certificate-errors-spki-list=${spki}`,
        ],
        async verifyRouting(context: BrowserContext) {
          const tab = await context.newPage();
          try {
            for (const url of [`https://${defaultHost}`, customOrigin]) {
              const reply = await tab.goto(`${url}/qa-ready`);
              if (reply?.status() !== 200 || (await reply.text()) !== marker)
                throw new Error("Chrome VSS loopback preflight failed");
            }
          } finally {
            await tab.close();
          }
        },
        async close() {
          for (const server of servers) {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
          }
        },
      };
    } catch (error) {
      for (const server of servers) server.close();
      throw error;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
