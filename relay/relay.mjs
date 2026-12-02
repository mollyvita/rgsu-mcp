import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const requestLimit = 256 * 1024;
const responseLimit = 12 * 1024 * 1024;
const methods = new Set(["GET", "HEAD", "POST"]);
const upstreamHeaders = new Set([
  "accept", "accept-language", "content-type", "cookie", "origin", "referer",
  "user-agent", "x-csrf-token", "x-requested-with", "x-xsrf-token",
]);

class RelayError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function equalToken(received, expected) {
  if (typeof received !== "string") return false;
  const supplied = Buffer.from(received);
  const secret = Buffer.from(expected);
  return supplied.length === secret.length && timingSafeEqual(supplied, secret);
}

async function readLimited(chunks, limit, overflow) {
  const buffers = [];
  let size = 0;
  for await (const chunk of chunks) {
    size += chunk.byteLength;
    if (size > limit) throw overflow;
    buffers.push(chunk);
  }
  return Buffer.concat(buffers, size);
}

function parseRequest(raw) {
  let payload;
  let target;
  try {
    payload = JSON.parse(raw.toString("utf8"));
    if (typeof payload.url !== "string") throw new Error();
    target = new URL(payload.url);
  } catch {
    throw new RelayError(400, "Invalid JSON or upstream URL");
  }
  const { hostname, protocol, username, password, port, hash } = target;
  if (protocol !== "https:" || !hostname.endsWith(".rgsu.net") || username || password || port || hash) {
    throw new RelayError(400, "Only HTTPS requests to RGSU subdomains are allowed");
  }
  const { method, headers, body } = payload;
  if (!methods.has(method)) throw new RelayError(400, "Unsupported upstream method");
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) {
    throw new RelayError(400, "Invalid upstream headers");
  }
  const outbound = new Headers();
  try {
    for (const [name, value] of Object.entries(headers)) {
      if (!upstreamHeaders.has(name.toLowerCase())) continue;
      if (typeof value !== "string") throw new Error();
      outbound.set(name, value);
    }
  } catch {
    throw new RelayError(400, "Invalid upstream headers");
  }
  if (body === null) return { target, method, headers: outbound };
  if (method !== "POST" || typeof body !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body)) {
    throw new RelayError(400, "A request body must be base64 and may only be sent with POST");
  }
  return { target, method, headers: outbound, body: Buffer.from(body, "base64") };
}

function json(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}

export function createRelay(token, upstreamFetch = fetch) {
  if (!token) throw new Error("RELAY_TOKEN is required");
  return createServer(async (request, response) => {
    try {
      if (request.method !== "POST" || request.url !== "/fetch" || !equalToken(request.headers["x-relay-token"], token)) {
        return json(response, 404, { error: "Not found" });
      }
      const raw = await readLimited(request.iterator({ destroyOnReturn: false }), requestLimit, new RelayError(413, "Relay request is too large"));
      const { target, ...options } = parseRequest(raw);
      const upstream = await upstreamFetch(target, { ...options, redirect: "manual", signal: AbortSignal.timeout(25000) });
      const body = upstream.body
        ? await readLimited(upstream.body, responseLimit, new RelayError(502, "Upstream response is too large"))
        : Buffer.alloc(0);
      const headers = Object.fromEntries(upstream.headers);
      delete headers["set-cookie"];
      delete headers["content-encoding"];
      delete headers["content-length"];
      return json(response, 200, {
        status: upstream.status,
        headers,
        setCookie: upstream.headers.getSetCookie(),
        body: body.toString("base64"),
      });
    } catch (error) {
      if (error instanceof RelayError) return json(response, error.status, { error: error.message });
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      return json(response, timedOut ? 504 : 502, { error: timedOut ? "The RGSU request timed out" : "The RGSU request failed" });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.RELAY_PORT ?? 8788);
  createRelay(process.env.RELAY_TOKEN).listen(port, "127.0.0.1", () => {
    console.log(`RGSU relay listening on http://127.0.0.1:${port}`);
  });
}
