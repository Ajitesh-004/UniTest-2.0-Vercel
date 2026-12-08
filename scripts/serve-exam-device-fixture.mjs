import assert from "node:assert/strict";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { isIPv4 } from "node:net";
import { resolve } from "node:path";

export async function serveExamDeviceFixture(base) {
  const host = process.env.UNITEST_DEVICE_LAN_IP;
  assert.equal(base, "http://127.0.0.1:3437");
  assert(process.env.UNITEST_DISPOSABLE_WIRE === "1" && isIPv4(host ?? "") && /^192\.168\./.test(host));
  const subnet = host.split(".").slice(0, 3).join(".") + ".";
  const port = 3443;
  const origin = `https://${host}:${port}`;
  const entry = "/__local_fixture/" + randomBytes(24).toString("hex");
  const permitted = new Set();
  const cache = resolve("node_modules/.cache/unitest-exam-device");
  const local = new URL(base);
  const server = createServer({
    key: readFileSync(resolve(cache, "server.key")),
    cert: readFileSync(resolve(cache, "server.pem")),
  }, (incoming, outgoing) => {
    const logout = incoming.method === "POST" && incoming.url === "/api/auth/logout";
    const started = logout ? performance.now() : 0;
    const diagnostic = (stage, status) => {
      if (logout) console.log("DEVICE_LOGOUT " + JSON.stringify({ stage, status,
        ms: Math.round(performance.now() - started),
        origin: incoming.headers.origin === origin ? "same" : incoming.headers.origin ? "other" : "absent",
        referer: incoming.headers.referer?.startsWith(origin + "/") ? "same" : incoming.headers.referer ? "other" : "absent",
        fetchSite: ["same-origin", "same-site", "cross-site", "none"].includes(incoming.headers["sec-fetch-site"]) ?
          incoming.headers["sec-fetch-site"] : "absent-or-unknown",
        sessionCookie: /(?:^|;\s*)unitest_session=/.test(incoming.headers.cookie ?? "") }));
    };
    const deny = (status = 404, stage = "gateway") => {
      diagnostic(stage, status);
      outgoing.writeHead(status, { "Cache-Control": "no-store" }).end();
    };
    const ip = incoming.socket.remoteAddress ?? "";
    const raw = incoming.url ?? "";
    if (!ip.startsWith(subnet) || incoming.headers.host !== `${host}:${port}` || !raw.startsWith("/") || raw.startsWith("//")) return deny();
    const path = new URL(raw, origin);
    if (path.origin !== origin) return deny();
    let decoded;
    try { decoded = decodeURIComponent(path.pathname); } catch { return deny(); }
    if (incoming.method === "GET" && /^\/__local_fixture\/[a-f0-9]{48}$/.test(path.pathname) &&
        timingSafeEqual(Buffer.from(path.pathname), Buffer.from(entry))) {
      permitted.add(ip);
      return outgoing.writeHead(303, { Location: "/login", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).end();
    }
    if (!permitted.has(ip) || !["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(incoming.method) ||
        /[\\%]|\/\//.test(decoded) || /^\/api\/exams\/(?:internal|operator)(?:\/|$)/i.test(decoded)) return deny();

    const headers = { ...incoming.headers, host: local.host };
    for (const key of Object.keys(headers)) {
      if (key.startsWith("x-forwarded-") || ["forwarded", "connection", "upgrade", "te", "trailer"].includes(key)) delete headers[key];
    }
    if (headers.origin) {
      if (headers.origin !== origin) return deny(403, "gateway_origin");
      headers.origin = base;
    }
    if (headers.referer) {
      try {
        const referer = new URL(headers.referer);
        if (referer.origin === origin) headers.referer = base + referer.pathname + referer.search;
      } catch { return deny(403); }
    }
    const upstream = request({ hostname: local.hostname, port: local.port, method: incoming.method, path: path.pathname + path.search, headers }, response => {
      diagnostic("application", response.statusCode);
      const { location, ...rest } = response.headers;
      const redirected = typeof location === "string" && location.startsWith(base + "/") ? origin + location.slice(base.length) : location;
      outgoing.writeHead(response.statusCode ?? 502, { ...rest, ...(redirected ? { location: redirected } : {}) });
      response.pipe(outgoing);
    });
    upstream.on("error", () => { if (outgoing.headersSent) outgoing.destroy(); else deny(502, "upstream_transport"); });
    outgoing.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolveListen);
  });
  return { origin, entry, close: () => { server.close(); server.closeAllConnections(); } };
}
