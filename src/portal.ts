import { load } from "cheerio/slim";
import { CookieJar } from "tough-cookie";
import { activeRelayUrl } from "./relay-registration.ts";

export interface Env {
  RELAY_KV?: KVNamespace;
  RELAY_URL?: string;
  RELAY_TOKEN?: string;
  RGSU_LOGIN?: string;
  RGSU_PASSWORD?: string;
  MCP_AUTH_TOKEN?: string;
}

interface RelayReply {
  status: number;
  headers: Record<string, string>;
  setCookie: string[];
  body: string;
}

const origin = "https://my.rgsu.net";
const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ttlMs = 60 * 60_000;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export class PortalError extends Error {}
class ExpiredSession extends PortalError {}

export function portalUrl(path: string, basedOn = origin): URL {
  const url = new URL(path, basedOn);
  if (url.origin !== origin || url.username || url.password) {
    throw new PortalError("Unexpected RGSU destination");
  }
  url.hash = "";
  return url;
}

export class PortalResponse {
  readonly headers: Headers;
  readonly status: number;
  readonly url: URL;
  private readonly body: string;

  constructor(reply: RelayReply, url: URL) {
    this.headers = new Headers(reply.headers);
    this.headers.delete("content-encoding");
    this.headers.delete("content-length");
    this.headers.delete("set-cookie");
    this.status = reply.status;
    this.body = reply.body;
    this.url = url;
  }

  text(): string {
    return new TextDecoder().decode(Uint8Array.from(atob(this.body), (ch) => ch.charCodeAt(0)));
  }

  json(): unknown {
    try {
      return JSON.parse(this.text());
    } catch {
      throw new PortalError("RGSU sent an invalid JSON response");
    }
  }
}

export class RelayPortal {
  private readonly jar = new CookieJar();
  private readonly endpoint: URL;
  private readonly token: string;
  private readonly relayFetch: typeof fetch;

  constructor(env: Env, relayFetch: typeof fetch = fetch) {
    if (!env.RELAY_URL || !env.RELAY_TOKEN) throw new PortalError("Configure RELAY_URL and RELAY_TOKEN");
    try {
      const base = new URL(env.RELAY_URL);
      if (base.protocol !== "https:" || base.username || base.password) throw new Error();
      this.endpoint = new URL("/fetch", base);
    } catch {
      throw new PortalError("RELAY_URL must be an HTTPS URL");
    }
    this.token = env.RELAY_TOKEN;
    this.relayFetch = relayFetch;
  }

  async request(path: string, options: { form?: URLSearchParams; headers?: HeadersInit } = {}): Promise<PortalResponse> {
    const url = portalUrl(path);
    const headers = new Headers(options.headers);
    headers.set("User-Agent", userAgent);
    if (!headers.has("Accept")) headers.set("Accept", "text/html,application/xhtml+xml");
    const cookie = await this.jar.getCookieString(url.href);
    if (cookie) headers.set("Cookie", cookie);
    if (options.form) {
      headers.set("Content-Type", "application/x-www-form-urlencoded");
      headers.set("Origin", origin);
    }
    let reply: RelayReply;
    try {
      const relayFetch = this.relayFetch;
      const response = await relayFetch(this.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Relay-Token": this.token },
        body: JSON.stringify({
          url: url.href,
          method: options.form ? "POST" : "GET",
          headers: Object.fromEntries(headers),
          body: options.form ? btoa(options.form.toString()) : null,
        }),
        redirect: "manual",
        signal: AbortSignal.timeout(40_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortalError(`Relay returned HTTP ${response.status}; check the relay and tunnel`);
      }
      reply = await response.json<RelayReply>();
    } catch (error) {
      if (error instanceof PortalError) throw error;
      throw new PortalError("The relay is unreachable or returned an invalid response");
    }
    if (!reply || !Number.isInteger(reply.status) || reply.status < 100 || reply.status > 599 ||
        !reply.headers || typeof reply.headers !== "object" || !Array.isArray(reply.setCookie) ||
        typeof reply.body !== "string") {
      throw new PortalError("The relay returned an invalid response");
    }
    for (const line of reply.setCookie) {
      await this.jar.setCookie(line, url.href, { ignoreError: true });
    }
    return new PortalResponse(reply, url);
  }

  async get(path: string, headers?: HeadersInit): Promise<PortalResponse> {
    let url = portalUrl(path);
    for (let i = 0; i < 5; i++) {
      const response = await this.request(url.href, { headers });
      const location = response.headers.get("location");
      if (redirectStatuses.has(response.status) && location) {
        url = portalUrl(location, url.href);
        if (url.pathname === "/login") throw new ExpiredSession("RGSU session expired");
        continue;
      }
      if (response.status === 401 || response.status === 419) throw new ExpiredSession("RGSU session expired");
      if (response.status >= 400 || redirectStatuses.has(response.status)) {
        throw new PortalError(`RGSU returned HTTP ${response.status}`);
      }
      return response;
    }
    throw new PortalError("RGSU redirected too many times");
  }

  async login(login: string, password: string): Promise<void> {
    const page = await this.request("/login");
    if (page.status !== 200) throw new PortalError(`RGSU login page returned HTTP ${page.status}`);
    const $ = load(page.text());
    const form = $("form").has("input[name=password]").first();
    const csrf = form.find('input[name="_token"]').attr("value");
    if (!csrf || portalUrl(form.attr("action") ?? "/login").pathname !== "/login") {
      throw new PortalError("RGSU login form changed");
    }
    const response = await this.request("/login", {
      form: new URLSearchParams({ _token: csrf, login, password }),
      headers: { Referer: `${origin}/login` },
    });
    const location = response.headers.get("location");
    if (!redirectStatuses.has(response.status) || !location || portalUrl(location).pathname === "/login") {
      throw new PortalError(`RGSU sign-in was not accepted (HTTP ${response.status})`);
    }
  }
}

let cached: { env: Env; since: number; portal: RelayPortal } | undefined;

async function getPortal(env: Env): Promise<NonNullable<typeof cached>> {
  let url: string | undefined;
  try {
    url = await activeRelayUrl(env.RELAY_KV, env.RELAY_URL);
  } catch {
    throw new PortalError("Could not read the relay registration");
  }
  if (cached && Date.now() - cached.since < ttlMs &&
      cached.env.RGSU_LOGIN === env.RGSU_LOGIN && cached.env.RGSU_PASSWORD === env.RGSU_PASSWORD &&
      cached.env.RELAY_URL === url && cached.env.RELAY_TOKEN === env.RELAY_TOKEN) {
    return cached;
  }
  const { RGSU_LOGIN, RGSU_PASSWORD } = env;
  if (!RGSU_LOGIN || !RGSU_PASSWORD) throw new PortalError("Configure RGSU_LOGIN and RGSU_PASSWORD");
  const activeEnv = { ...env, RELAY_URL: url };
  const portal = new RelayPortal(activeEnv);
  await portal.login(RGSU_LOGIN, RGSU_PASSWORD);
  const active = { env: activeEnv, since: Date.now(), portal };
  cached = active;
  return active;
}

export async function withPortal<T>(env: Env, call: (client: RelayPortal) => Promise<T>): Promise<T> {
  const active = await getPortal(env);
  try {
    return await call(active.portal);
  } catch (error) {
    if (!(error instanceof ExpiredSession)) throw error;
    if (cached === active) cached = undefined;
    return call((await getPortal(env)).portal);
  }
}
